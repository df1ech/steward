// The stored state of a running work plan: workplan_runs, one row per main chat. lib/workplan.js holds the same in memory.
import { db, migrateStoredNames } from '../db.js';
import { RUNNING, waitsForReset } from '../workplan-status.js';

// Slot fields stored in workplan_runs.extra.
const SLOT_FIELDS = ['current', 'sub', 'wait', 'waitAnswer', 'quietReported', 'bundleOpen', 'pointStart', 'tokensStart', 'bundled', 'resume', 'remStopped', 'limitUntil', 'limitCount', 'resumedAt', 'followUp', 'quietStops', 'quietStopping', 'compactsStart', 'paused', 'pendingText', 'resumedAfterRestart', 'restartSince', 'restartWaits', 'quietFail'];
const slotState = (s) => Object.fromEntries(SLOT_FIELDS.map((k) => [k, s[k] ?? null]));
function runStatus(run) {
  if (!RUNNING.includes(run.status)) return run.status;
  if (run.slots.some((s) => s.wait || s.limitUntil || s.paused === 'paused') || waitsForReset(run)) return 'waiting';
  return run.slots.some((s) => s.quietReported) ? 'quiet' : 'running';
}
export function keepRun(run) {
  run.status = runStatus(run);
  run.keptAt = Date.now(); // progress marker for the stall signal (lib/workplan/stall.js)
  const extra = { context: run.context, total: run.total, stopped: run.stopped, end: run.end, reported: run.reported, startedPoints: run.startedPoints, slots: run.slots.map(slotState), rem: !!run.rem, itemAccess: run.itemAccess || null,
    retryFailedAtEnd: !!run.retryFailedAtEnd, retriedAtEnd: !!run.retriedAtEnd, retry: run.retry, parallel: run.parallel || 0, sessionWait: run.sessionWait || null };
  const first = run.slots[0] || {};
  db.prepare(`INSERT INTO workplan_runs (parent, name, file, status, current, sub, open, results, extra, started, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(parent) DO UPDATE SET name = excluded.name, file = excluded.file, status = excluded.status, current = excluded.current, sub = excluded.sub,
    open = excluded.open, results = excluded.results, extra = excluded.extra, started = excluded.started, updated = excluded.updated`)
    .run(run.parent, run.name, run.file, run.status, first.current ?? null, first.sub ?? null, JSON.stringify(run.open), JSON.stringify(run.results), JSON.stringify(extra), run.started, Date.now());
}
// A run from its row; the counterpart of keepRun().
export function loadRun(r) {
  const x = JSON.parse(r.extra || '{}');
  return { parent: r.parent, name: r.name, file: r.file, status: r.status, open: JSON.parse(r.open), results: JSON.parse(r.results), started: r.started,
    context: x.context || '', total: x.total || 0, stopped: !!x.stopped, end: x.end || null, reported: x.reported || {},
    startedPoints: x.startedPoints || [], slots: x.slots || [], rem: !!x.rem, itemAccess: x.itemAccess || null,
    retryFailedAtEnd: !!x.retryFailedAtEnd, retriedAtEnd: !!x.retriedAtEnd, retry: x.retry || {}, parallel: x.parallel || 0, sessionWait: x.sessionWait || null };
}

export function createRunTable() {
  db.exec(`CREATE TABLE IF NOT EXISTS workplan_runs (
  parent TEXT PRIMARY KEY, name TEXT NOT NULL, file TEXT NOT NULL, status TEXT NOT NULL, current INTEGER, sub TEXT,
  open TEXT NOT NULL, results TEXT NOT NULL DEFAULT '[]', extra TEXT NOT NULL DEFAULT '{}', started INTEGER NOT NULL, updated INTEGER NOT NULL)`);
  migrateStoredNames(['workplan_runs']);
}

// Tokens a subchat has used so far.
export const tokensOf = (id) => db.prepare('SELECT tokens FROM conversations WHERE id = ?').get(id)?.tokens || 0;
