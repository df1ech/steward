// The main chat as supervisor of its work plan sub-chats (#12): stop, steer, pause/resume one sub-chat, read its report
// and keep a log of every supervisor action. This is only the call layer:
// - stop uses what exists (agent.stop → the usual "stopped" outcome of the item);
// - steer / pause / resume need the mechanism of #90/#91 (lib/agent/steer.js, interrupt.js). It is plugged in with
//   setMechanism(); until then these actions answer "not available" (and are still logged as refused);
// - answering a permission of a sub-chat from the main chat is NOT here: "deferred: waits for #76".
// Nothing here changes a level or a machine rule, approves a permission or runs a command: a steer text is an ordinary
// user message to the sub-chat, which still asks for every action as before.
import { db } from '../db.js';
import { isAdmin, OPEN_REFUSED } from '../roles.js';
import { ownedBy } from '../agent/chats.js';
import { isOpen, ownerRole } from '../agent/rules.js';
import { mask } from '../file.js';
import { tk as tt } from '../text.js';
import { oneLine, reportPath } from './texts.js';
import fs from 'node:fs';
import { createPlanEdit } from './edit.js';

export const ACTIONS = ['stop', 'steer', 'pause', 'resume'];
export const REPORT_MAX = 3000;
const TEXT_MAX = 2000;

let mechanism = null; // { steer(sub, text), pause(sub), resume(sub) }; lib/workplan.js plugs in steer (#90)
export function setMechanism(m) { mechanism = m || null; }
let impl = null; // set by lib/workplan.js (it owns the runs); the permission socket (approvals.js) reaches it through toolSub()
export function registerControl(i) { impl = i; }

