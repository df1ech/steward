// Terminal sessions: list the Claude Code sessions from the terminal and open one as a chat in Steward (then it continues via resume).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { rules } from './transcript.js';
import { db, event, setting } from './db.js';
import { targetMachine, caption } from './target.js';
import { emit } from './agent.js';
import { noteChat } from './agent/rule-seal.js';
import { PROJECTS_DIR } from './paths.js';
import { between, betweenOnLine } from './text.js';

// Never a session that is still running: two processes on the same transcript diverge. The JSONL transcripts are
// read here directly.
const REST_MS = 10 * 60 * 1000; // changed more recently = may still be running
const HEAD = 256 * 1024; // start of the transcript: entrypoint and first question
const INFO_BATCH = 20;
const TAIL = 64 * 1024; // end: last title and last question
const QUESTION_MAX = 200, TITLE_MAX = 120, RESULT_MAX = 20000;
const SYSTEM_TEXT_RE = /^(?:\s*<[a-z][\w-]*[\s>]|\[Request interrupted by user[^\]]*\])/; // like the CLI: system text is not a question
// Title fields of a transcript line → the name in info(); own title > AI title > last question > summary > first question.
const TITLE_FIELDS = [['customTitle', 'own'], ['aiTitle', 'ai'], ['lastPrompt', 'last'], ['summary', 'summary']];
const NODE_TYPES = ['user', 'assistant', 'system', 'attachment', 'progress'];

// A chunk of the file as separate JSON lines; a broken line at the edge is dropped.
function piece(fd, from, length, tail) {
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, from);
  const r = buf.subarray(0, n).toString('utf8').split('\n');
  if (tail && from > 0) r.shift();
  return r;
}

// First real question (as /resume in the CLI shows it); commands only as fallback (info.command).
function questionOf(j, info) {
  if (j.type !== 'user' || j.isMeta || j.isCompactSummary) return undefined;
  const c = j.message?.content;
  for (const d of typeof c === 'string' ? [c] : Array.isArray(c) ? c : []) {
    if (d?.type === 'tool_result') return undefined;
    const q = questionText(d, info);
    if (q !== undefined) return q;
  }
  return undefined;
}
// One content part: → the question, or undefined when this part is no question.
function questionText(d, info) {
  const t = String(typeof d === 'string' ? d : d?.type === 'text' ? d.text : '').replace(/\n/g, ' ').trim();
  if (!t) return undefined;
  const cmd = betweenOnLine(t, '<command-name>', '</command-name>');
  if (cmd !== null) { info.command ??= cmd; return undefined; }
  const bash = between(t, '<bash-input>', '</bash-input>');
  if (bash !== null) return `! ${bash.trim()}`;
  if (SYSTEM_TEXT_RE.test(t)) return undefined;
  return t.length > QUESTION_MAX ? `${t.slice(0, QUESTION_MAX).trim()}…` : t;
}

// Reading and parsing a transcript is costly and the list has over a thousand: the outcome is kept per file state.
const seen = new Map(); // id → { mtimeMs, size, result }
const PEEK = 16 * 1024; // enough for the entrypoint of most sessions

