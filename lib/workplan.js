// Work plans: a plan file with a checklist (<name>.md in the work plans folder), run item by item in subchats.
import { lastOutcomes } from './workplan-outcomes.js';
import { event } from './db.js';
import * as realAgent from './agent.js';
import { accessIsOpen, isOpen } from './agent/rules.js';
import { fill as fillText, tk as tt } from './text.js';
import { MINUTE } from './time.js';
import { planLimit } from './limit.js';
import { statusCode } from './workplan-status.js';
import { read, lintPlan, lintMessage } from './workplan/plan.js';
import { POPUP_WHY, chosenForce } from './workplan/force.js';
import { workplanRoutes } from './workplan/routes.js';
import { reviewRunning } from './workplan/review-guard.js';
import { createRunTable, keepRun, loadRun } from './workplan/run-store.js';
import { createLaunch } from './workplan/launch.js';
import { MAX_PARALLEL, createSchedule } from './workplan/schedule.js';
import { REM_FACTOR, createFinish } from './workplan/finish.js';
import { createTurns } from './workplan/turns.js';
import { createSupervisor } from './workplan/unattended.js';
import { stallReport } from './workplan/stall.js';
import { createSubControl, openRefusal, registerControl, setMechanism } from './workplan/supervise-sub.js';
import { createPause } from './workplan/pause.js';
import { httpError } from './http-error.js';
import { createChildGo } from './workplan/child-go.js';
import { createItemAccess, startAccess } from './workplan/level.js';
import { superviseRoutes } from './workplan/supervise-routes.js';
import { startWaitAlert } from './workplan/wait-alert.js';
import { createRecovery } from './workplan/recover.js';
import { createBackgroundWait } from './workplan/background.js';
import { createRetry } from './workplan/retry.js';
import { createSessionWait } from './workplan/session-wait.js';
import { createRestartWait } from './workplan/verdict.js';
import { openNew as openPlanChat } from './workplan/open.js';
import { startText } from './workplan/texts.js';

export { lintText, lintMessage } from './workplan/plan.js';

// Every item runs in a fresh subchat (only context + that item), or is appended to the subchat of a finished small
// item (bundling); per item one final line comes back in the main conversation. Items run in parallel when they do
// not depend on each other: an indented line "Na: 2, 3" (or "Na: 1-4", "Na: geen") under an item says which items it
// waits for; without a Na line an item waits for the item before it. At most MAX_PARALLEL run at a time. After a ✗ or
// the stop button nothing new starts; running items finish, then the summary comes. Permission per action still applies.

// The chat engine; tests replace the parts they simulate (inject).
let agent = realAgent;
export function inject(stub) { agent = stub ? { ...realAgent, ...stub } : realAgent; }

const WATCHDOG_MS = MINUTE;
const RECOVER_DELAY_MS = 1500;
const BUNDLE_SEND_DELAY_MS = 1000; // wait until the previous turn of the subchat has completely finished
const STOP_SAFETY_MS = 3000;
const STOP_GIVE_UP_MS = 30_000; // a stopped sub-chat that is still busy after this long is reported as not confirmed
const SESSION_RETRY_MS = 30_000;
// Main conversation → run { parent, name, file, context, open, started, slots, status, stopped, end, total, results,
// reported, startedPoints, rem }; slots = running items. workplan_runs (one row per main chat) holds the same.
const runs = new Map();

// An error in the limit check must never block the popup (warning, not a block).
const limitOfPlan = (p) => { try { return planLimit(p); } catch (e) { event('error', `Work plan limit check: ${e.message}`); return null; } };

// A notification must never make the chain get stuck (e.g. if the main conversation was deleted in the meantime).
// text = a string, or a translation (tt): the chat keeps the English text, the page shows it in the language of the interface.
const report = (id, text, details = null) => { try { agent.reportInConversation(id, fillText(text), typeof text === 'string' ? details : { ...(details || {}), translate: text }); } catch (e) { event('error', `Work plan notice in ${id} failed: ${e.message}`); } };

