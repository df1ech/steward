// Per-chat runtime state in memory (status, queue, running turn) and the listeners of the work plan.
import { db } from '../db.js';
import * as cli from '../cli.js';
import { logger } from '../log.js';
import { fill as fillText, tk as tt } from '../text.js';
import { emit } from './events.js';
import { keep, keepV } from './messages.js';

const log = logger('agent');

// Chat id -> runtime state { status, activity, activityV, queue, p (CLI process), turn, stopped, tasks, … }, created by state().
export const active = new Map();
// Open permission dialogs: task id -> { conversation, resolve, request, fallback, pushAnswer } (pushAnswer: #84, lib/agent/push-answer.js).
export const permissions = new Map();
// Open When-full questions (chat id -> { context, time }) until the user chooses or sends something; feeds the bell (lib/pending.js).
const fullOpen = new Map();
export const closeFull = (id) => { if (fullOpen.delete(id)) emit('pending-change', {}); };
export const markFull = (id, context) => { fullOpen.set(id, { context, time: Date.now() }); emit('pending-change', {}); };
export const openFull = () => [...fullOpen].map(([conversation, v]) => ({ conversation, ...v }));
export function state(id) {
  if (!active.has(id)) active.set(id, { status: 'done', activity: '', queue: [], q: null, abort: null });
  return active.get(id);
}

// Hook for lib/send-queue.js: the queue is stored whenever the status is sent (the queue changes together with it).
let queueSaver = null;
export const onQueue = (fn) => { queueSaver = fn; };

const RUNNING = ['busy', 'waiting'];
const TASK_CHARS = 80; // the caption of a task in a chat line
// How long the turn has been running, in ms (null = none): an age, so the clock of the browser does not matter (#600).
export const turnAge = (id) => { const s = active.get(id); return s && RUNNING.includes(s.status) && s.since ? Date.now() - s.since : null; };
export function sendStatus(id) {
  const s = state(id);
  try { queueSaver?.(id, s.queue); } catch (err) { log.warn('storing the queue failed', { conversation: id, err }); }
  emit('status', { conversation: id, status: s.status, activity: s.activity, activityV: s.activityV, queue: s.queue, turnAge: turnAge(id) });
}

// `activity` may also be a translation { s, w } (tk): the text goes to `activity` and the key to `activityV`.
/** @param {string} id @param {string} status @param {string | import('../text.js').Translation} [activity] */
export function setStatus(id, status, activity = '') {
  const s = state(id);
  const prior = s.status;
  const v = activity && typeof activity === 'object' ? activity : null;
  if (v) activity = fillText(v);
  s.status = status; s.activity = activity; s.activityV = v; s.last = Date.now();
  if (RUNNING.includes(status) && !RUNNING.includes(prior)) s.since = s.last;
  sendStatus(id);
  if (prior !== status) { keepTurn(id, status); call(statusListeners, id, status, activity); }
}
// On stopping (SIGTERM) the turn status freezes in the DB, so that CLIs that die along do not clear 'busy';
// at the next start interrupted() reads that state once and empties it.
let closing = false;
export const finish = () => { closing = true; };
export const isClosing = () => closing; // Steward is stopping: turns no longer start, and the ones that end are not processed as a result
function keepTurn(id, status) {
  if (closing) return;
  db.prepare('UPDATE conversations SET turn = ? WHERE id = ?').run(status === 'busy' || status === 'waiting' ? status : null, id);
}
let interruptedState = null;
export function interrupted() {
  if (interruptedState) return interruptedState;
  try {
    interruptedState = db.prepare("SELECT id, turn FROM conversations WHERE turn IN ('busy', 'waiting')").all();
    db.prepare('UPDATE conversations SET turn = NULL WHERE turn IS NOT NULL').run();
  } catch { interruptedState = []; /* no turn column or database: nothing was interrupted */ }
  return interruptedState;
}
export const reportInterrupted = (id) => keep(id, 'system', 'Interrupted by a restart of Steward.',
  { restartFurther: true, translate: { s: 'Interrupted by a restart of Steward.' } });
