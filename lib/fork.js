// Forks and subagents (Agent tool) as their own subchat 🔀, filled from the CLI transcript of the subagent.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, event } from './db.js';
import { targetMachine, caption, captionV } from './target.js';
import { PROJECTS_DIR } from './paths.js';
import { config } from './config.js';
import { parseOr, readJsonOr } from './util.js';
import { levelOf } from './agent/rules.js';
import { noteChat } from './agent/rule-seal.js';

// - An Agent call in the main chat or a task_started of a subagent creates one subchat (parent = main chat, title =
//   description, switches.fork = { agentId, toolUseId, type, … }). Resuming (SendMessage) = the same subchat.
// - The content comes from the CLI transcript <projects>/<sdk session>/subagents/agent-<agentId>.jsonl (fs.watch +
//   poll; only new, complete lines; the read position is in switches.fork.pos).
// - Status, tokens and actions come from the task events; the main chat only gets "🔀 … started" and "🔀 … done".
// - After a restart of Steward: read what is in the JSONL; if the agent was still running, it is 'interrupted' (the
//   CLI died along with the service). Fork subchats do not count in tokens/costs (those are already in the main chat).

const POLL_MS = config.limits.fork_poll_ms;
const MAX_TEXT = 20000;
const TITLE_MAX = 120;
const SUMMARY_MAX = 500;
const ALIASES_MAX = 20;
const SUB_ACTIONS_MAX = 2000;
const END = new Set(['done', 'stopped', 'error', 'interrupted']);
const END_TEXT = { done: 'done', stopped: 'stopped', error: 'failed', interrupted: 'interrupted' };
// Task status from the CLI → end status of the fork (anything else = fout), for task_updated and task_notification.
const UPDATE_END = { completed: 'done', killed: 'stopped' };
const NOTIFICATION_END = { completed: 'done', stopped: 'stopped' };

/**
 * Hooks set by lib/agent.js.
 * @typedef {object} ForkHooks
 * @property {(conversation: string, role: string, text: string, details?: object | null, model?: { model: string, effort?: string } | null) => unknown} keep
 * @property {(kind: string, data: object) => void} emit
 * @property {(id: string, status: string, activity: string) => void} status
 */
/** @type {ForkHooks} */
let h = { keep: () => null, emit: () => {}, status: () => {} };
const followers = new Map(); // subId → { watcher, timer }
const perToolUse = new Map(); // toolUseId (Agent call or SendMessage) → subId
const subActions = new Map(); // tool_use_id of an action INSIDE a subagent → subId (for the permission dialog)

export const isAgentTool = (name) => name === 'Agent' || name === 'Task';
/** @param {Partial<ForkHooks>} hooks */
export function init(hooks) { h = { ...h, ...hooks }; }

// switches of a conversation; lib/agent.js has the same reader, but importing it here would be an import cycle.
function switches(sub) {
  return parseOr(db.prepare('SELECT switches FROM conversations WHERE id = ?').get(sub)?.switches, {});
}
const forkOf = (sub) => switches(sub).fork || null;
const isFork = (id) => !!forkOf(id);
// Merge fields into switches.fork (undefined values are left out); notify: send the new switches to the browser.
function setFork(sub, fields, { notify = true } = {}) {
  const r = db.prepare('SELECT switches FROM conversations WHERE id = ?').get(sub);
  if (!r) return null;
  const sw = parseOr(r.switches, {});
  sw.fork = { ...(sw.fork || {}), ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) };
  db.prepare('UPDATE conversations SET switches = ? WHERE id = ?').run(JSON.stringify(sw), sub);
  if (notify) h.emit('switches', { conversation: sub, switches: sw });
  return sw.fork;
}
// All fork subchats under a main chat (or everywhere).
function forks(parent = null) {
  const rows = parent
    ? db.prepare("SELECT id, parent, switches FROM conversations WHERE parent = ? AND switches LIKE '%\"fork\"%'").all(parent)
    : db.prepare("SELECT id, parent, switches FROM conversations WHERE parent IS NOT NULL AND switches LIKE '%\"fork\"%'").all();
  const found = [];
  for (const r of rows) { try { const f = JSON.parse(r.switches || '{}').fork; if (f) found.push({ id: r.id, parent: r.parent, fork: f }); } catch { /* unreadable */ } }
  return found;
}
const toolUseIds = (f) => [f.toolUseId, ...(f.aliases || [])];
/** @param {string} parent @param {{ agentId?: string, toolUseId?: string }} [ids] */
function search(parent, { agentId, toolUseId } = {}) {
  if (toolUseId && perToolUse.has(toolUseId)) {
    const id = perToolUse.get(toolUseId);
    const f = forkOf(id);
    if (f) return { id, fork: f };
    perToolUse.delete(toolUseId);
  }
  for (const x of forks(parent)) {
    if ((agentId && x.fork.agentId === agentId) || (toolUseId && toolUseIds(x.fork).includes(toolUseId))) {
      for (const t of toolUseIds(x.fork)) if (t) perToolUse.set(t, x.id);
      return x;
    }
  }
  return null;
}
const kindName = (type) => (type === 'fork' ? 'Fork' : `Subagent${type ? ` (${type})` : ''}`);

