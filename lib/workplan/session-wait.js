// An item that no longer fits under the 5-hour session or the week: the run waits for the reset. run.sessionWait is stored
// with the run, so a calm restart does not wait for it (lib/restart.js) and the status names it (lib/workplan-status.js).
import { limitText } from './notices.js';

export function createSessionWait({ report, retryMs, wake }) {
  // One timer per run, for the earliest moment something can continue: an item waiting for the session reset, or a
  // subchat waiting for its usage limit to reset.
  function armTimer(run, at) {
    const delay = Math.max(retryMs, at - Date.now() + retryMs), due = Date.now() + delay;
    if (run.sessionTimer && run.timerDue <= due) return;
    clearTimeout(run.sessionTimer);
    run.timerDue = due;
    run.sessionTimer = setTimeout(() => { run.sessionTimer = null; run.timerDue = 0; run.sessionWait = null; wake(run); }, delay);
    run.sessionTimer.unref?.();
  }
  // Until the reset: one message, one timer per run.
  function sessionWait(run, p, sw) {
    if (run.sessionWait?.number !== p.number) report(run.parent, limitText(p.number, sw), { workplanPoint: p.number });
    run.sessionWait = { number: p.number, reset: sw.reset };
    armTimer(run, sw.reset);
  }
  return { sessionWait, armTimer };
}
