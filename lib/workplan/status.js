// "The main chat always knows its work plan" (#47, #12 part A): which plan belongs to a chat, the state per item, and
// the text for it. Read-only: the source is workplan_runs (one row per main chat, written by lib/workplan.js); the only
// thing stored here is the name of a plan that was opened in a chat but not started yet (switches.workplanOpened,
// an added key in the existing switches JSON, so nothing in the database changes and 1.50 ignores it).
// The dynamic block goes behind the current user turn (never into the system prompt: that would break the prompt
// cache every time an item changes state); only the static rule PLAN_RULE is in the system prompt.
import { currentResults } from '../workplan-outcomes.js';
import { db } from '../db.js';
import { parseOr } from '../util.js';
import { keyOfChat, ownedBy } from '../agent/chats.js';
import { ownedByAdmin } from '../agent/rules.js';
import { switchesOf, saveSwitches } from '../agent/switches.js';
import { RUNNING, holdOf } from '../workplan-status.js';
import { formatLocal, LOCALE } from '../time.js';
import { read } from './plan.js';
import { oneLine, withoutNumber } from './texts.js';

export const BLOCK_MAX = 1500; // bytes: the block is added to every turn of a main chat
const TITLE_CUT = 50;
const RESULT_CUT = 160;
const RESULTS_SHOWN = 3;
export const HEAD = '[Work plan status from Steward, built fresh for this turn. Not written by the user; do not repeat it unasked.]';

// Static rule for the system prompt (the same text in every turn: no state in it).
export const PLAN_RULE = 'Work plan status: a main chat that has a work plan gets a block "[Work plan status …]" behind the user message, and the tool mcp__steward__workplan_status gives the live state. Never answer "no plan" or "which plan?" without looking at that block or calling the tool first; a plan linked to this chat is the plan the user means.';

// The table is created by workplan.init(); before that (or in a test) there are simply no runs.
const COLUMNS = 'parent, name, file, status, results, extra, started';
const runOf = (parent) => { try { return db.prepare(`SELECT ${COLUMNS} FROM workplan_runs WHERE parent = ?`).get(parent); } catch { return undefined; } };
const runByName = (name) => { try { return db.prepare(`SELECT ${COLUMNS} FROM workplan_runs WHERE name = ? ORDER BY started DESC`).all(name); } catch { return []; } };

// A plan that was opened in this chat (summary + start button) but has not started yet.
export function markOpened(id, name) {
  const sw = switchesOf(id);
  saveSwitches(id, { ...sw, workplanOpened: { name, at: Date.now() } });
}

// The chat a status is about: a subchat of a plan item counts as its main chat (the tool may be called from there).
function mainChatOf(id) {
  const row = db.prepare('SELECT parent, plan_point FROM conversations WHERE id = ?').get(id);
  return row?.parent && row.plan_point != null ? row.parent : id;
}

// → { name, run } for the plan of this chat; run = null while the plan is only opened. null = no plan linked.
export function linked(id) {
  const main = mainChatOf(id);
  const run = runOf(main);
  const opened = switchesOf(main).workplanOpened;
  if (opened?.name && (!run || (opened.at || 0) > run.started)) return { name: opened.name, run: null };
  return run ? { name: run.name, run } : null;
}

const HOLD = { paused: 'paused', waiting_limit: 'waiting for the usage limit', waiting_restart: 'waiting for a restart of Steward' };
// The state of a running item in words.
function slotState(slot) {
  const hold = holdOf(slot);
  if (hold) return HOLD[hold];
  if (slot.wait === 'background') return 'waiting for a background task';
  return slot.wait ? 'waiting for go' : 'running';
}
const extraOf = (run) => (run && RUNNING.includes(run.status) ? parseOr(run.extra, {}) : {});
function pointStates(plan, run) {
  const results = parseOr(run?.results, []);
  const { slots = [], sessionWait } = extraOf(run);
  return plan.points.map((p, i) => {
    const n = i + 1;
    const slot = slots.find((s) => s.current === n);
    const last = currentResults(results).filter((r) => r.number === n).at(-1);
    let state = 'open';
    if (p.ready || last?.outcome === 'done') state = 'done';
    else if (slot) state = slotState(slot);
    else if (sessionWait?.number === n) state = sessionWait.held === 'restart' ? HOLD.waiting_restart : HOLD.waiting_limit;
    else if (last) state = 'failed';
    return { n, state, title: oneLine(withoutNumber(String(p.text).split('\n')[0]), TITLE_CUT) };
  });
}