export function state(parent) {
  const r = runs.get(parent);
  if (!r) return null;
  // current is a text with all running items ("3, 6") so that the fixed line shows "punt 3, 6 van 7".
  const current = r.slots.map((s) => s.current).sort((a, b) => a - b).join(', ') || null;
  return { name: r.name, current, total: r.total, sub: r.slots[0]?.sub || null, active: r.slots.map((s) => ({ point: s.current, sub: s.sub })),
    stopped: r.stopped, status: statusCode(r), go: childGo.summary(r), ready: lastOutcomes(r.results).done.length,
    ...lastOutcomes(r.results) }; // done/failed lists feed the step bar; a retried item counts by its last outcome
}
// Plan name and item number of a subchat (for the bell and the When-full popup); null for a chat outside a plan.
export function planOf(id) { const { run, slot } = ofSub(id); return run ? { plan: run.name, point: slot.current, parent: run.parent, wait: slot.wait || null } : null; }
// The running item of a sub-chat for the question about a large skill (lib/agent/skill-gate.js), or null.
function itemOf(id) {
  const { run, slot } = ofSub(id);
  return run ? { unattended: unattended(run), skills: run.open.find((p) => p.number === slot.current)?.skills || [] } : null;
}
// Subchats of running plans whose item waits for the When-full choice.
export const waitingFull = () => [...runs.values()].flatMap((run) => run.slots.filter((s) => s.wait === 'full' && s.sub).map((s) => ({ conversation: s.sub })));
const sendState = (parent) => agent.emit('workplan', { conversation: parent, state: state(parent) });
// What lib/workplan/*.js works with; the runs stay here. The parts below are made with it: what they add is looked up at the call.
const hooks = {
  get agent() { return agent; }, notifyHA: (title, text) => agent.notifyHA(title, text), inheritOwner: (to, from) => agent.inheritOwner(to, from), reportInterrupted: (id) => agent.reportInterrupted(id),
  runs, ofSub, report, keepRun, sendState, loadRun, start, limitOfPlan,
  closePoint: (run, slot, outcome, answer, reason, how) => finish.closePoint(run, slot, outcome, answer, reason, how),
  armTimer: (run, at) => session.armTimer(run, at), assess: (run, slot, end, answer) => finish.assess(run, slot, end, answer), distribute: (parent, freeSlot) => schedule.distribute(parent, freeSlot), end: (parent, how, reason) => finish.end(parent, how, reason),
  resumeLimited: (run, send) => supervisor.resumeLimited(run, send), sendDelayMs: BUNDLE_SEND_DELAY_MS, sendAssignment: (run, slot) => launch.sendAssignment(run, slot), retryMs: SESSION_RETRY_MS,
};
const supervisor = createSupervisor(hooks);
const { unattended, supervise } = supervisor;
const { closePoint, distribute, end } = hooks;
const session = createSessionWait({ report, retryMs: SESSION_RETRY_MS, wake: (run) => { supervisor.resumeLimited(run); distribute(run.parent); } });
const { recover, pendingRun } = createRecovery(hooks);
const subControl = createSubControl(hooks);
const childGo = createChildGo(hooks);
const itemAccess = createItemAccess(hooks);
registerControl(subControl);
// Main chat controls (#12): steer (#90), pause/resume (#267).
const pauser = createPause(hooks, ofSub);
const launch = createLaunch(hooks, { reuseAccess: itemAccess.reuse });
const retry = createRetry({ report, keepRun, distribute, skippedNumbers: supervisor.skippedNumbers });
const schedule = createSchedule(hooks, { ...supervisor, ...retry, ...launch, sessionWait: session.sessionWait });
const finish = createFinish(hooks, supervisor);
const turns = createTurns(hooks, { ...supervisor, pauser, childGo, restartWait: createRestartWait(hooks, supervisor.sendLater), bg: createBackgroundWait(hooks, supervisor.unattended) });
export const { further, watchdog } = turns;
// Why this web user may not let the plan of chat `id` go on after the When-full question ('' = may): the waiting item or
// the items that start next act without asking (openRefusal).
export function furtherRefusal(actor, id) {
  const run = runs.get(id) || ofSub(id).run;
  return run ? openRefusal(actor, run.parent, accessIsOpen(startAccess(run)) || run.slots.some((s) => s.wait === 'full' && isOpen(s.sub))) : '';
}
setMechanism({ steer: (sub, text) => agent.steerText(sub, text, { by: 'main chat' }), pause: pauser.pause, resume: pauser.resume });
// Run snapshots for lib/workplan/stall.js (in memory: with the unstored session wait).
const stallSnapshots = () => [...runs.values()].map((r) => ({ name: r.name, unattended: unattended(r), status: r.end ? 'ended' : r.status, sessionWaitUntil: r.sessionWait?.reset || 0, keptAt: r.keptAt || 0,
  slots: r.slots.map((s) => ({ number: s.current, sub: s.sub, limitUntil: s.limitUntil || 0, paused: !!s.paused, activeAt: s.sub ? turns.lastActive(s.sub) : 0 })) }));
