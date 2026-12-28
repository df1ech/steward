// Which items of a running work plan start now, and when a run without running items ends.
// Built with the runner's own pieces (h), so the state of the runs stays in lib/workplan.js.
import { event } from '../db.js';
import { config } from '../config.js';
import { modelLimit, planFactor, sessionLimit, waitOnSession } from '../limit.js';
import { pointChoice } from '../auto.js';
import { familyOf } from '../model-catalog.js';
import { holdOf } from '../workplan-status.js';
import { tk as tt } from '../text.js';
import { lastOutcomes } from '../workplan-outcomes.js';
import { separate } from './load.js';
import { tokensOf } from './run-store.js';
import { keepOldReport, unresolved } from './rerun.js';
import { FAILED } from './unattended.js';

export const MAX_PARALLEL = config.limits.workplan_parallel;

// p = the pieces of the other modules: supervisor (unattended.js), retry.js, launch.js and session-wait.js.
export function createSchedule(h, p) {
  const { runs, keepRun, sendState, end } = h;
  const { supervise, unattended, failedNumbers, skippedNumbers, retryAtEnd, retryOptions, mayBundle, newPoint, bundle, sessionWait } = p;

  // Done = ticked before the run (not in open) or ✓ in this run.
  function readySet(run) {
    const open = new Set(run.open.map((p) => p.number));
    const k = new Set(lastOutcomes(run.results).done);
    for (let n = 1; n <= run.total; n++) if (!open.has(n)) k.add(n);
    return k;
  }
  // Start items whose Na items are done (up to the limit); freeSlot = subchat of an item that just got ✓ (bundling).
  function distribute(parent, freeSlot = null) {
    const run = runs.get(parent);
    if (!run) return;
    supervise(run);
    if (!run.stopped && !run.end) startReady(run, freeSlot);
    if (runs.get(parent) !== run) return;
    if (!run.slots.length) { endIfIdle(run); return; }
    keepRun(run); sendState(parent);
  }
  // An item announced a restart of Steward: a new item, of any plan, would keep it from ever becoming quiet (#682).
  // verdict.js ends that wait if no restart comes.
  const restartPlanned = () => [...runs.values()].some((r) => r.slots.some((x) => x.wait === 'restart'));
  // Items of other plans that are working now: "one item at a time" holds for all plans together (#788).
  const working = (slot) => !holdOf(slot) && slot.wait !== 'full';
  const elsewhere = (run) => [...runs.values()].filter((r) => r !== run).reduce((n, r) => n + r.slots.filter(working).length, 0);
  // What an item is still expected to use: its estimate times the factor of its plan, less what it has used.
  const expectedOf = (run, point) => (point?.last?.estimate || 0) * planFactor(run.name).factor;
  const reservedNow = () => [...runs.values()].reduce((sum, r) => sum + r.slots.filter(working).reduce((n, x) => {
    const left = expectedOf(r, r.open.find((q) => q.number === x.current)) - (x.sub ? Math.max(0, tokensOf(x.sub) - (x.tokensStart || 0)) : 0);
    return n + Math.max(0, left);
  }, 0), 0);
  // The model item p would start on: the step of a retry, else the choice for its text (lib/auto.js).
  const familyFor = (run, p) => familyOf(run.retry?.[p.number]?.model || pointChoice({ text: p.text || '', kind: p.last?.kind, force: p.force }).model);
  // What holds item p back right now: null = it may start, else the wait. ahead = the items chosen in the same round,
  // extra = what those are expected to use. held = waits for something else than a reset (session-wait.js).
  function limitWait(run, p, ahead, extra) {
    if (restartPlanned()) return { held: 'restart', all: true };
    const sg = sessionLimit(); // hard limit on the measured session utilisation
    if (sg?.kind === 'serial' && run.slots.length + ahead + elsewhere(run)) return { held: 'serial', all: true };
    /** @type {any} */
    let sw = sg?.kind === 'stop' ? { ...sg, all: true } : modelLimit(familyFor(run, p)) || waitOnSession(p.last?.estimate, run.name);
    if (!sw) {
      // Fits by itself, but not beside what the running items are still going to use (#681).
      const room = waitOnSession(p.last?.estimate, run.name, Date.now(), reservedNow() + extra);
      if (room) sw = { ...room, held: 'room' };
    }
    if (sw && sg?.weekUtil != null) sw.weekUtil = sg.weekUtil;
    return sw;
  }
  // The items of one round. An item that is too large does not hold back the smaller ones behind it (#789).
  function pick(run, next, max) {
    const chosen = [];
    let waiting = null, extra = 0;
    for (const p of next) {
      if (run.slots.length + chosen.length >= max) break;
      const sw = limitWait(run, p, chosen.length, extra);
      if (!sw) { chosen.push(p); extra += expectedOf(run, p); continue; }
      // A model that is used up stays so for days: another wait must not sit behind its timer.
      if (!waiting || (waiting.sw.family && !sw.family)) waiting = { p, sw };
      if (sw.all) break;
    }
    return { chosen, waiting };
  }
  function startReady(run, freeSlot) {
    const ready = readySet(run), max = run.parallel || MAX_PARALLEL;
    const next = run.open.filter((q) => !run.startedPoints.includes(q.number) && q.deps.every((n) => ready.has(n)));
    const { chosen, waiting } = pick(run, next, max);
    run.starting = chosen.map((q) => q.number); // for the note about the other items
    startChosen(run, chosen, max, freeSlot);
    run.starting = [];
    settle(run, waiting);
  }
  function startChosen(run, chosen, max, freeSlot) {
    for (const p of chosen) {
      if (runs.get(run.parent) !== run || run.stopped || run.end || run.slots.length >= max) break;
      if (run.startedPoints.includes(p.number)) continue; // a failed start of the item before already handed it out
      run.startedPoints.push(p.number);
      if (run.waitSaid?.startsWith(`${p.number}:`)) run.waitSaid = null;
      setAsideOldReport(run, p.number);
      if (freeSlot && !run.retry?.[p.number] && !separate(p) && mayBundle(freeSlot, p)) { bundle(run, freeSlot, p); freeSlot = null; continue; }
      newPoint(run, p, retryOptions(run, p));
    }
  }
  // After a round: the first item that was held back says why, or the wait of an earlier round is over.
  function settle(run, waiting) {
    if (runs.get(run.parent) !== run || run.stopped || run.end) return;
    // Beside running items of the same plan "one at a time" needs no message: this runs again when one has finished.
    if (!waiting || (waiting.sw.held === 'serial' && run.slots.length)) run.sessionWait = null;
    else if (!run.startedPoints.includes(waiting.p.number)) sessionWait(run, waiting.p, waiting.sw);
  }
  // A report left by an earlier run of this plan must not count as the report of this one (#395): it is renamed, not removed.
  function setAsideOldReport(run, number) {
    if (run.results.some((r) => r.number === number)) return; // a later attempt in this run
    try { keepOldReport(run.name, number); } catch (e) { event('error', `Work plan ${run.name}: old report of item ${number} not renamed: ${e.message}`); }
  }
  const notStarted = (run) => run.open.filter((p) => !run.startedPoints.includes(p.number)).map((p) => p.number);
  // Unattended, and only items are left that depend on a ✗: the failed ones start once more, or the run ends. → true: dealt with.
  function endOnFailures(run) {
    const failed = unattended(run) ? failedNumbers(run) : [];
    if (!failed.length) return false;
    const skipped = skippedNumbers(run);
    if (!notStarted(run).every((n) => skipped.includes(n))) return false;
    if (retryAtEnd(run, failed)) return true; // only when nothing is left to start: an item may still wait for the usage limit (#396)
    end(run.parent, 'error', skipped.length ? tt('item {l} failed; skipped because they depend on it: {s}', { l: failed.join(', '), s: skipped.join(', ') }) : tt('item {l} failed', { l: failed.join(', ') }));
    return true;
  }
  // A ✗ or ■ of another item than the one that was run again ends the run on that item. → true: ended.
  function endOnUnresolved(run, settled) {
    const left = unresolved(run);
    if (!left.length || (!settled && run.sessionWait)) return false;
    end(run.parent, left.some((r) => FAILED.has(r.outcome)) ? 'error' : 'stopped', left.map((r) => `item ${r.number} ${r.outcome}`).join(', '));
    return true;
  }
  // No item running: the chain ends, waits for the session reset, or is stuck on Na lines that can never be met.
  function endIfIdle(run) {
    const parent = run.parent;
    if (run.stopped) { end(parent, 'stopped'); return; }
    if (run.end) { end(parent, run.end.how, run.end.reason); return; }
    const settled = run.startedPoints.length >= run.open.length;
    if (endOnFailures(run) || endOnUnresolved(run, settled)) return;
    if (settled) { end(parent, 'done'); return; }
    if (run.sessionWait) { keepRun(run); sendState(parent); return; }
    end(parent, 'error', tt('item {l} waits for items that will never be done (check the Na lines)', { l: notStarted(run).join(', ') }));
  }

  return { distribute };
}