// Resume is not part of the process key of the CLI; an expired key makes the next turn start a new process
// (a switch between the local model and Claude must not reuse the old process with its old context).
export function expireProcess(id) {
  const p = cli.processOf(id);
  if (p) p.key = 'expired';
}
export const lastActivity = (id) => active.get(id)?.last || 0;
// Fork subchats get their status without setStatus(), which also writes the turn column for the restart logic.
export function setForkStatus(id, status, activity = '') {
  const s = state(id);
  s.status = status; s.activity = activity; s.activityV = undefined; s.last = Date.now();
  sendStatus(id);
}
export const statusOf = (id) => state(id).status;
// A tool call or background task is still running: no output is then normal (a long build or test).
export const toolRunning = (id) => {
  const s = active.get(id);
  return !!(s?.openTools?.size || [...(s?.tasks?.values() || [])].some((t) => t.status === 'busy'));
};
// A background task of this chat is still running (also between turns).
export const tasksRunning = (id) => [...(active.get(id)?.tasks?.values() || [])].filter((t) => t.status === 'busy').length;
export const taskRunning = (id) => tasksRunning(id) > 0;
export const BUSY_ERROR = 'Claude is still working: wait until done or stop first (Ctrl-C).';
export const isBusy = (id) => ['busy', 'waiting'].includes(state(id).status);
// Listeners (work plan): end of a turn, status change (e.g. 'waiting' for permission), a choice after the When-full
// question and a change of the access of a chat: its permission level or machine rules (AccessChange in approvals.js).
export const turnListeners = [];
const statusListeners = [];
const fullListeners = [];
export const accessListeners = [];
export const removeListeners = []; // awaited by remove() (lib/agent/chats.js) before it deletes anything
export const onTurnReady = (fn) => { turnListeners.push(fn); };
export const onStatus = (fn) => { statusListeners.push(fn); };
export const onFullChoice = (fn) => { fullListeners.push(fn); };
export const onAccess = (fn) => { accessListeners.push(fn); };
export const onBeforeRemove = (fn) => { removeListeners.push(fn); };
export const call = (list, ...args) => {
  for (const fn of list) {
    try { fn(...args); } catch (err) { log.warn('listener failed', { err }); } // a listener must not stop the turn
  }
};
// Starting the next queued message outside the end of a turn: set by lib/agent/turn.js (importing it where this is needed
// would be an import cycle).
let drain = (_id) => {};
export const onDrain = (fn) => { drain = fn; };
export const drainQueue = (id) => drain(id);
export const fullChoiceCreated = (id, how) => { closeFull(id); return call(fullListeners, id, how); };

// A fixed header (work plan subchats) goes to Claude as its own text block with a cache breakpoint,
// so that subchats of the same plan read that header from the cache. The TTL is 1h like the CLI's own; a 5m breakpoint before a 1h one is a 400.
export const cacheHead = new Map();
export const sender = new Map(); // chat id → web user name of the message being started (audit)
export function offQueue(id, qid) {
  const s = state(id);
  s.queue = s.queue.filter((w) => w.id !== qid);
  if (qid === s.brakeQueued) s.brakeLeadIn = false; // the braking message is taken back: the next one is ordinary (#772)
  sendStatus(id);
}

// One chat line for every background task that ends with the process. → true when there was one.
export function reportEndedTasks(id, reason) {
  const running = [...(state(id).tasks?.values() || [])].filter((t) => t.status === 'busy');
  for (const t of running) keepV(id, 'system', tt('The background task "{t}" was ended: {r}', { t: String(t.caption || t.id).slice(0, TASK_CHARS), r: reason }));
  return running.length > 0;
}

// Ends the CLI process of a chat whose work is over although something may still run on it: background tasks, or a turn the
// CLI starts by itself when such a task is done. With SIGINT and not close(): with a running task the CLI lives on after its
// stdin closes (measured on 2.1.357), SIGINT ends both at once. The session stays: a later message resumes it.
// reason (a text or tk) = why, in the chat line of every task that ends with it.
// → a promise for the end of the process, or null when there is none or the user is in a turn of their own.
export function endProcess(id, reason) {
  const p = cli.processOf(id), s = state(id);
  if (!p?.alive || (isBusy(id) && s.turn && !s.stopped)) return null;
  reportEndedTasks(id, reason);
  return p.stopped ? p.ready() : p.stop();
}

function refuseOpen(id) {
  for (const [taskId, t] of permissions) {
    if (t.conversation !== id) continue;
    permissions.delete(taskId);
    emit('permission-gone', { conversation: id, id: taskId }); // dialog in the browser closed
    t.resolve({ behavior: 'deny', message: 'Stopped by the user (Ctrl-C).', interrupt: true });
  }
}
// The queue is emptied by a stop: a braking message in it is gone, and its lead-in with it.
const dropQueue = (s) => { s.queue = []; s.brakeLeadIn = false; };

export async function stop(id) {
  const s = active.get(id);
  if (s && !s.p && !s.switches && (s.status === 'busy' || s.status === 'waiting') && s.turn) {
    // A turn that has no process yet (choosing the model with Auto, health check): the stop button must also keep it from
    // sending anything, the same as the emergency brake (openProcess reads earlyStop).
    dropQueue(s); s.earlyStop = true;
    setStatus(id, 'busy', 'stopping...');
    return true;
  }
  if (s && !s.p && !s.switches && !s.turn && s.status === 'waiting') {
    // Only a sub-agent still asks, between turns: refusing the question is the stop (#673).
    dropQueue(s); s.brakeStop = false;
    refuseOpen(id);
    setStatus(id, 'done');
    return true;
  }
  if (!s || (!s.p && !s.switches)) return false; // also during a process switch (the turn does not start then)
  dropQueue(s); // Ctrl-C also stops what was still in the queue, as in the terminal
  refuseOpen(id);
  s.stopped = true;
  setStatus(id, 'busy', 'stopping...');
  // Soft interrupt via the CLI's control protocol first (the process and its session stay); no answer or no end of the turn
  // in time → SIGINT; no end within 5 s → SIGTERM, then SIGKILL (lib/cli.js).
  if (s.p?.busy || s.p?.looseTurn) s.p.interrupt().catch(() => s.p?.stop());
  else s.p?.stop();
  return true;
}