export const stallOverview = (options) => stallReport(stallSnapshots(), options);
export { recover };
export const openNew = (source, name, options) => openPlanChat(hooks, source, name, options);
function ofSub(id) { for (const run of runs.values()) { const slot = run.slots.find((s) => s.sub === id); if (slot) return { run, slot }; } return {}; }

// options.rem = chosen per plan in the 🔐 popup (off by default): an item stops at REM_FACTOR× its Last estimate.
// options.models = { [number]: { model, effort } } from the same popup, only what was changed there. options.expect = the hash
// of the plan the popup showed: another plan by now is refused (409), because its choices belong to numbers of the old one.
export function start(parent, name, options = {}) {
  if (runs.has(parent)) throw new Error('A work plan is already running in this chat.');
  // The same plan twice (another chat, the panel or MCP) would start items twice: refused for every route.
  for (const other of runs.values()) if (other.name === name) throw new Error(`Work plan "${name}" is already running in another chat; stop it there first.`);
  const pending = pendingRun(parent, name);
  if (pending) throw new Error(`Steward was just restarted and still has to resume work plan "${pending.name}"; try again in a few seconds.`);
  if (reviewRunning(name)) throw new Error('A Gemini review series is running on this work plan; start it when the series has ended.');
  const plan = read(name);
  if (options.expect && options.expect !== plan.hash) throw httpError('The work plan changed since this window opened; check the choices again.', 409);
  const errors = lintPlan(plan); // do not start until the plan is correct
  if (errors.length) throw new Error(`The work plan has errors and cannot be started: ${lintMessage(errors)}`);
  const exists = new Set(plan.points.map((_, i) => i + 1));
  const open = plan.points.map((p, i) => ({ ...p, number: i + 1, deps: (p.after ?? (i ? [i] : [])).filter((n) => exists.has(n) && n !== i + 1) })).filter((p) => !p.ready);
  if (!open.length) throw new Error('All items of this work plan are already ticked off.');
  // The model/effort per item chosen in the start popup (#307) replaces the plan's own; stored with the run (run.open).
  for (const p of open) p.force = chosenForce(options.models?.[p.number], p.force);
  const run = { parent, name, file: plan.file, context: plan.context, open, startedPoints: [], slots: [], status: 'running', stopped: false, end: null, total: plan.points.length,
    results: [], reported: {}, started: Date.now(), rem: !!options.rem,
    retryFailedAtEnd: plan.retryAtEnd === true, retriedAtEnd: false, retry: {} };
  runs.set(parent, run);
  supervise(run);
  keepRun(run);
  report(parent, startText(run, { parallel: MAX_PARALLEL, remFactor: REM_FACTOR }), { workplanStarted: name });
  // An invalid Model:/Effort: line is said in the chat too: an unattended start shows no popup (#742).
  for (const p of open.filter((q) => q.force?.why !== POPUP_WHY)) for (const w of p.forceWarnings || []) report(parent, tt('⚠ item {n}: {w}', { n: p.number, w }), { workplanPoint: p.number });
  event('chat', `Work plan ${name} started in ${parent}`);
  distribute(parent);
  return state(parent);
}

