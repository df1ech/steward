// #76: a request over the permission socket only counts when it belongs to a tool call that the chat's own CLI just
// streamed. Any process of the service user can connect to the socket and claim to be another chat; it does not see or
// write that chat's CLI stdout the way Steward does, so the tool_use blocks Steward reads there are the reference:
// same tool_use id, same tool name, same input, and each id is asked about once (and, for a steward MCP tool, called
// once). Anything else is refused by the caller and logged as a security event; this module never allows anything.
// What the CLI does that these rules rely on: every prompt-tool call carries tool_use_id, every MCP call carries
// _meta['claudecode/toolUseId'], subagent actions (foreground and background) are streamed with parent_tool_use_id,
// the input equals the streamed input except scalars it types by the schema ("false" → false, "20" → 20) and the few
// changes listed at CLI_DEFAULTS, CLI_DROPS and CD_PREFIX, and the socket request can arrive a few ms before Steward has
// read the stream line.
import { caption, targetMachine } from '../target.js';
import { isObject } from '../util.js';

// How long a request whose tool_use is not in the stream yet waits for it (the stream line and the socket request race).
export const WAIT_MS = 10_000;
// Tool calls of one chat without a result yet; a result removes its entry. The cap only guards against a stream that
// never sends results (killed CLI); the oldest go first.
const PER_CHAT_MAX = 500;
const ID_MAX = 200;
const STEWARD_MCP = 'mcp__steward__';

const calls = new Map(); // conversation → Map(tool_use id → { name, input, key, asked, approved, called })
const waiters = new Map(); // conversation → Set of wake-up functions of requests waiting for a stream line

// JSON with sorted keys, so the same input in another key order compares equal.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canon(x))).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

// The model sometimes writes a boolean or a number as text; the CLI types it by the tool's schema before it asks. Only
// that direction counts: text in the stream, the same value typed in the request.
function typedAs(streamed, asked) {
  if (typeof streamed !== 'string') return false;
  if (typeof asked === 'boolean') return streamed === String(asked);
  return typeof asked === 'number' && /^-?\d{1,15}(\.\d{1,15})?$/.test(streamed) && Number(streamed) === asked;
}
// The streamed value with its scalars typed like the request; anything else stays as it was streamed.
function typed(streamed, asked) {
  if (typedAs(streamed, asked)) return asked;
  if (Array.isArray(streamed)) return Array.isArray(asked) ? streamed.map((x, i) => typed(x, asked[i])) : streamed;
  if (!isObject(streamed) || !isObject(asked)) return streamed;
  return Object.fromEntries(Object.entries(streamed).map(([k, v]) => [k, Object.hasOwn(asked, k) ? typed(v, asked[k]) : v]));
}

function remember(conversation, c) {
  let m = calls.get(conversation);
  if (!m) { m = new Map(); calls.set(conversation, m); }
  const input = isObject(c.input) ? c.input : {};
  const key = canon(input);
  const old = m.get(c.id);
  // The same block again (a re-sent message) keeps its claims; a different call under a reused id is a new call.
  if (old && old.name === c.name && old.key === key) return;
  m.delete(c.id);
  m.set(c.id, { name: c.name, input, key, asked: false, approved: false, called: false });
  while (m.size > PER_CHAT_MAX) m.delete(m.keys().next().value);
  for (const wake of [...(waiters.get(conversation) || [])]) wake();
}

