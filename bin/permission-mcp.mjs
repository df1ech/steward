// Stdio MCP server with one tool `question` for `--permission-prompt-tool mcp__steward__question`. Sends {tool_name, input, tool_use_id} with the chat id (env STEWARD_CONVERSATION) over the
// unix socket to Steward (lib/permission.js) and returns the answer as JSON text:
// {behavior:'allow', updatedInput} or {behavior:'deny', message}. STEWARD_DENY=1: always refuse (side question etc.).
// Socket gone or broken → refuse, never allow silently.
import network from 'node:net';
import { randomUUID } from 'node:crypto';
import { config, runtime } from '../lib/config.js';
import { LINE_MAX, onJsonLines, serveMcpStdio } from '../lib/util.js';

const CONVERSATION = runtime.conversation || '';
const SOCKET = runtime.permissionSocket || config.paths.permission_socket;
const DENY = runtime.deny;
const LOCAL = runtime.local; // the local model: only the permission tool (#668)
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const text = (id, a) => send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(a) }] } });

let sock = null;
const INFO_TOOLS = new Set(['workplan_status', 'workplan_subreport', 'workplan_control', 'workplan_edit', 'schedule_task', 'chat_info', 'offer_file']);
const INFO = new Set(); // jsonrpc ids of workplan_status/_subreport/_control calls: the answer is plain text, not a permission verdict
const wait = new Map(); // request id -> jsonrpc id
function connection() {
  if (sock) return sock;
  const s = network.createConnection(SOCKET);
  sock = s;
  onJsonLines(s, (v) => {
    if (!wait.has(v.id)) return;
    const rid = wait.get(v.id);
    if (INFO.delete(rid)) send({ jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text: String(v.answer) }] } });
    else text(rid, v.answer);
    wait.delete(v.id);
  }, undefined, { maxLine: LINE_MAX }); // too long: the socket is destroyed, 'close' below refuses what is still waiting
  const away = (e) => {
    // Info calls expect plain text, not a permission verdict JSON; permission calls keep their deny verdict.
    for (const rid of wait.values()) {
      const msg = `Steward unreachable${e?.message ? ` (${e.message})` : ''}`;
      if (INFO.has(rid)) send({ jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text: `${msg}.` }], isError: true } });
      else text(rid, { behavior: 'deny', message: `${msg}: denied.` });
    }
    INFO.clear(); wait.clear(); if (sock === s) sock = null;
  };
  s.on('error', away);
  s.on('close', () => away());
  return s;
}

const STATUS_TOOL = { name: 'workplan_status', description: 'Live state of the work plan of this chat (plan name, file, state per item, current step, last results). Use it before saying there is no plan or asking which plan. Optional plan = another plan name of yours.', inputSchema: { type: 'object', properties: { plan: { type: 'string' } } } };
const SUBREPORT_TOOL = { name: 'workplan_subreport', description: 'Read (capped, secrets masked) the report or live answer of one sub-chat of this chat\'s work plan. sub = the sub-chat id from workplan_status.', inputSchema: { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] } };
const CONTROL_TOOL = { name: 'workplan_control', description: 'Control one sub-chat of this chat\'s work plan: action stop | steer (text = the new instruction) | pause | resume. The user is asked first.', inputSchema: { type: 'object', properties: { sub: { type: 'string' }, action: { type: 'string', enum: ['stop', 'steer', 'pause', 'resume'] }, text: { type: 'string' } }, required: ['sub', 'action'] } };
// #268: change the running plan of this chat (not a free tool: the user is asked first).
const EDIT_TOOL = { name: 'workplan_edit', description: 'Change the running work plan of this chat. op view = items with state and the plan hash; add (text = new item: title line plus detail lines with After/Load/Machines, appended with the next number); drop (point); reorder (point, after = the items it waits for, or "none"); rewrite (point, text); rerun (point = a done, failed or stopped item of this run: it runs again in a fresh sub-chat, its old report is kept under another name; with text and/or after the item is rewritten in the same step, so stop + rerun with text = stop, change and run again); limit (limit = how many items run at the same time, or "default"; running items always finish). BEFORE steering or changing the plan because the user changed their wish: op conflicts (wish = the new wish, optional points = item numbers) compares it with finished and running items, names clashes and the undo info (or says MANUAL ROLLBACK NEEDED); tell the user, propose undo or continue, and only after the answer of the user call op confirm (proposal = the id, choice = undo | continue | cancel). Until then steer and every plan change are refused; stopping an item stays possible. Only items that have not started (or were stopped) can be changed; numbers never shift. expect = the hash from view: refused (409) if the plan changed meanwhile. The user is asked first.', inputSchema: { type: 'object', properties: { op: { type: 'string', enum: ['view', 'add', 'drop', 'reorder', 'rewrite', 'rerun', 'limit', 'conflicts', 'confirm'] }, wish: { type: 'string' }, points: { type: 'array', items: { type: 'integer' } }, proposal: { type: 'string' }, choice: { type: 'string', enum: ['undo', 'continue', 'cancel'] }, point: { type: 'integer' }, text: { type: 'string' }, after: { type: 'array', items: { type: 'integer' } }, limit: { type: ['integer', 'string'] }, expect: { type: 'string' } }, required: ['op'] } };
// feat-11 (#117): Claude proposes a scheduled task or reminder; Steward shows it as a card and saves it only when the user confirms.
const SCHEDULE_TOOL = { name: 'schedule_task', description: 'Propose a scheduled task or a one-time reminder to the user. Nothing is saved until the user confirms the card in the chat. kind: once (at = local date-time YYYY-MM-DDTHH:MM), daily (time HH:MM, days 0=Sunday..6) or interval (hours). notify_only = only a phone notification with the assignment text, no chat. quiet = the run answers [[silent]] when nothing needs attention. level: read, ask or plan.',
  inputSchema: { type: 'object', properties: { name: { type: 'string' }, assignment: { type: 'string' }, kind: { type: 'string', enum: ['once', 'daily', 'interval'] }, at: { type: 'string' }, time: { type: 'string' }, days: { type: 'array', items: { type: 'integer' } }, hours: { type: 'integer' }, level: { type: 'string', enum: ['read', 'ask', 'plan'] }, notify_only: { type: 'boolean' }, quiet: { type: 'boolean' } }, required: ['name', 'assignment', 'kind'] } };
