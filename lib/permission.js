// Permission for the Claude CLI. The CLI gets
// `--permission-prompt-tool mcp__steward__question`; that MCP tool (bin/permission-mcp.mjs) sends every request over a
// unix socket to Steward and waits for the answer. A PreToolUse hook that always says "ask" makes sure that really every
// tool (also Read) goes through the prompt tool. That way the existing permission dialog stays the only gate.
import fs from 'node:fs';
import network from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { serve } from './socket-guard.js';
import { configEnv } from './service-env.js';
import { shq } from './shell-quote.js';
import { activeServers } from './mcp.js';
import { LINE_MAX, isObject, onJsonLines, writeAtomic } from './util.js';

export const SOCKET = config.paths.permission_socket;
// Generated CLI files live next to the configured socket.
export const MAP = path.dirname(SOCKET);
export const PROMPT_TOOL = 'mcp__steward__question';
const NODE = process.execPath;
const MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'permission-mcp.mjs');
const WAIT_MS = 86400 * 1000; // like the SDK hook (timeout 86400 s): no answer within a day → refuse

// Starts the socket server; refuses if something already answers on the path. Resolves to a handle { server, close() }.
// decide(conversation, tool, input, { signal, toolUseId }) → { behavior:'allow', updatedInput } or { behavior:'deny', message }.
// The signal fires if the connection drops (CLI stopped) or after waitMs.
/** @typedef {{ behavior: string, updatedInput?: object, message?: string }} Verdict */
/**
 * @param {(conversation: string, tool: string, input: object, call: { signal: AbortSignal, toolUseId: string }) => Verdict | Promise<Verdict>} decide
 * @param {object} [options]
 */
export async function start(decide, { info = null, socket = SOCKET, waitMs = WAIT_MS, log = () => {}, onRebind = undefined, checkMs = undefined } = {}) {
  fs.mkdirSync(path.dirname(socket), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(socket), 0o700);
  const create = () => network.createServer((c) => {
    const running = new Set();
    c.on('close', () => { for (const a of running) a.abort(); });
    c.on('error', () => {});
    onJsonLines(c, (v) => {
      if (!isObject(v)) { log('permission: a line that is no request; ignored'); return; }
      // A read-only question of the steward MCP (workplan_status): answered at once, no permission dialog.
      if (v.op && info) {
        const ac = new AbortController(); // fires when the connection drops: a call still waiting for its stream line gives up
        running.add(ac);
        Promise.resolve().then(() => info(v.conversation, v.op, v.input || {}, v.tool_use_id, { signal: ac.signal })).catch((e) => `Error in Steward: ${e.message}`)
          .then((a) => { running.delete(ac); if (!c.destroyed) c.write(JSON.stringify({ id: v.id, answer: a }) + '\n'); });
        return;
      }
      const ac = new AbortController();
      running.add(ac);
      const clock = setTimeout(() => ac.abort(), waitMs);
      const answer = (a) => { clearTimeout(clock); running.delete(ac); if (!c.destroyed) c.write(JSON.stringify({ id: v.id, answer: a }) + '\n'); };
      const given = new Promise((r) => ac.signal.addEventListener('abort', () => r({ behavior: 'deny', message: 'No answer to the permission window: denied.' }), { once: true }));
      Promise.race([Promise.resolve().then(() => decide(v.conversation, v.tool_name, v.input || {}, { signal: ac.signal, toolUseId: v.tool_use_id })), given])
        .then((a) => answer(a?.behavior === 'allow' ? { behavior: 'allow', updatedInput: a.updatedInput ?? v.input ?? {} } : { behavior: 'deny', message: a?.message || 'Denied.' }))
        .catch((e) => { log(`permission: ${e.message}`); answer({ behavior: 'deny', message: `Error in Steward: ${e.message}` }); });
    }, (line, e) => log(e ? `permission: a request that cannot be handled: ${e.message}` : `permission: no JSON from the MCP tool: ${line.slice(0, 200)}`), {
      maxLine: LINE_MAX, // too long: the connection is closed, so the waiting requests are refused (the client denies on close)
      onOverflow: () => { log(`permission: a line over ${LINE_MAX} characters from the MCP tool; connection closed`); c.destroy(); },
    });
  });
  return serve({ socket, create, name: 'permission', log, onRebind, checkMs });
}

// Without this the CLI sends thinking blocks with an empty text (the default of current models is "omitted"), so the chat
// had nothing to show for the reasoning (#167).
const SHOW_THINKING = { showThinkingSummaries: true };
// The second lock behind the hook. To the CLI a hook that does not start, fails or takes too long is no objection: it goes
// on with its own default and reads files, searches and runs read-only commands without asking. This rule needs no process
// and sends every tool to the permission tool; together with a hook that does say "ask" there is still one request.
const ASK_ALL = { permissions: { ask: ['*'] } };
// The settings with that rule and without the hook: the smoke test of a CLI version (lib/cli-version.js) tries the second
// lock on its own, because next to a working hook nothing shows whether the CLI still takes the rule (#758).
export function ruleOnlySettings() {
  fs.mkdirSync(MAP, { recursive: true, mode: 0o700 });
  const settings = `${MAP}/settings-hook-none.json`;
  write(settings, ASK_ALL);
  return settings;
}

