// Browser tool for Claude (#129): an MCP server such as Playwright MCP, configured in [browser_tool]. Steward adds no
// dependency: the server must already be installed (command must exist and be executable), otherwise the tool is off.
// Off by default. Every call still goes through Steward's permission layer (lib/agent/approvals.js); on top of that,
// unless allow_actions is set, only viewing tools are allowed (open a page, read it, screenshot), never click, type,
// upload or run code in the page. The target of a page visit is the host of its URL, so machine rules and "internet"
// apply as for any other action. Screenshots in a tool result are kept as chat attachments and shown in the chat.
import fs from 'node:fs';
import { config } from './config.js';
import { keepAttachments, MAX_SIZE } from './attachments.js';
import { urlHost } from './target/tools.js';

export const BROWSER_SERVER = 'steward-browser';
const PREFIX = `mcp__${BROWSER_SERVER}__`;
// Allowed without allow_actions: looking only. browser_tabs may open an empty tab, never a URL without asking.
const VIEW_TOOLS = new Set(['browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_take_screenshot', 'browser_wait_for',
  'browser_tabs', 'browser_console_messages', 'browser_network_requests', 'browser_resize', 'browser_close']);
// Free on the read-only level: they read the page that is already open; visiting a new URL is asked like WebFetch.
const READ_TOOLS = new Set(['browser_snapshot', 'browser_take_screenshot', 'browser_console_messages', 'browser_network_requests', 'browser_wait_for']);
const SHOTS_PER_RESULT = 3, PENDING_MAX = 200;

const settings = () => config.browser_tool || {};
export const isBrowserTool = (tool) => typeof tool === 'string' && tool.startsWith(PREFIX);
const action = (tool) => tool.slice(PREFIX.length);

// On only when switched on AND the server is actually there (a file that can be run).
export function available(c = settings()) {
  if (!c.enabled || !c.command) return false;
  try { fs.accessSync(c.command, fs.constants.X_OK); return fs.statSync(c.command).isFile(); } catch { return false; }
}
// The MCP server entry for the CLI, or null when off.
export function serverEntry(c = settings()) {
  return available(c) ? { type: 'stdio', command: c.command, args: [...(c.args || [])] } : null;
}

// → null (allowed to go on to the normal permission check) or the reason to refuse.
export function browserRefusal(tool, c = settings()) {
  if (!isBrowserTool(tool)) return null;
  if (!available(c)) return 'The browser tool is off in Steward.';
  if (VIEW_TOOLS.has(action(tool)) || c.allow_actions) return null;
  return `Browser action ${action(tool)} is not allowed: Steward's browser tool only opens pages, reads them and takes screenshots (browser_tool.allow_actions is off).`;
}
export const browserReads = (tool) => isBrowserTool(tool) && READ_TOOLS.has(action(tool));
// The host of the page a call goes to, or null if the call has no URL (it then works on the page already open).
export function browserHost(tool, input = {}) {
  if (!isBrowserTool(tool) || typeof input?.url !== 'string') return null;
  return urlHost(input.url); // '' for a URL that cannot be read: an uncertain target, never the label of the server
}

// Tool use ids of browser calls whose result has not come yet (the result only carries the id).
const pending = new Map();
export function noteToolUse(c) {
  if (!isBrowserTool(c?.name)) return;
  pending.set(c.id, c.name);
  if (pending.size > PENDING_MAX) pending.delete(pending.keys().next().value);
}
// Images in the result of a browser call → attachments of the chat ([] for anything else). Never throws.
export function keepShots(conversation, c) {
  if (!pending.has(c?.tool_use_id)) return [];
  pending.delete(c.tool_use_id);
  const images = (Array.isArray(c.content) ? c.content : [])
    .filter((x) => x?.type === 'image' && x.source?.type === 'base64' && /^image\/(png|jpeg|webp)$/.test(x.source.media_type || ''))
    .slice(0, SHOTS_PER_RESULT)
    .filter((x) => Buffer.byteLength(x.source.data || '', 'base64') <= MAX_SIZE);
  if (!images.length) return [];
  try {
    return keepAttachments(conversation, images.map((x, i) => ({ name: `screenshot-${i + 1}.${x.source.media_type.split('/')[1]}`, type: x.source.media_type, data: x.source.data })));
  } catch { return []; }
}
