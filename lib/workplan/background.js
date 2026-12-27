// An item whose turn ends while a background task still runs is not judged yet: the CLI goes on by itself when the task
// is done (lib/agent/loose.js), and that turn ends the item. The watchdog takes over when no such turn comes.
import { MINUTE } from '../time.js';
import { tk as tt } from '../text.js';
import { resultLine } from './texts.js';

// Unattended: then the item is judged as it stands. With a user at the plan it keeps waiting (and says so once): judging a
// long build or backup would start a second attempt beside it (#683).
export const BACKGROUND_MAX_MS = 60 * MINUTE;
const SETTLE_MS = MINUTE; // after the task ended: time for the CLI's own turn to start

export function createBackgroundWait({ agent, report, keepRun, sendState }, unattended) {
  const running = (run, slot, now) => agent.taskRunning(slot.sub) && (!unattended(run) || now - slot.backgroundSince < BACKGROUND_MAX_MS);
  function sayLong(run, slot, now) {
    if (now - slot.backgroundSince < BACKGROUND_MAX_MS || slot.backgroundLong === slot.current) return;
    slot.backgroundLong = slot.current;
    report(run.parent, tt('⚠ item {n}: a background task has run for more than {m} min; the plan keeps waiting. Stop the plan, or the task in the sub-chat, if it hangs.', { n: slot.current, m: BACKGROUND_MAX_MS / MINUTE }), { sub: slot.sub, workplanPoint: slot.current });
  }

  // At the end of a turn. → true: the item waits.
  function hold(run, slot, info, answer = '', now = Date.now()) {
    const { status, stopped } = info || {};
    if (slot.backgroundPoint !== slot.current) { slot.backgroundPoint = slot.current; slot.backgroundSince = 0; }
    if (slot.wait === 'background') slot.wait = null;
    slot.backgroundOver = null;
    if (stopped || run.stopped || status === 'error' || resultLine(answer) || !agent.taskRunning(slot.sub)) return false;
    slot.backgroundSince ||= now;
    if (!running(run, slot, now)) return false;
    slot.wait = 'background';
    if (slot.backgroundReported !== slot.current) {
      slot.backgroundReported = slot.current;
      report(run.parent, tt('⏳ item {n}: a background task is still running; the item is judged when the sub-chat has finished.', { n: slot.current }), { sub: slot.sub, workplanPoint: slot.current });
    }
    keepRun(run); sendState(run.parent);
    return true;
  }

  // Watchdog, for a sub-chat that is quiet. → true: keep waiting.
  function watch(run, slot, status, now = Date.now()) {
    if (slot.wait !== 'background' || (status !== 'done' && status !== 'error')) return false;
    if (running(run, slot, now)) { slot.backgroundOver = null; sayLong(run, slot, now); return true; }
    slot.backgroundOver ||= now;
    if (now - slot.backgroundOver < SETTLE_MS) return true;
    slot.wait = null; keepRun(run); sendState(run.parent);
    return false;
  }

  return { hold, watch };
}
