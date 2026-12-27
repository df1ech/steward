// Status values of a work plan run that is still running (stored in workplan_runs.status).
export const RUNNING = ['running', 'waiting', 'quiet'];

// Why a running item does nothing by itself right now, or null. All of these survive a restart of Steward.
export function holdOf(slot) {
  if (slot?.paused === 'paused') return 'paused';
  if (slot?.limitUntil) return 'waiting_limit';
  return slot?.wait === 'restart' ? 'waiting_restart' : null;
}
// Nothing runs and the next item waits for the reset of the session or the week.
export const waitsForReset = (r) => !r.slots.length && !!r.sessionWait;

// State of a running chain for the fixed line in the main conversation.
export function statusCode(r) {
  if (r.stopped) return 'stopping';
  if (r.slots.some((s) => s.wait === 'full')) return 'waiting_full';
  if (r.slots.some((s) => s.wait === 'permission')) return 'waiting_permission';
  if (waitsForReset(r)) return r.sessionWait.held === 'restart' ? 'waiting_restart' : 'waiting_limit';
  const holds = r.slots.map(holdOf);
  if (holds.length && holds.every(Boolean)) return holds[0];
  return r.slots.some((s) => s.quietReported) ? 'quiet' : 'running';
}