// Head and tail of one transcript: only sessions from the terminal ("entrypoint":"cli"; Steward's own sessions say
// "sdk-ts" or "sdk-cli"), no helper agents.
function info(id) {
  const file = path.join(PROJECTS_DIR, `${id}.jsonl`);
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const old = seen.get(id);
  if (old && old.mtimeMs === st.mtimeMs && old.size === st.size) return old.result;
  const result = readInfo(id, file);
  seen.set(id, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}
function readInfo(id, file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    const peek = piece(fd, 0, Math.min(PEEK, st.size), false).join('\n');
    if (peek.includes('"entrypoint":"sdk')) return null; // Steward's own sessions say so at the start
    const head = piece(fd, 0, Math.min(HEAD, st.size), false);
    if (!head.join('\n').includes('"entrypoint":"cli"')) return null;
    const rows = st.size > HEAD ? [...head, ...piece(fd, Math.max(HEAD, st.size - TAIL), Math.min(TAIL, st.size - HEAD), true)] : head;
    const x = summaryOf(rows);
    if (x.sideBranch) return null;
    const first = x.first ?? x.command;
    const title = x.own || x.ai || x.last || x.summary || first;
    return title ? { id, title, first: first || '', changed: st.mtimeMs, size: st.size } : null;
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function summaryOf(rows) {
  const x = {};
  for (const r of rows) {
    if (!r.trim()) continue;
    let j;
    try { j = JSON.parse(r); } catch { continue; } // half line
    x.sideBranch ??= j.isSidechain === true;
    if (x.first === undefined) { const v = questionOf(j, x); if (v !== undefined) x.first = v; }
    for (const [field, to] of TITLE_FIELDS) if (typeof j[field] === 'string') x[to] = j[field];
  }
  return x;
}

// Session ids that some process has open right now (claude --resume <id> or -r <id>): one pass over /proc per list.
const SESSION_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
export async function openSessionIds(procDir = '/proc') {
  const open = new Set();
  let pids = [];
  try { pids = (await fs.promises.readdir(procDir)).filter((x) => /^\d+$/.test(x)); } catch { return open; }
  await Promise.all(pids.map(async (p) => {
    try { for (const m of (await fs.promises.readFile(`${procDir}/${p}/cmdline`, 'utf8')).matchAll(SESSION_ID)) open.add(m[0]); } catch { /* gone */ }
  }));
  return open;
}

// Messages of the main line of a session, old to new, like getSessionMessages of the SDK: from the last message back
// along parentUuid, so from the last compact. Messages that the compact kept (compactMetadata.preservedMessages/
// -Segment) are appended after the summary as in the CLI. Parallel tool calls are a side branch next to the line
// (same message.id, with their tool_result) and go along, directly after their parent. Helper agents (isSidechain)
// and isMeta are dropped; a message from the terminal queue counts as a message from you.
export async function messagesOf(id) {
  const { nodes, limits, leaf } = await readNodes(path.join(PROJECTS_DIR, `${id}.jsonl`));
  keepPreserved(nodes, limits);
  const line = [];
  const on = new Set();
  for (let u = leaf; u && nodes.has(u) && !on.has(u); u = nodes.get(u).parentUuid) { on.add(u); line.unshift(nodes.get(u)); }
  const answers = new Set(line.filter((k) => k.type === 'assistant' && k.message?.id).map((k) => k.message.id));
  const sideBranch = (k) => k.nr !== undefined && !on.has(k.uuid)
    && ((k.type === 'assistant' && answers.has(k.message?.id)) || (k.type === 'user' && Array.isArray(k.message?.content) && k.message.content.some((c) => c?.type === 'tool_result')));
  return actionsFirst(withSideBranches(line, nodes, sideBranch), sideBranch);
}
// Read as a stream; only user/assistant with content are kept as messages, the rest as links of the chain.
async function readNodes(file) {
  const nodes = new Map();
  const limits = [];
  let leaf = null;
  let n = 0;
  await rules(file, (r) => {
    if (!r.includes('"uuid"')) return;
    let j;
    try { j = JSON.parse(r); } catch { return; } // half line
    if (typeof j.uuid !== 'string' || !NODE_TYPES.includes(j.type)) return;
    // A message you typed in the terminal in the middle of a turn is in the line as a queued_command attachment.
    const a = j.attachment;
    if (j.type === 'attachment' && a?.type === 'queued_command' && a.humanTurn && typeof a.prompt === 'string') j = { ...j, type: 'user', message: { role: 'user', content: a.prompt } };
    const message = (j.type === 'user' || j.type === 'assistant') && !j.isSidechain;
    nodes.set(j.uuid, message ? { nr: n++, uuid: j.uuid, parentUuid: j.parentUuid, type: j.type, isMeta: j.isMeta, timestamp: j.timestamp, message: j.message }
      : { uuid: j.uuid, parentUuid: j.parentUuid, type: j.type });
    if (j.subtype === 'compact_boundary' && j.compactMetadata) limits.push(j.compactMetadata);
    if (message) leaf = j.uuid;
  });
  return { nodes, limits, leaf };
}
function keepPreserved(nodes, limits) {
  const relink = (anchor, head, tail) => { for (const k of nodes.values()) if (k.parentUuid === anchor && k.uuid !== head) k.parentUuid = tail; };
  for (const { preservedMessages: m, preservedSegment: g } of limits) {
    if (m?.uuids?.length && m.uuids.every((u) => nodes.has(u))) {
      let v = m.anchorUuid;
      for (const u of m.uuids) { nodes.get(u).parentUuid = v; v = u; }
      relink(m.anchorUuid, m.uuids[0], m.uuids.at(-1));
    } else if (g?.headUuid && nodes.has(g.headUuid)) {
      nodes.get(g.headUuid).parentUuid = g.anchorUuid;
      relink(g.anchorUuid, g.headUuid, g.tailUuid);
    }
  }
}
// The main line with each side branch directly after its parent (messages only, without isMeta).
function withSideBranches(line, nodes, sideBranch) {
  const children = new Map();
  for (const k of nodes.values()) if (sideBranch(k)) children.set(k.parentUuid, [...(children.get(k.parentUuid) || []), k]);
  const out = [];
  const seen = new Set();
  const add = (k) => {
    if (seen.has(k.uuid)) return;
    seen.add(k.uuid);
    if (k.nr !== undefined && !k.isMeta) out.push(k);
    for (const c of (children.get(k.uuid) || []).sort((a, b) => a.nr - b.nr)) add(c);
  };
  for (const k of line) add(k);
  return out;
}
// Like the SDK: within one answer with parallel tool calls first all actions, then all results.
function actionsFirst(list, sideBranch) {
  const ordered = [];
  for (let i = 0; i < list.length;) {
    const mid = list[i].type === 'assistant' && list[i].message?.id;
    let j = i + 1;
    if (mid) {
      const inGroup = new Set([list[i].uuid]);
      const belongs = (k) => (k.type === 'assistant' && k.message?.id === mid) || (sideBranch(k) && k.type === 'user' && inGroup.has(k.parentUuid));
      while (j < list.length && belongs(list[j])) inGroup.add(list[j++].uuid);
    }
    const group = list.slice(i, j);
    ordered.push(...group.filter((k) => k.type === 'assistant'), ...group.filter((k) => k.type !== 'assistant'));
    i = j;
  }
  return ordered;
}

export async function list() {
  const linked = new Map(db.prepare('SELECT sdk_session, id FROM conversations WHERE sdk_session IS NOT NULL').all().map((g) => [g.sdk_session, g.id]));
  const now = Date.now();
  const ids = fs.readdirSync(PROJECTS_DIR).filter((f) => /^[0-9a-f-]{36}\.jsonl$/.test(f)).map((f) => f.slice(0, -6));
  const open = await openSessionIds();
  const found = [];
  for (let i = 0; i < ids.length; i++) {
    if (i % INFO_BATCH === INFO_BATCH - 1) await new Promise((ok) => setImmediate(ok)); // the other chats go on meanwhile
    const x = info(ids[i]);
    if (x) found.push(x);
  }
  const present = new Set(ids);
  for (const id of seen.keys()) if (!present.has(id)) seen.delete(id);
  return found.map((s) => ({
    id: s.id,
    title: String(s.title).replace(/\s+/g, ' ').slice(0, TITLE_MAX) || '(without title)',
    first: String(s.first).replace(/\s+/g, ' ').slice(0, QUESTION_MAX),
    changed: s.changed,
    size: s.size,
    conversation: linked.get(s.id) || null,
    runs: now - s.changed < REST_MS || open.has(s.id),
  })).sort((a, b) => b.changed - a.changed);
}

// Text of a user message from the terminal: system reminders removed, commands as a system line.
function userText(t) {
  t = String(t || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!t || /^<local-command-(caveat|stdout|stderr)>/.test(t)) return null;
  const cmd = t.match(/<command-name>([\s\S]*?)<\/command-name>/);
  if (cmd) return { role: 'system', text: `Command in the terminal: ${cmd[1].trim()} ${(t.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] || '').trim()}`.trim() };
  if (/^This session is being continued from a previous conversation/.test(t)) return { role: 'system', text: 'Here the chat was summarised in the terminal (compact); Claude continued with a summary.' };
  return { role: 'user', text: t };
}
// The Steward message rows for one content part of a transcript message (none, one or more).
/**
 * One message row as stored: role, text, time and the details of an action or result.
 * @typedef {{ role: string, text: string, time: number, details?: object }} ImportedRow
 */
/** @param {object} m @param {object} c @param {number} time @returns {ImportedRow[]} */
function rowsOf(m, c, time) {
  if (m.type === 'user' && c.type === 'text') { const x = userText(c.text); return x ? [{ ...x, time }] : []; }
  if (m.type === 'user' && c.type === 'image') return [{ role: 'system', text: '[image in the terminal]', time }];
  if (c.type === 'tool_result') {
    const t = Array.isArray(c.content) ? c.content.map((x) => x.text || `[${x.type}]`).join('\n') : String(c.content ?? '');
    return [{ role: 'result', text: t.slice(0, RESULT_MAX), time, details: { tool_use_id: c.tool_use_id, error: !!c.is_error, shortened: t.length > RESULT_MAX } }];
  }
  if (m.type !== 'assistant') return [];
  if (c.type === 'text' && c.text?.trim()) return [{ role: 'assistant', text: c.text, time }];
  if (c.type === 'thinking' && c.thinking?.trim()) return [{ role: 'thinking', text: c.thinking.slice(0, RESULT_MAX), time }];
  if (c.type !== 'tool_use') return [];
  const machine = targetMachine(c.name, c.input);
  return [{ role: 'action', text: caption(c.name, c.input, machine), time, details: { tool: c.name, input: c.input, machine, tool_use_id: c.id } }];
}
async function importRows(id, changed) {
  const rows = [];
  let time = changed;
  for (const m of await messagesOf(id)) {
    time = Date.parse(m.timestamp) || time;
    const content = m.message?.content;
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const c of parts) rows.push(...rowsOf(m, c, time));
  }
  return rows;
}

export async function doImport(id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new Error('Invalid session.');
  const s = (await list()).find((x) => x.id === id);
  if (!s) throw new Error('This terminal session does not exist (any more).');
  if (s.conversation) return { id: s.conversation, existed: true };
  if (s.runs) throw new Error('This session is still running (or was used in the last 10 minutes). First exit Claude Code in that terminal and then try again.');
  const rows = await importRows(id, s.changed);
  const gid = crypto.randomUUID();
  const now = Date.now();
  /** @type {{ id: string } | undefined} */
  let twin;
  db.transaction(() => {
    // Again inside the transaction: a second click may have opened this session while the transcript was read.
    twin = db.prepare('SELECT id FROM conversations WHERE sdk_session = ?').get(id);
    if (twin) return;
    db.prepare("INSERT INTO conversations (id, title, sdk_session, created, updated, level, model_choice) VALUES (?, ?, ?, ?, ?, 'ask', ?)")
      .run(gid, `⌨ ${s.title}`.slice(0, TITLE_MAX), id, rows[0]?.time || s.changed, now, setting('default_model') || ''); // new chats get the default model
    const ins = db.prepare('INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, ?, ?, ?)');
    for (const r of rows) ins.run(gid, r.time, r.role, r.text, r.details ? JSON.stringify(r.details) : null);
    ins.run(gid, now, 'system', `Opened from the terminal (session ${id}, ${rows.length} messages). Your next message continues in the same session. Do not open it at the same time in the terminal afterwards: the two would then drift apart.`, null);
  })();
  if (twin) return { id: twin.id, existed: true };
  noteChat(gid);
  event('chat', `Terminal session ${id} opened in Steward as chat ${gid} (${rows.length} messages)`);
  emit('conversations', {});
  return { id: gid, existed: false };
}