const HELD = { restart: 'after the planned restart of Steward', serial: 'after the item that is running now', room: 'when the running items leave room in the 5-hour session' };
const MARK = { done: '✓', failed: '✗', stopped: '■' };
function describe(name, run, { detail = true } = {}) {
  let plan;
  try { plan = read(name); } catch { return `Plan: ${name} (the plan file cannot be read)`; }
  const items = pointStates(plan, run);
  const results = parseOr(run?.results, []);
  const { slots = [], sessionWait } = extraOf(run);
  const lines = [`Plan: ${name}`, `File: ${plan.file}`, `Run: ${run ? run.status : 'opened, not started yet'}`];
  if (slots.length) lines.push(`Current: ${slots.map((s) => `item ${s.current}${slotState(s) === 'running' ? '' : ` (${slotState(s)})`}`).join(', ')}`);
  if (sessionWait) lines.push(`Waiting: item ${sessionWait.number} starts by itself ${HELD[sessionWait.held] || `after the reset of the usage limit (${formatLocal(sessionWait.reset, LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' })})`}`);
  const compact = items.map((i) => `${i.n}=${i.state}`).join(', ');
  lines.push(detail ? 'Items:' : `Items: ${compact}`);
  if (detail) for (const i of items) lines.push(`${i.n}. ${i.state} — ${i.title}`);
  const last = results.slice(-RESULTS_SHOWN);
  if (last.length) {
    lines.push('Last results:');
    for (const r of last) lines.push(`${MARK[r.outcome] || '?'} item ${r.number}: ${oneLine(r.rule || '', RESULT_CUT)}`);
  }
  return lines.join('\n');
}

const bytes = (t) => Buffer.byteLength(t);
// The text for a linked plan, at most BLOCK_MAX bytes (long plans: compact item list; then cut).
export function statusText(name, run) {
  let t = describe(name, run);
  if (bytes(t) > BLOCK_MAX - bytes(HEAD) - 2) t = describe(name, run, { detail: false });
  const room = BLOCK_MAX - bytes(HEAD) - 2;
  while (bytes(t) > room) t = `${t.slice(0, Math.max(0, t.length - 40)).trimEnd()}…`;
  return t;
}

// The block behind the user turn; '' for a chat without a plan (and for sub-chats of items: they have their task).
export function planBlock(id) {
  try {
    const row = db.prepare('SELECT parent, plan_point FROM conversations WHERE id = ?').get(id);
    if (row?.parent && row.plan_point != null) return '';
    const l = linked(id);
    return l ? `${HEAD}\n${statusText(l.name, l.run)}` : '';
  } catch { return ''; /* a status problem must never stop a turn */ }
}
export const withPlanBlock = (text, id) => {
  const block = planBlock(id);
  return block ? `${text}\n\n${block}` : text;
};

// Owner of a chat for the role check: null = admin (or nobody); otherwise the user id up the parent chain.
function ownerOf(id) {
  for (let cur = id, i = 0; cur && i < 50; i++) {
    const row = db.prepare('SELECT owner_user_id, parent FROM conversations WHERE id = ?').get(cur);
    if (!row) return null;
    if (row.owner_user_id != null) return row.owner_user_id;
    cur = row.parent;
  }
  return null;
}

// Tool workplan_status: the live state of this chat's plan, or of the named plan when the caller may see its run
// (same rule as lastRun() in lib/workplans.js: a user only gets runs of their own chats). → text.
export function toolStatus(id, plan = '') {
  const own = linked(id);
  const wanted = String(plan || '').replace(/\.md$/, '');
  if (!wanted || wanted === own?.name) return own ? statusText(own.name, own.run) : 'No work plan is linked to this chat.';
  const admin = ownedByAdmin(id);
  const owner = ownerOf(id);
  const key = keyOfChat(id); // opened with an API key: only runs of that key's chats, as in chat_info
  const see = (parent) => (key ? keyOfChat(parent) === key : admin || (owner != null && ownedBy(parent, owner)));
  const run = runByName(wanted).find((r) => see(r.parent));
  return run ? statusText(wanted, run) : `No run of work plan "${wanted}" that you may see.`;
}
