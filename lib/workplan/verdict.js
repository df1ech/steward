// Which answer of a sub-chat counts for its item, and the announced restart ("WAIT: restart").
import { db } from '../db.js';
import { config } from '../config.js';
import { MINUTE } from '../time.js';
import { tk as tt } from '../text.js';
import { resultLine } from './texts.js';

export const RESTART_WAIT_MS = (config.limits.restart_wait_minutes + 5) * MINUTE; // a calm restart gives up a little sooner (lib/restart.js)
const RESTART_WAITS_MAX = 3; // announcements of one item without a restart
export const RESTART_MISSED_TEXT = 'You ended the previous turn with "WAIT: restart", but Steward was not restarted. Check why (the delivery helper, `steward restart --calm`), do not redo blindly what is already done, and finish the item: end with the RESULT line, or with "WAIT: restart" again once a new restart is planned.';

export const announcesRestart = (t) => /^[^\S\n\r\u2028\u2029]*[*_`]*WAIT:[*_`]*[^\S\n\r\u2028\u2029]*restart[*_`.]*[^\S\n\r\u2028\u2029]*$/im.test(String(t || ''));

// The newest answer of this item that has a RESULT line, and whether the sub-chat did something after it. → null without one.
export function earlierResult(slot) {
  let acted = false;
  for (const m of db.prepare("SELECT role, text FROM messages WHERE conversation = ? AND role IN ('assistant', 'action') AND time > ? ORDER BY id DESC").iterate(slot.sub, Number(slot.pointStart) || 0)) {
    if (m.role === 'action') acted = true;
    else if (resultLine(m.text)) return { text: m.text, acted };
  }
  return null;
}
// The answer the item is judged by: the last one, or (a question was answered after the RESULT line) the last one with a
// RESULT line when nothing was done since.
export function finalAnswer(agent, slot) {
  const last = agent.lastAnswerSince(slot.sub, slot.pointStart);
  if (!last || resultLine(last) || announcesRestart(last)) return last;
  const earlier = earlierResult(slot);
  return earlier && !earlier.acted ? earlier.text : last;
}

// An item that delivers Steward itself ends its turn with "WAIT: restart": it is not judged, the restart resumes it
// (lib/workplan/recover.js) and does not wait for it (lib/restart.js). slot.restartSince = the moment of the announcement.
export function createRestartWait({ agent, report, keepRun, sendState }, sendLater) {
  const clear = (slot) => { slot.restartSince = null; if (slot.wait === 'restart') slot.wait = null; };

  // At the end of a turn. → true: the item waits.
  function hold(run, slot, info, answer = '', now = Date.now()) {
    if (info.stopped || run.stopped || info.status === 'error' || resultLine(answer)) { clear(slot); return false; }
    if (!slot.restartSince) { // otherwise a question was answered during the wait: it goes on
      if (!announcesRestart(answer) || (slot.restartWaits || 0) >= RESTART_WAITS_MAX) return false;
      slot.restartSince = now; slot.restartWaits = (slot.restartWaits || 0) + 1;
      report(run.parent, tt('⏳ item {n} waits for the restart of Steward that it planned; the restart resumes it.', { n: slot.current }), { sub: slot.sub, workplanPoint: slot.current });
    }
    slot.wait = 'restart';
    keepRun(run); sendState(run.parent);
    return true;
  }
  // Watchdog. → true: keep waiting. No restart came: one more turn.
  function watch(run, slot, now = Date.now()) {
    if (!slot.restartSince || agent.isBusy(slot.sub)) return false;
    if (now - slot.restartSince < RESTART_WAIT_MS) return true;
    clear(slot); keepRun(run); sendState(run.parent);
    report(run.parent, tt('↻ item {n}: the planned restart did not come within {m} minutes; the sub-chat gets one more turn.', { n: slot.current, m: RESTART_WAIT_MS / MINUTE }), { sub: slot.sub, workplanPoint: slot.current });
    sendLater(run, slot, RESTART_MISSED_TEXT);
    return true;
  }
  return { hold, watch };
}