const CHAT_TOOL = { name: 'chat_info', description: 'Read-only look at another chat of this user: title, level, machine rules and the last messages (capped, secrets masked). chat = the id from a [title](steward:chat/<id>) link in the message, or an exact chat title. last = number of messages (default 6, max 20).', inputSchema: { type: 'object', properties: { chat: { type: 'string' }, last: { type: 'integer' } }, required: ['chat'] } };
// #225: hand a file to the user as a download card in this chat (lib/offered-files.js).
const OFFER_TOOL = { name: 'offer_file', description: 'Offer a file to the user for download: Steward copies it into this chat and shows a download card (name, size, SHA-256) that works on the computer and on the phone. path = the file (absolute, or relative to the working folder); name = optional download name. Only regular files from the allowed folders (by default the working folder), no symlinks, no secret-looking files, size-limited. Never copy files into Steward\'s data folder or link to /api/attachments yourself.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' } }, required: ['path'] } };
const QUESTION_TOOL = { name: 'question', description: 'Ask the user for permission in Steward', inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } };
const TOOLS = LOCAL ? [QUESTION_TOOL] : [STATUS_TOOL, SUBREPORT_TOOL, CONTROL_TOOL, EDIT_TOOL, SCHEDULE_TOOL, CHAT_TOOL, OFFER_TOOL, QUESTION_TOOL];
serveMcpStdio({ name: 'steward', tools: TOOLS, call: (m) => {
  const a = m.params?.arguments || {};
  const op = m.params?.name;
  if (INFO_TOOLS.has(op)) {
    if (DENY || LOCAL || !CONVERSATION) { send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: op === 'workplan_status' ? 'No work plan status in this mode.' : 'Not available in this mode.' }] } }); return; }
    const rid = randomUUID();
    wait.set(rid, m.id); INFO.add(m.id);
    // tool_use_id: the CLI sends the id of the tool call along in _meta; Steward binds the call to it (#76).
    connection().write(JSON.stringify({ id: rid, conversation: CONVERSATION, op, input: op === 'workplan_status' ? { plan: a.plan } : a, tool_use_id: m.params?._meta?.['claudecode/toolUseId'] }) + '\n');
    return;
  }
  if (DENY || !CONVERSATION) { text(m.id, { behavior: 'deny', message: 'No actions in this mode.' }); return; }
  const id = randomUUID();
  wait.set(id, m.id);
  connection().write(JSON.stringify({ id, conversation: CONVERSATION, tool_name: a.tool_name, input: a.input, tool_use_id: a.tool_use_id }) + '\n');
} });
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0)); // also after serveMcpStdio closed it for a line that was too long
