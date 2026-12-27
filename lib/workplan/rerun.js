// Change a running work plan from the main chat (#268, part 2): run a finished or failed item again, and change the
// parallel limit of the run. Used by edit.js, under the same plan lock and with the same logging.
// Re-run: the item gets a fresh sub-chat; its earlier results stay in the run (flagged `rerun`, so they no longer count
// as done or failed) and its earlier report is kept under another name. Items that already started are never touched:
// a re-run of a done item does not restart the items that ran after it, only the items that have not started wait for it.
// With a text the item is rewritten in the same step (edit.js). An earlier ✗ or ■ of another item stays what it is: the run
// then ends on that item, not as done.
// Limit: the most items of this run that run at the same time; running items always finish (lowering only stops new
// starts until fewer run). The "After:"/"Na:" lines (the other half of the parallelism) are changed with op reorder.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { reportPath } from './texts.js';

// Upper bound for a limit set from the main chat: the configured default or 10, whichever is higher.
export const parallelCap = () => Math.max(10, config.limits.workplan_parallel);
export const parallelOf = (run) => run.parallel || config.limits.workplan_parallel;

// A refused change: code mimics HTTP (400, 409, 422); also used by edit.js.
export const refusal = (code, message) => Object.assign(new Error(message), { refusal: code });

// "limit" from the caller → a number 1..cap, or 0 = back to the configured default.
export function parseLimit(value) {
  if (value === 'default' || value === 0 || value === '0') return 0;
  const n = Number(value);
  if (value == null || value === '' || !Number.isInteger(n) || n < 1 || n > parallelCap()) throw refusal(400, `"limit" must be a whole number from 1 to ${parallelCap()}, or "default".`);
  return n;
}

// The last result of an item in this run (an earlier, re-run attempt does not count).
export const lastResult = (run, n) => [...run.results].reverse().find((r) => r.number === n && !r.rerun) || null;

// The items whose last result in this run is a ✗ or ■ that was not run again (nor dropped, nor being retried).
export const unresolved = (run) => run.open.filter((p) => !p.dropped).map((p) => lastResult(run, p.number)).filter((r) => r && r.outcome !== 'done' && !r.again);

// True when the chain only ends because of this item (its ✗ or ■ set run.end) and nobody pressed stop: a re-run of
// that item lets the chain go on.
export function endedBy(run, n) {
  if (!run.end || run.stopped) return false;
  const last = lastResult(run, n);
  return !!last && run.end.reason === `item ${n} ${last.outcome}`;
}

// The item may run again: part of this run, not dropped, not running, and it ran to an end in this run.
export function rerunnable(run, n) {
  const p = run.open.find((q) => q.number === n);
  if (!p) throw refusal(409, `Item ${n} is not an open item of this run (ticked off before it started, or it does not exist); only an item of this run can run again.`);
  if (p.dropped) throw refusal(409, `Item ${n} was dropped.`);
  if (run.slots.some((s) => s.current === n)) throw refusal(409, `Item ${n} is running; stop it first (workplan_control stop), then run it again.`);
  const last = lastResult(run, n);
  if (!run.startedPoints.includes(n) || !last) throw refusal(409, `Item ${n} has not run in this run yet (${run.startedPoints.includes(n) ? 'it is starting' : 'it waits for its turn'}); nothing to run again.`);
  if (last.again) throw refusal(409, `Item ${n} is being retried one step higher already.`);
  return { p, last };
}

// The run follows a re-run: earlier results are kept but flagged, the item is not started any more, its retry state
// is cleared (a fresh sub-chat, the first step again), and a chain that only ended because of this item goes on.
export function reopenRun(run, n) {
  const reopened = endedBy(run, n);
  for (const r of run.results) if (r.number === n) r.rerun = true;
  run.startedPoints = run.startedPoints.filter((x) => x !== n);
  if (run.retry) delete run.retry[n];
  if (reopened) run.end = null;
  return reopened;
}

// The report of the earlier attempt stays: <n>.md → <n>.before-rerun-<k>.md (k = 1, 2, ...). → the new name or null.
export function keepOldReport(name, n) {
  const from = reportPath(name, n);
  if (!fs.existsSync(from)) return null;
  for (let k = 1; k < 1000; k++) {
    const to = path.join(path.dirname(from), `${n}.before-rerun-${k}.md`);
    if (fs.existsSync(to)) continue;
    fs.renameSync(from, to);
    return to;
  }
  return null;
}