// The allow list for the CLI when [account_connectors] names addresses: only those connectors of the Claude account, plus
// Steward's own servers (a list blocks everything it does not name; the CLI wants remote servers by address).
/** @param {string[]} urls @param {Record<string, any>} own */
export function connectorSettings(urls, own) {
  const servers = Object.entries(own).map(([name, c]) => (c.url ? { serverUrl: c.url } : { serverName: name }));
  return { allowedMcpServers: [...urls.map((serverUrl) => ({ serverUrl })), { serverName: 'steward' }, ...servers] };
}

// Files for the CLI: MCP config with the permission server (per conversation, because the conversation id goes along via env)
// and the settings with the "ask" hook. deny=true: a variant that always refuses without asking Steward (side question,
// handoff, auto). local=true: for the local model, which gets the permission tool and none of the other Steward tools (#668).
// Returns the options for lib/cli.js.
export function cliOptions(conversation, { deny = false, local = false, socket = SOCKET } = {}) {
  fs.mkdirSync(MAP, { recursive: true, mode: 0o700 });
  const name = deny ? `deny${local ? '-local' : ''}` : `g-${String(conversation).replace(/[^\w-]/g, '_')}`;
  const mcp = `${MAP}/mcp-${name}.json`;
  const env = { ...configEnv(), ...(local ? { STEWARD_LOCAL: '1' } : {}), ...(deny ? { STEWARD_DENY: '1' } : { STEWARD_CONVERSATION: String(conversation), STEWARD_SOCKET: socket }) };
  write(mcp, { mcpServers: { steward: { type: 'stdio', command: NODE, args: [MCP], env } } });
  const urls = local ? [] : config.account_connectors.server_urls;
  const settings = `${MAP}/settings-hook${urls.length ? '-connectors' : ''}.json`;
  const hook = `printf '%s\\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"Steward: every action asks for approval"}}'`;
  write(settings, { ...SHOW_THINKING, ...ASK_ALL, hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: hook, timeout: 10 }] }] }, ...(urls.length ? connectorSettings(urls, activeServers()) : {}) });
  // The MCP call may wait as long as the dialog is open.
  return { mcpConfig: mcp, permissionPromptTool: PROMPT_TOOL, settings, ...(urls.length ? { accountConnectors: true } : {}), env: { MCP_TOOL_TIMEOUT: String(WAIT_MS + 60000) } };
}

// settings for the local model: the same PreToolUse hook, but it first refuses Read/Grep/Glob outside the
// allowlist (bin/local-path-hook.mjs, lib/local-paths.js); after that just "ask".
const PATH_HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'local-path-hook.mjs');
export function localSettings() {
  fs.mkdirSync(MAP, { recursive: true, mode: 0o700 });
  const settings = `${MAP}/settings-hook-local.json`;
  write(settings, { ...SHOW_THINKING, ...ASK_ALL, hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `${Object.entries(configEnv()).map(([k, v]) => `${k}=${shq(v)} `).join('')}'${NODE}' '${PATH_HOOK}'`, timeout: 20 }] }] } });
  return settings;
}

// web MCP (lib/web-mcp.mjs, tool names in lib/local-tools.js) for the local model; a separate file per conversation
// (mcp-w-<id>.json) because the chat id goes along via env for data/local-web.log.
const WEB_MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web-mcp.mjs');
// memory tools (lib/web-mcp.mjs → memory.command on the memory target), automatically allowed in decide().
export { WEB_TOOLS, MEMORY_TOOLS } from './local-tools.js';
export function webMcpConfig(conversation) {
  fs.mkdirSync(MAP, { recursive: true, mode: 0o700 });
  const file = `${MAP}/mcp-w-${String(conversation).replace(/[^\w-]/g, '_')}.json`;
  write(file, { mcpServers: { web: { type: 'stdio', command: NODE, args: [WEB_MCP], env: { ...configEnv(), STEWARD_CONVERSATION: String(conversation) } } } });
  return file;
}

export const clearCliOptions = (conversation) => { for (const s of ['g', 'w']) fs.rmSync(`${MAP}/mcp-${s}-${String(conversation).replace(/[^\w-]/g, '_')}.json`, { force: true }); };

function write(file, content) {
  const text = JSON.stringify(content);
  try { if (fs.readFileSync(file, 'utf8') === text) return; } catch { /* new */ }
  writeAtomic(file, text, { mode: 0o600 });
}