/**
 * What a new fork sub-chat starts from: the ids of the Agent call, the subagent type, the caption and the assignment.
 * @typedef {object} ForkStart
 * @property {string | null} [agentId]
 * @property {string | null} [toolUseId]
 * @property {string} [type]
 * @property {string} [caption]
 * @property {string} [prompt]
 * @property {boolean} [background]
 */
/**
 * switches.fork of a fork sub-chat.
 * @typedef {object} ForkRecord
 * @property {string | null} agentId
 * @property {string | null} toolUseId
 * @property {string} type
 * @property {string} caption
 * @property {string | null} session
 * @property {string} status
 * @property {number} start
 * @property {number} pos
 * @property {boolean} [background]
 * @property {boolean} [prompt]
 * @property {string[]} [aliases]
 */
/** @param {string} parent @param {ForkStart} [start] */
function make(parent, { agentId = null, toolUseId = null, type = '', caption: desc = '', prompt = '', background } = {}) {
  const g = db.prepare('SELECT sdk_session FROM conversations WHERE id = ?').get(parent);
  if (!g) return null;
  const id = crypto.randomUUID();
  const now = Date.now();
  const title = (desc || kindName(type)).trim().slice(0, TITLE_MAX) || 'Fork';
  /** @type {ForkRecord} */
  const fork = { agentId, toolUseId, type: type || 'general-purpose', caption: title, session: g.sdk_session || null, status: 'busy', start: now, pos: 0, ...(background !== undefined ? { background: !!background } : {}) };
  db.prepare('INSERT INTO conversations (id, title, created, updated, level, parent, switches) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, title, now, now, levelOf(parent) || 'ask', parent, JSON.stringify({ fork }));
  noteChat(id);
  if (toolUseId) perToolUse.set(toolUseId, id);
  if (prompt) { fork.prompt = true; setFork(id, { prompt: true }, { notify: false }); h.keep(id, 'user', String(prompt).slice(0, MAX_TEXT), { forkAssignment: true }); }
  const w = { d: title, s: kindName(fork.type) };
  h.keep(parent, 'system', `🔀 ${w.s} started: ${title}`, { fork: id, translate: { s: '🔀 {s} started: {d}', w } });
  h.status(id, 'busy', 'fork running');
  h.emit('conversations', {});
  event('chat', `Chat ${parent}: ${w.s} started as sub-chat ${id} (${title})`);
  return { id, fork };
}

// Agent call in the main chat (assistant message without parent_tool_use_id): create the subchat right away.
export function onAgentCall(parent, c) {
  if (!isAgentTool(c?.name) || !c.id) return null;
  if (isFork(parent)) return null;
  const existing = search(parent, { toolUseId: c.id });
  if (existing) return existing.id;
  const inv = c.input || {};
  const r = make(parent, { toolUseId: c.id, type: inv.subagent_type || 'general-purpose', caption: inv.description || '', prompt: inv.prompt || '', background: inv.run_in_background === true ? true : undefined });
  if (r) follow(r.id);
  return r?.id || null;
}

// Result of the Agent call in the main chat. Background: "Async agent launched ... agentId: x" (keeps running).
// Foreground: the final report = the agent is done (or failed).
export function onAgentResult(parent, c, structured = null) {
  const x = c?.tool_use_id && search(parent, { toolUseId: c.tool_use_id });
  if (!x || x.fork.toolUseId !== c.tool_use_id) return false;
  const text = Array.isArray(c.content) ? c.content.map((y) => y.text || '').join('\n') : String(c.content ?? '');
  const agentId = structured?.agentId || (/agentId:\s*([a-z0-9]+)/i.exec(text) || [])[1] || null;
  const async = /async agent launched|running in the background|launched successfully/i.test(text) || structured?.status === 'async_launched' || structured?.isAsync === true;
  if (agentId && !x.fork.agentId) setFork(x.id, { agentId }, { notify: false });
  if (async) { setFork(x.id, { background: true }); follow(x.id); return true; }
  if (END.has(x.fork.status)) return true;
  // Foreground agent done: first read everything, then the status.
  readNewLines(x.id);
  finish(x.id, c.is_error ? 'error' : 'done', { summary: text.slice(0, SUMMARY_MAX) });
  return true;
}

// task_started / task_progress / task_updated / task_notification (in a turn or in between).
export function onTask(parent, m) {
  if (m?.type !== 'system' || !m.task_id || isFork(parent)) return null;
  const x = search(parent, { agentId: m.task_id, toolUseId: m.tool_use_id });
  if (m.subtype === 'task_started') return taskStarted(parent, m, x);
  if (!x) return null;
  if (m.subtype === 'task_progress') {
    setFork(x.id, { tokens: m.usage?.total_tokens, actions: m.usage?.tool_uses, lastTool: m.last_tool_name });
    h.status(x.id, 'busy', m.last_tool_name ? `fork: ${m.last_tool_name}` : 'fork running');
    readNewLines(x.id);
  } else if (m.subtype === 'task_updated') {
    const st = m.patch?.status;
    if (m.patch?.is_backgrounded !== undefined) setFork(x.id, { background: !!m.patch.is_backgrounded });
    if (st === 'completed' || st === 'killed' || st === 'failed') { readNewLines(x.id); finish(x.id, UPDATE_END[st] || 'error', { error: m.patch?.error }); }
  } else if (m.subtype === 'task_notification') {
    readNewLines(x.id);
    finish(x.id, NOTIFICATION_END[m.status] || 'error', { summary: m.summary?.slice(0, SUMMARY_MAX), tokens: m.usage?.total_tokens, actions: m.usage?.tool_uses });
  }
  return x.id;
}
function taskStarted(parent, m, x) {
  const looksLikeAgent = m.subagent_type || m.task_type === 'local_agent' || m.task_type === 'agent';
  if (!x && !looksLikeAgent) return null;
  if (!x) {
    x = make(parent, { agentId: m.task_id, toolUseId: m.tool_use_id || null, type: m.subagent_type || '', caption: m.description || '', background: m.is_backgrounded });
    if (!x) return null;
  } else {
    x.fork = setFork(x.id, startedFields(parent, m, x));
  }
  follow(x.id);
  return x.id;
}
// An existing fork that starts again: new tool use id as alias; resumed (SendMessage) = busy again in the same subchat.
function startedFields(parent, m, x) {
  const fields = { agentId: x.fork.agentId || m.task_id, background: m.is_backgrounded ?? x.fork.background };
  if (m.tool_use_id && !toolUseIds(x.fork).includes(m.tool_use_id)) {
    fields.aliases = [...(x.fork.aliases || []), m.tool_use_id].slice(-ALIASES_MAX);
    perToolUse.set(m.tool_use_id, x.id);
  }
  if (END.has(x.fork.status)) {
    Object.assign(fields, { status: 'busy', end: null });
    const w = { d: x.fork.caption, s: kindName(x.fork.type) };
    h.keep(parent, 'system', `🔀 ${w.s} resumed: ${w.d}`, { fork: x.id, translate: { s: '🔀 {s} resumed: {d}', w } });
    h.status(x.id, 'busy', 'fork running');
    h.emit('conversations', {});
  }
  return fields;
}

function finish(sub, status, extra = {}) {
  const f = forkOf(sub);
  if (!f) return;
  // task_updated usually ends it first; the summary and counts only come with the task_notification after it.
  if (END.has(f.status) && f.status === status) { setFork(sub, extra); return; }
  setFork(sub, { ...extra, status, end: Date.now() });
  stopFollow(sub);
  h.status(sub, status === 'error' ? 'error' : 'done', '');
  const parent = db.prepare('SELECT parent FROM conversations WHERE id = ?').get(sub)?.parent;
  const w = { d: f.caption, s: kindName(f.type), t: END_TEXT[status] };
  if (parent) h.keep(parent, 'system', `🔀 ${w.s} ${w.t}: ${w.d}`, { fork: sub, forkEnd: status, translate: { s: `🔀 {s} ${w.t}: {d}`, w } });
  if (status === 'interrupted') h.keep(sub, 'system', 'Interrupted by a restart of Steward.', { translate: { s: 'Interrupted by a restart of Steward.' } });
  h.emit('conversations', {});
}

// The CLI process of the main chat is gone: the sub-agents that still ran in it are gone too.
export function endAll(parent) {
  for (const x of forks(parent)) if (!END.has(x.fork.status)) { readNewLines(x.id); finish(x.id, 'stopped'); }
}

// Message with parent_tool_use_id in the stream of the main chat: if it belongs to a fork subchat, do not show it in the main chat
// (true). The subchat gets the content from the JSONL; this message is only a signal to read up now.
export function takeSub(parent, m) {
  if (!m?.parent_tool_use_id) return false;
  const x = search(parent, { toolUseId: m.parent_tool_use_id });
  if (!x) return false;
  for (const c of (Array.isArray(m.message?.content) ? m.message.content : [])) if (c.type === 'tool_use' && c.id) rememberAction(c.id, x.id);
  readNewLines(x.id);
  return true;
}
function rememberAction(toolUseId, sub) {
  subActions.set(toolUseId, sub);
  if (subActions.size > SUB_ACTIONS_MAX) subActions.delete(subActions.keys().next().value);
}
// Permission dialog: does this action come from a fork of this conversation? → { sub, caption, type } or null.
export function ofAction(parent, toolUseId) {
  if (!toolUseId) return null;
  let sub = subActions.get(toolUseId);
  if (!sub) { for (const x of forks(parent)) if (!END.has(x.fork.status)) readNewLines(x.id); sub = subActions.get(toolUseId); }
  if (!sub) return null;
  const f = forkOf(sub);
  return f ? { sub, caption: f.caption, type: f.type } : null;
}

// The sessions in which the transcript of a fork can be: its own and the current one of the main chat.
function sessionsOf(sub, f) {
  const parentSession = db.prepare('SELECT g.sdk_session FROM conversations s JOIN conversations g ON g.id = s.parent WHERE s.id = ?').get(sub)?.sdk_session;
  return [...new Set([f.session, parentSession].filter(Boolean))];
}
// agentId still unknown (no task_started): look for the meta.json with this toolUseId; sets f.agentId and f.session.
function findAgentId(sub, f) {
  for (const s of sessionsOf(sub, f)) {
    const folder = path.join(PROJECTS_DIR, s, 'subagents');
    let names = []; try { names = fs.readdirSync(folder).filter((n) => n.endsWith('.meta.json')); } catch { continue; }
    for (const n of names) {
      let meta;
      try { meta = JSON.parse(fs.readFileSync(path.join(folder, n), 'utf8')); } catch { continue; } // half written
      if (!meta.toolUseId || meta.toolUseId !== f.toolUseId) continue;
      f.agentId = n.replace(/^agent-/, '').replace(/\.meta\.json$/, '');
      f.session = s;
      setFork(sub, { agentId: f.agentId, session: s }, { notify: false });
      return;
    }
  }
}
function fileOf(sub, f) {
  if (!f.agentId) findAgentId(sub, f);
  if (!f.agentId) return null;
  for (const s of sessionsOf(sub, f)) {
    const p = path.join(PROJECTS_DIR, s, 'subagents', `agent-${f.agentId}.jsonl`);
    if (fs.existsSync(p)) { if (s !== f.session) setFork(sub, { session: s }, { notify: false }); return p; }
  }
  return null;
}
function metaOf(sub) {
  const f = forkOf(sub);
  const p = f && fileOf(sub, f);
  if (!p) return null;
  return readJsonOr(p.replace(/\.jsonl$/, '.meta.json'), null);
}

// Reads new, complete lines since switches.fork.pos and stores them in the subchat. Synchronous (no duplicate lines).
function readNewLines(sub) {
  const f = forkOf(sub);
  if (!f) return 0;
  const p = fileOf(sub, f);
  if (!p) return 0;
  let fd;
  let n = 0;
  try {
    fd = fs.openSync(p, 'r');
    const size = fs.fstatSync(fd).size;
    let pos = f.pos || 0;
    if (size < pos) pos = 0; // file rewritten (should not happen): start again from the beginning
    if (size === pos) return 0;
    const buf = Buffer.alloc(size - pos);
    fs.readSync(fd, buf, 0, buf.length, pos);
    const last = buf.lastIndexOf(0x0a);
    if (last < 0) return 0; // no complete line yet
    let prompt = !!f.prompt;
    for (const line of buf.subarray(0, last + 1).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (handleOne(sub, f, r, prompt) === 'prompt') prompt = true;
      n++;
    }
    setFork(sub, { pos: pos + last + 1, ...(prompt && !f.prompt ? { prompt: true } : {}) }, { notify: false });
  } catch (e) {
    event('error', `Fork ${sub}: reading transcript failed: ${e.message}`);
  } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ } }
  return n;
}

