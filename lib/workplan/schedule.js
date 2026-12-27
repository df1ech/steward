// Which items of a running work plan start now, and when a run without running items ends.
// Built with the runner's own pieces (h), so the state of the runs stays in lib/workplan.js.
import { event } from '../db.js';
import { config } from '../config.js';
import { sessionLimit, waitOnSession } from '../limit.js';
import { tk as tt } from '../text.js';
import { lastOutcomes } from '../workplan-outcomes.js';
import { separate } from './load.js';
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
  // What the usage limits say about starting item p now: null = it may start, 'serial' = not beside another item, or the wait.
  function limitWait(run, p) {
    const sg = sessionLimit(); // hard limit on the measured session utilisation
    if (sg?.kind === 'serial' && run.slots.length) return 'serial';
    const sw = sg?.kind === 'stop' ? sg : waitOnSession(p.last?.estimate, run.name);
    if (sw && sg?.weekUtil != null) sw.weekUtil = sg.weekUtil;
    return sw;
  }
  function startReady(run, freeSlot) {
    const ready = readySet(run), max = run.parallel || MAX_PARALLEL;
    const next = run.open.filter((q) => !run.startedPoints.includes(q.number) && q.deps.every((n) => ready.has(n)));
    run.starting = next.slice(0, Math.max(0, max - run.slots.length)).map((q) => q.number); // for the note about the other items
    for (const p of next) {
      if (runs.get(run.parent) !== run || run.stopped || run.end || run.slots.length >= max) break;
      if (run.startedPoints.includes(p.number)) continue; // a failed start of the item before already handed it out
      const sw = limitWait(run, p);
      if (sw === 'serial') break; // one item at a time; distribute() runs again as soon as an item has finished
      if (sw) { sessionWait(run, p, sw); break; } // no longer fits in the current 5-hour session: wait until the reset
      run.sessionWait = null;
      run.startedPoints.push(p.number);
      setAsideOldReport(run, p.number);
      if (freeSlot && !run.retry?.[p.number] && !separate(p) && mayBundle(freeSlot, p)) { bundle(run, freeSlot, p); freeSlot = null; continue; }
      newPoint(run, p, retryOptions(run, p));
    }
    run.starting = [];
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