// Every message of a chat's CLI stream (turn and between turns) passes here first, also the ones of a subagent that are
// hidden in a fork sub-chat: their actions ask for permission in this chat too.
export function seeStreamMessage(conversation, m) {
  const content = Array.isArray(m?.message?.content) ? m.message.content : null;
  if (!conversation || !content) return;
  if (m.type === 'assistant') {
    for (const c of content) if (c?.type === 'tool_use' && typeof c.id === 'string' && c.id && typeof c.name === 'string') remember(conversation, c);
  } else if (m.type === 'user') {
    for (const c of content) if (c?.type === 'tool_result' && typeof c.tool_use_id === 'string') forgetCall(conversation, c.tool_use_id);
  }
}
function forgetCall(conversation, id) {
  const m = calls.get(conversation);
  if (!m) return;
  m.delete(id);
  if (!m.size) calls.delete(conversation); // no empty Map per chat that ever ran a tool
}
// A deleted chat: nothing of it stays (waiters give up by themselves within WAIT_MS).
export const forgetConversation = (conversation) => { calls.delete(conversation); };
export const trackedChats = () => calls.size; // tests

// The dialog shows the caption and the target machine, and a rule is made for that machine: they must be the same as
// for the streamed call. A throw counts as its own value, so a call that throws for both still compares equal.
function view(tool, input) {
  try { const machine = targetMachine(tool, input); return canon([machine, caption(tool, input, machine)]); } catch (e) { return `error: ${e.message}`; }
}

// Fields the CLI adds by itself (schema defaults) when the model leaves them out, per tool, and the type they have. Only
// what has been seen is here: ToolSearch.max_results and Monitor.timeout_ms (numbers). Every other extra field is refused, in particular
// behaviour fields such as replace_all, dangerouslyDisableSandbox and run_in_background: they only count when the
// streamed block had them. Doubt = not on this list.
const CLI_DEFAULTS = { ToolSearch: { max_results: 'number' }, Monitor: { timeout_ms: 'number' } };
const isDefault = (tool, k, v) => Object.hasOwn(CLI_DEFAULTS[tool] ?? {}, k) && typeof v === CLI_DEFAULTS[tool][k] && (typeof v !== 'number' || Number.isFinite(v));
// Fields the model makes up and the CLI leaves out, because the schema of the tool does not have them (#667).
const CLI_DROPS = { Monitor: new Set(['persistent']) };
const isDropped = (tool, k, input) => !Object.hasOwn(input, k) && Object.hasOwn(CLI_DROPS, tool) && CLI_DROPS[tool].has(k);
// The CLI writes the folder in front of a command that runs next to others after a cd: `cd <folder> && <streamed command>`
// (#667). One folder as one literal word and nothing else, and the streamed command behind it to the letter.
const CD_PREFIX = /^cd (?:'[^'\n]*'(?:\\''[^'\n]*')*|"[^"$`\\\n]+"|[\w@%+=:,./-]+) && $/;
function hasFolderInFront(tool, k, streamed, asked) {
  if (tool !== 'Bash' || k !== 'command' || typeof streamed !== 'string' || typeof asked !== 'string') return false;
  return streamed !== '' && asked.endsWith(streamed) && CD_PREFIX.test(asked.slice(0, asked.length - streamed.length)); // nosemgrep: regex_dos — anchored, each class ends at its own quote
}
// The streamed call as the CLI asks about it. Only for a permission request: there the decision and the dialog are about the
// input of the request, which is what runs. A call of one of Steward's own tools gets no such room.
function asAsked(call, tool, input) {
  return Object.fromEntries(Object.entries(call).filter(([k]) => !isDropped(tool, k, input)).map(([k, v]) => [k, hasFolderInFront(tool, k, v, input[k]) ? input[k] : v]));
}

// null = the request input is the streamed call; otherwise why not. Every streamed field must be there unchanged; an
// extra field is only accepted when it is a known CLI default of that tool (the name, never the value, goes in the reason).
function mismatch(rec, tool, input, project = null) {
  if (rec.name !== tool) return `tool name ${String(tool).slice(0, 80)} is not the streamed ${rec.name}`;
  if (!isObject(input)) return 'the input is not an object';
  const call = project ? typed(rec.input, input) : asAsked(typed(rec.input, input), tool, input);
  const streamed = project ? project(call) : call;
  for (const [k, v] of Object.entries(streamed)) {
    if (v === undefined) continue;
    if (!Object.hasOwn(input, k) || canon(input[k]) !== canon(v)) return `field ${k.slice(0, 60)} differs from the streamed call`;
  }
  for (const [k, v] of Object.entries(input)) {
    if (Object.hasOwn(streamed, k) || v === undefined) continue;
    if (project || !isDefault(tool, k, v)) return `extra field ${k.slice(0, 60)} is not in the streamed call`;
  }
  if (!project && view(tool, input) !== view(rec.name, call)) return 'the caption or target differs from the streamed call';
  return null;
}