// Per line: one line that cannot be handled must not leave the position behind, or everything is stored again.
function handleOne(sub, f, r, promptSeen) {
  try { return handle(sub, f, r, promptSeen); } catch (e) {
    event('error', `Fork ${sub}: transcript line skipped: ${e.message}`);
    return null;
  }
}

const textOf = (c) => (Array.isArray(c) ? c.map((x) => x.text || (x.type === 'image' ? '[image]' : `[${x.type}]`)).join('\n') : String(c ?? ''));
const onlySystem = (t) => !t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
// One transcript line → messages in the subchat. → 'prompt' when it was (or contained) the task, 'ok', or null.
function handle(sub, f, r, promptSeen) {
  if (r.isMeta) return null;
  const content = r.message?.content;
  if (r.type === 'assistant' && Array.isArray(content)) { assistantLine(sub, f, r, content); return 'ok'; }
  if (r.type === 'user') return userLine(sub, f, content, promptSeen);
  return null;
}
function assistantLine(sub, f, r, content) {
  const model = /^claude/i.test(r.message?.model || '') ? { model: r.message.model } : null;
  const think = content.filter((c) => c.type === 'thinking').map((c) => c.thinking || '').join('\n\n').trim();
  if (think) h.keep(sub, 'thinking', think.slice(0, MAX_TEXT));
  const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n\n');
  if (text.trim()) h.keep(sub, 'assistant', text, null, model);
  for (const c of content.filter((x) => x.type === 'tool_use')) {
    if (c.id && c.id === f.toolUseId) continue; // fork context: the Agent call of the main chat itself
    const machine = targetMachine(c.name, c.input);
    rememberAction(c.id, sub);
    h.keep(sub, 'action', caption(c.name, c.input, machine), { tool: c.name, input: c.input, machine, tool_use_id: c.id, translate: captionV(c.name, c.input, machine) });
  }
}
function userLine(sub, f, content, promptSeen) {
  let res = 'ok';
  const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
  for (const c of parts) {
    if (c.type === 'tool_result') toolResult(sub, f, c);
    else if (c.type === 'text' && userText(sub, f, c, promptSeen)) res = 'prompt';
  }
  return res;
}
function toolResult(sub, f, c) {
  if (c.tool_use_id && c.tool_use_id === f.toolUseId) return;
  const t = textOf(c.content);
  h.keep(sub, 'result', t.slice(0, MAX_TEXT), { tool_use_id: c.tool_use_id, error: !!c.is_error, shortened: t.length > MAX_TEXT });
}
// A text part of a user line; → true when it is (part of) the task.
function userText(sub, f, c, promptSeen) {
  const t = String(c.text || '');
  if (t.startsWith('<fork-boilerplate>')) return true; // fork: fixed text + task (already at the top)
  if (onlySystem(t)) return false;
  // The task is already at the top (from the Agent call); a later task (SendMessage) is shown.
  if (!promptSeen && f.prompt) return true;
  h.keep(sub, 'user', t.slice(0, MAX_TEXT), { forkAssignment: true });
  return true;
}