let ready = false;
function ensureLog() {
  if (ready) return;
  db.exec(`CREATE TABLE IF NOT EXISTS wp_supervisor_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, parent TEXT NOT NULL,
    sub TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL)`);
  ready = true;
}
export function logAction(parent, sub, action, actor, detail, outcome) {
  ensureLog();
  db.prepare('INSERT INTO wp_supervisor_log (ts, parent, sub, action, actor, detail, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(Date.now(), parent, sub, action, actor, oneLine(mask(String(detail || '')), 300), outcome);
}
// Newest first; per sub-chat or for the whole main chat.
export function actionLog(parent, sub = null, limit = 50) {
  ensureLog();
  return sub
    ? db.prepare('SELECT ts, sub, action, actor, detail, outcome FROM wp_supervisor_log WHERE parent = ? AND sub = ? ORDER BY id DESC LIMIT ?').all(parent, sub, limit)
    : db.prepare('SELECT ts, sub, action, actor, detail, outcome FROM wp_supervisor_log WHERE parent = ? ORDER BY id DESC LIMIT ?').all(parent, limit);
}

// The last row about a conflict proposal (#269) since `since` (the start of the run), however many other actions followed.
function lastConflict(parent, since) {
  ensureLog();
  return db.prepare("SELECT action, detail, outcome FROM wp_supervisor_log WHERE parent = ? AND ts >= ? AND action IN ('conflict', 'conflict-confirm') ORDER BY id DESC LIMIT 1").get(parent, since || 0) || null;
}

// Who may control the sub-chats of `parent`: an admin, or the owner of that chat. `actor` is a web session ({ user, role })
// or { chat } for the main chat's own tool call (it may only act on its own run).
export function mayControl(actor, parent) {
  if (actor?.chat) return actor.chat === parent;
  return !!actor && (isAdmin(actor) || (actor.user != null && ownedBy(parent, actor.user)));
}
// The second lock behind the role hook (SAFE_IN_OPEN in lib/roles.js, #669): who is no admin puts no text or work into a chat
// that acts without asking. → the refusal, or ''. itemsOpen = what this would reach (a sub-chat, the items that start) is
// open, which it can be while the main chat asks. A tool call of the main chat does what its owner asks of it; a main chat
// that is open itself is only worked in by an admin.
export function openRefusal(actor, parent, itemsOpen) {
  const byAdmin = actor?.chat ? isOpen(parent) || ownerRole(parent) !== 'user' : isAdmin(actor);
  return !byAdmin && (itemsOpen || isOpen(parent)) ? OPEN_REFUSED : '';
}
const actorName = (a) => (a?.chat ? `chat:${a.chat}` : `user:${a?.user ?? '?'}`);

// Why a steer or resume does not go into the sub-chat → [message, code], or null.
function notInto(actor, parent, sub, action, text) {
  if (action === 'pause') return null;
  const open = openRefusal(actor, parent, isOpen(sub));
  if (open) return [open, 403];
  if (action !== 'steer') return null;
  if (!text) return ['A steer needs a text.', 400];
  return text.length > TEXT_MAX ? [`The steer text is ${text.length} characters, more than the ${TEXT_MAX} allowed; nothing was sent.`, 400] : null;
}

export function createSubControl(h) {
  const slotOf = (parent, sub) => h.runs.get(parent)?.slots.find((s) => s.sub === sub) || null;

  // → { code, ok, message }. code mimics HTTP so the route can pass it on: 403 = not yours, 404 = no such running sub-chat.
  async function control(actor, parent, sub, action, text = '') {
    if (!mayControl(actor, parent)) return { code: 403, ok: false, message: 'Not allowed: this is not your work plan.' };
    if (!ACTIONS.includes(action)) return { code: 400, ok: false, message: `Unknown action "${action}" (use ${ACTIONS.join(', ')}).` };
    const run = h.runs.get(parent), slot = slotOf(parent, sub);
    if (!run || !slot) return { code: 404, ok: false, message: 'This sub-chat is not a running item of your work plan.' };
    const full = String(text || '').trim(), note = full.slice(0, TEXT_MAX);
    const by = actorName(actor);
    const done = (ok, message, code = ok ? 200 : 409) => { logAction(parent, sub, action, by, `item ${slot.current}${note ? `: ${note}` : ''}`, ok ? 'done' : `refused: ${message}`); return { code, ok, message }; };
    const waiting = action === 'steer' ? h.conflictBlocker?.(parent) : null; // stopping is never held up
    if (waiting) return done(false, waiting);
    if (action === 'stop') return done(...await stopItem(parent, run, slot, sub, by));
    const no = notInto(actor, parent, sub, action, full);
    if (no) return done(false, ...no);
    return done(...await viaMechanism(parent, slot, sub, action, note, by));
  }
  // → [ok, message, code?] for done(). Stop uses the existing path: the usual "stopped" outcome of the item follows.
  async function stopItem(parent, run, slot, sub, by) {
    if (!(h.agent.isBusy(sub) && await h.agent.stop(sub))) h.closePoint(run, slot, 'stopped', h.agent.lastAnswerSince(sub, slot.pointStart), 'stopped from the main chat');
    h.report(parent, tt('■ item {n} stopped from the main chat ({u}).', { n: slot.current, u: by }), { sub, workplanPoint: slot.current });
    return [true, `Item ${slot.current} is being stopped; the usual "stopped" outcome follows.`];
  }
  // steer / pause / resume: only through the mechanism of #90/#91 (setMechanism); 501 until it is plugged in.
  async function viaMechanism(parent, slot, sub, action, note, by) {
    const fn = mechanism?.[action];
    if (typeof fn !== 'function') return [false, `"${action}" is not available yet: it needs the steer/interrupt mechanism (#90/#91).`, 501];
    try { await fn(sub, note); } catch (e) { return [false, e.status ? e.message : `The mechanism failed: ${e.message}`, e.status || 500]; }
    h.report(parent, action === 'steer' ? tt('⚙ item {n}: steer — {t} (from the main chat, {u}).', { n: slot.current, t: oneLine(note, 120), u: by }) : tt(action === 'pause' ? '⚙ item {n}: pause (from the main chat, {u}).' : '⚙ item {n}: resume (from the main chat, {u}).', { n: slot.current, u: by }), { sub, workplanPoint: slot.current });
    return [true, `${action} sent to item ${slot.current}.`];
  }

  // The stored run of a main chat whose plan has ended: the reports stay readable.
  function endedRun(parent) {
    const row = db.prepare('SELECT * FROM workplan_runs WHERE parent = ?').get(parent);
    try { return row ? h.loadRun(row) : null; } catch { return null; /* a broken row */ }
  }
  // Capped, masked text of the last result or the live answer of one item. Read-only.
  function subReport(actor, parent, sub, max = REPORT_MAX) {
    if (!mayControl(actor, parent)) return { code: 403, ok: false, message: 'Not allowed: this is not your work plan.' };
    const run = h.runs.get(parent) || endedRun(parent);
    const slot = slotOf(parent, sub);
    const number = slot?.current ?? [...(run?.results || [])].reverse().find((r) => r.sub === sub)?.number;
    if (!run || number == null) return { code: 404, ok: false, message: 'This sub-chat belongs to no item of your work plan.' };
    let body = '';
    try { body = fs.readFileSync(reportPath(run.name, number), 'utf8'); } catch { /* no report file yet */ }
    if (!body) body = slot ? h.agent.lastAnswerSince(sub, slot.pointStart) : (run.results.filter((r) => r.number === number).at(-1)?.text || '');
    const clean = mask(String(body || '(nothing yet)')).slice(-Math.min(max, REPORT_MAX));
    return { code: 200, ok: true, message: `Item ${number}:\n${clean}` };
  }
  // Changing the plan itself (add/drop/reorder/rewrite, #268): lib/workplan/edit.js.
  const { edit, blocker } = createPlanEdit(h, { logAction, mayControl, openRefusal, actorName, lastConflict });
  h.conflictBlocker = blocker;
  return { control, subReport, edit };
}

// Tool paths: `id` = the chat that called. Only a main chat acts on its own run. "Control" is not in FREE_TOOLS, so the
// normal permission path asks the user first; the report is read-only and free.
export async function toolSubReport(id, input = {}) {
  if (!impl) return 'No work plan runs here.';
  const r = impl.subReport({ chat: id }, id, String(input.sub || ''));
  return `${r.ok ? '' : 'Refused: '}${r.message}`;
}
export async function toolPlanEdit(id, input = {}) {
  if (!impl) return 'No work plan runs here.';
  const r = await impl.edit({ chat: id }, id, input);
  return `${r.ok ? '' : 'Refused: '}${r.message}`;
}
export async function toolSubControl(id, input = {}) {
  if (!impl) return 'No work plan runs here.';
  const r = await impl.control({ chat: id }, id, String(input.sub || ''), String(input.action || ''), input.text);
  return `${r.ok ? '' : 'Refused: '}${r.message}`;
}