// Wait until this chat streams another tool call, the time is up or the request is aborted.
function nextCall(conversation, ms, signal) {
  return new Promise((resolve) => {
    let set = waiters.get(conversation);
    if (!set) { set = new Set(); waiters.set(conversation, set); }
    const wake = () => {
      clearTimeout(timer);
      set.delete(wake);
      if (!set.size && waiters.get(conversation) === set) waiters.delete(conversation);
      signal?.removeEventListener('abort', wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    set.add(wake);
    signal?.addEventListener('abort', wake, { once: true });
  });
}

/**
 * How long a claim waits for its permission record, and an abort.
 * @typedef {{ waitMs?: number, signal?: AbortSignal }} ClaimWait
 */
/**
 * @param {string} conversation @param {string} toolUseId @param {string} flag
 * @param {(rec: object) => string | null} check @param {ClaimWait} [wait]
 */
async function claim(conversation, toolUseId, flag, check, { waitMs = WAIT_MS, signal } = {}) {
  if (typeof toolUseId !== 'string' || !toolUseId || toolUseId.length > ID_MAX) return 'no tool_use id';
  const end = Date.now() + Math.max(0, waitMs);
  for (;;) {
    const rec = calls.get(conversation)?.get(toolUseId);
    if (rec) {
      if (rec[flag]) return `tool_use ${toolUseId} was already ${flag === 'asked' ? 'asked about' : 'called'} (repeated request)`;
      const why = check(rec);
      if (why) return `tool_use ${toolUseId}: ${why}`;
      rec[flag] = true;
      return null;
    }
    const left = end - Date.now();
    if (left <= 0 || signal?.aborted) return `tool_use ${toolUseId} is not in this chat's stream`;
    await nextCall(conversation, left, signal);
  }
}

// A permission request (tool name + input) of bin/permission-mcp.mjs. → null when it is bound, otherwise the reason.
export function claimPermission(conversation, tool, input, toolUseId, options = {}) {
  return claim(conversation, toolUseId, 'asked', (rec) => mismatch(rec, tool, input), options);
}

// #239: the permission request of this tool_use was decided "allow" (after claimPermission bound it). Only then may a
// tool that is not free be called under that id; a deny, an open dialog or no request at all leaves it unapproved.
export function approveCall(conversation, toolUseId) {
  const rec = typeof toolUseId === 'string' ? calls.get(conversation)?.get(toolUseId) : undefined;
  if (rec?.asked) rec.approved = true;
}

// A call of one of Steward's own MCP tools (workplan_status, chat_info, …): the CLI asked permission for it first and
// now calls it under the same tool_use id. workplan_status only sends { plan } along, so only that field is compared.
// needsApproval (default true; the caller passes false for a free tool, which may be called without a request): the
// permission for this tool_use must have been allowed (#239), so a process that learned the id cannot call it while the
// dialog is still open or after a Deny.
/**
 * @param {string} conversation @param {string} op @param {object} input @param {string} toolUseId
 * @param {ClaimWait & { needsApproval?: boolean }} [options]
 */
export function claimCall(conversation, op, input, toolUseId, { needsApproval = true, ...options } = {}) {
  const project = op === 'workplan_status' ? (i) => ({ plan: i.plan }) : (i) => i;
  return claim(conversation, toolUseId, 'called', (rec) => mismatch(rec, `${STEWARD_MCP}${op}`, input, project)
    ?? (needsApproval && !rec.approved ? 'the permission for this call was not allowed' : null), options);
}