function follow(sub) {
  const f = forkOf(sub);
  if (!f || END.has(f.status)) return;
  let v = followers.get(sub);
  if (!v) {
    v = { watcher: null, timer: null };
    followers.set(sub, v);
    v.timer = setInterval(() => {
      try {
        const now = forkOf(sub);
        if (!now || END.has(now.status)) { stopFollow(sub); return; }
        readNewLines(sub);
        if (!v.watcher) watch(sub, v);
      } catch { /* next round */ }
    }, POLL_MS);
    v.timer.unref?.();
  }
  readNewLines(sub);
  watch(sub, v);
}
function watch(sub, v) {
  if (v.watcher) return;
  const f = forkOf(sub);
  const p = f && fileOf(sub, f);
  if (!p) return;
  try {
    v.watcher = fs.watch(p, { persistent: false }, () => { try { readNewLines(sub); } catch { /* the poll picks it up */ } });
    v.watcher.on('error', () => { try { v.watcher?.close(); } catch { /* already closed */ } v.watcher = null; });
  } catch { v.watcher = null; }
}
export function stopFollow(sub) {
  const v = followers.get(sub);
  if (!v) return;
  clearInterval(v.timer);
  try { v.watcher?.close(); } catch { /* already closed */ }
  followers.delete(sub);
}

// At Steward start: read up every fork that was still 'busy'; done according to meta.json → klaar, otherwise onderbroken.
export function recover() {
  let n = 0;
  for (const x of forks()) {
    if (END.has(x.fork.status)) continue;
    try {
      readNewLines(x.id);
      finish(x.id, metaOf(x.id)?.finished ? 'done' : 'interrupted');
      n++;
    } catch (e) { event('error', `Fork ${x.id}: recovery failed: ${e.message}`); }
  }
  return n;
}
// Fork subchats of a main chat (for deletion: those always go along).
export const forkIds = (parent) => forks(parent).map((x) => x.id);