export async function stop(parent) {
  const run = runs.get(parent);
  if (!run) return false;
  run.stopped = true;
  keepRun(run); sendState(parent);
  if (!run.slots.length) end(parent, 'stopped');
  for (const slot of [...run.slots]) {
    const sub = slot.sub;
    if (!(agent.isBusy(sub) && await agent.stop(sub))) closePoint(run, slot, 'stopped', agent.lastAnswerSince(sub, slot.pointStart), 'stopped by the user');
  }
  // Safety net if a subchat no longer reports back: "stopped" is only reported once the sub-chat is not busy any more;
  // a sub-chat that is still ending gets more time (STOP_GIVE_UP_MS) before it is reported as not confirmed.
  const started = Date.now();
  const sweep = () => {
    if (runs.get(parent) !== run) return;
    const giveUp = Date.now() - started >= STOP_GIVE_UP_MS;
    for (const slot of [...run.slots]) {
      const still = slot.sub && agent.isBusy(slot.sub);
      if (still && !giveUp) continue;
      closePoint(run, slot, 'stopped', '', still ? 'stop requested; the sub-chat did not confirm that it has ended' : 'stopped by the user');
    }
    if (runs.get(parent) !== run) return;
    if (!run.slots.length) end(parent, 'stopped');
    else setTimeout(sweep, STOP_SAFETY_MS).unref?.();
  };
  setTimeout(sweep, STOP_SAFETY_MS).unref?.();
  return true;
}

// A chat is about to be deleted (#686): the plan of a main chat is stopped, or it would go on unseen without a stop button;
// an item whose sub-chat goes ends as stopped, without another attempt.
export async function chatRemoved(id) {
  if (runs.has(id)) {
    await stop(id);
    const run = runs.get(id); // still waiting for a sub-chat to confirm: the chat is gone before that
    for (const slot of [...(run?.slots || [])]) closePoint(run, slot, 'stopped', '', 'the main chat was deleted');
    if (run && runs.get(id) === run) end(id, 'stopped');
    return;
  }
  const { run, slot } = ofSub(id);
  if (run) closePoint(run, slot, 'stopped', agent.lastAnswerSince(id, slot.pointStart), 'its sub-chat was deleted');
}

// Called once at start: table, agent hooks, watchdogs (#221 wait-alert.js), recovery.
export function init() {
  createRunTable();
  agent.onTurnReady(turns.onTurnReady);
  // WERKPLAN-START after an explicit instruction: the same path as the buttons; the chat first shows the access popup.
  agent.onWorkplanStart((source, name) => openNew(source, name, { accessQuestion: true }).id);
  agent.onFullChoice(turns.onFullChoice);
  agent.onStatus(turns.onStatus);
  agent.onAccess(itemAccess.changed);
  agent.onBeforeRemove(chatRemoved);
  agent.registerPlanOfGrant(itemAccess.planOfGrant);
  agent.registerItemOf(itemOf);
  childGo.follow(agent, (id) => ofSub(id).run, sendState); // the waiting list in the main chat follows the questions of the sub-chats (#12)
  setInterval(() => { try { watchdog(); } catch (e) { event('error', `Work plan watchdog: ${e.message}`); } }, WATCHDOG_MS).unref();
  startWaitAlert(hooks);
  setTimeout(() => { try { recover(); } catch (e) { event('error', `Work plan recovery: ${e.message}`); } }, RECOVER_DELAY_MS);
}

export function routes(app, required) {
  workplanRoutes(app, required, { start, stop, openNew, further, furtherRefusal, limitOfPlan, getAgent: () => agent });
  superviseRoutes(app, required, { subControl, childGo, stallOverview });
}
