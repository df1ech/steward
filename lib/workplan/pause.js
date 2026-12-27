// Pause / resume one running item of a work plan from the main chat (#267), plugged into the supervisor layer with
// setMechanism() (lib/workplan/supervise-sub.js). slot.paused: null | 'pending' | 'paused'.
// - pause is a turn-boundary pause: a busy sub-chat finishes its turn first ('pending'); nothing is interrupted, so the
//   supervisor never sees a half-done item. At the boundary onTurn() swallows the turn: the item is NOT judged and no
//   new turn starts (the runner's sendLater / resumeLimited / watchdog skip a paused slot).
// - the item keeps its slot (and its place in MAX_PARALLEL), so the plan cannot end while an item is paused.
// - slot.paused is a SLOT_FIELDS entry: it survives a restart of Steward. lib/restart.js does not count a paused item as
//   busy (like an item that waits for a usage limit); recover.js keeps it paused.
// - resume: a final answer that already holds a RESULT line is judged now; otherwise the sub-chat gets one resume message.
//   An item whose usage limit has not passed yet goes back to waiting for it. A bundled item that was paused before its
//   assignment went out (slot.pendingText) gets the assignment, not the resume message.
import { tk as tt } from '../text.js';
import { goOnText } from './recover.js';
import { fixedHead, resultLine } from './texts.js';
import { finalAnswer } from './verdict.js';

export const RESUME_TEXT = 'This item was paused from the main chat and may continue now. Check what has already been done (do not redo it blindly) and continue; end with the RESULT line.';
const refuse = (status, message) => Object.assign(new Error(message), { status });

export function createPause(h, ofSub) { // h = the runner hooks (h.agent is a getter: stays the injected agent in tests)
  const { report, keepRun, sendState } = h;
  const note = (run, slot, key) => report(run.parent, tt(key, { n: slot.current }), { sub: slot.sub, workplanPoint: slot.current });
  const find = (sub) => { const { run, slot } = ofSub(sub); if (!run) throw refuse(404, 'This sub-chat is not a running item of a work plan.'); return { run, slot }; };

  function pause(sub) {
    const { run, slot } = find(sub);
    if (slot.paused) throw refuse(409, `Item ${slot.current} is already paused.`);
    if (run.stopped) throw refuse(409, 'The plan is being stopped.');
    // Its Check: command or ticket check runs: the item closes by itself when that ends (#739).
    if (slot.checking || slot.refsBusy) throw refuse(409, `Item ${slot.current} has finished and is being checked; it can no longer be paused.`);
    slot.paused = h.agent.isBusy(sub) || h.agent.taskRunning(sub) ? 'pending' : 'paused';
    keepRun(run); sendState(run.parent);
    note(run, slot, slot.paused === 'paused' ? '⏸ item {n} is paused (from the main chat).' : '⏸ item {n} will pause at the end of its current turn.');
  }
  function settle(run, slot) {
    slot.paused = 'paused';
    note(run, slot, '⏸ item {n} is paused (from the main chat).');
  }
  // A pause that waits for a background task which ends without a turn of the CLI. → true: the watchdog leaves the slot.
  function watch(run, slot, quiet) {
    if (slot.paused !== 'pending') return false;
    if (quiet && !h.agent.taskRunning(slot.sub)) { settle(run, slot); keepRun(run); sendState(run.parent); }
    return true;
  }
  // → true when the turn belongs to a pause: the runner must not judge the item.
  function onTurn(run, slot, info) {
    if (!slot.paused) return false;
    if (info.intern && slot.paused === 'paused') return true; // a pending pause takes effect at this boundary too (#908)
    if (run.stopped || (info.stopped && !slot.quietStopping)) { slot.paused = null; return false; } // a real stop wins
    slot.quietStopping = false; slot.quietReported = false;
    if (slot.paused === 'pending' && !h.agent.taskRunning(slot.sub)) settle(run, slot); // a running task brings another turn
    keepRun(run); sendState(run.parent);
    return true;
  }
  function resume(sub) {
    const { run, slot } = find(sub);
    if (!slot.paused) throw refuse(409, `Item ${slot.current} is not paused.`);
    const was = slot.paused;
    slot.paused = null; slot.quietReported = false; slot.restartSince = null;
    if (slot.wait === 'restart') slot.wait = null;
    keepRun(run); sendState(run.parent);
    if (slot.pendingText) { note(run, slot, '▸ item {n} continues (resumed from the main chat).'); h.sendAssignment(run, slot); return; }
    if (was === 'pending' && (h.agent.isBusy(sub) || h.agent.taskRunning(sub))) { note(run, slot, '▸ item {n}: the pause was cancelled before it took effect.'); return; }
    note(run, slot, '▸ item {n} continues (resumed from the main chat).');
    if (slot.limitUntil) { h.resumeLimited(run); return; } // still limited: waits for the reset, otherwise resumes with the limit text
    const answer = finalAnswer(h.agent, slot);
    if (resultLine(answer) && !h.agent.isBusy(sub)) { h.assess(run, slot, { status: 'done' }, answer); return; }
    slot.sendAt = Date.now(); // the watchdog leaves the slot alone until the message is out
    setTimeout(() => {
      slot.sendAt = null;
      if (h.runs.get(run.parent) !== run || !run.slots.includes(slot) || slot.paused) return;
      const text = goOnText(slot, RESUME_TEXT) || RESUME_TEXT;
      try { h.agent.send(sub, text, [], { head: fixedHead(run) }); } catch (e) { h.closePoint(run, slot, 'failed', '', tt('could not continue: {e}', { e: e.message })); }
    }, h.sendDelayMs).unref?.();
  }
  return { pause, resume, onTurn, watch };
}
