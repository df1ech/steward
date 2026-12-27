// Recovery of running work plans after a restart of Steward: resume the items that were running, or end the run neatly.
// Built with the runner's own pieces (h), so the state of the runs stays in lib/workplan.js.
import { db, event } from '../db.js';
import { RUNNING } from '../workplan-status.js';
import { MINUTE } from '../time.js';
import { tk as tt } from '../text.js';
import { fixedHead, resultLine } from './texts.js';
import { announcesRestart, finalAnswer } from './verdict.js';

// Against a restart loop: this many resumes of one item in a row, each within the window after the one before. An item that
// worked longer than that starts counting again.
const RESUME_MAX = 5;
const RESUME_WINDOW_MS = 10 * MINUTE;
const conversationExists = (id) => !!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id);

export function createRecovery(h) {
  const { runs, report, keepRun, sendState, closePoint, assess, distribute, end, loadRun, resumeLimited } = h;
  let recovered = false;
  // After a restart of Steward: fetch running chains from the database and resume them, or abort them neatly with a
  // final line. An item that was running is resumed in its own subchat (--resume via the session), at most RESUME_MAX
  // times in quick succession; ordinary chats that were busy get a system line with "Ga verder". `send` can be injected for tests.
  const RESUME_TEXT = 'Steward was restarted during this item. Check what has already been done (do not redo it blindly) and continue.';
  function recover({ send = h.agent.send } = {}) {
    if (recovered) return;
    recovered = true;
    const arranged = new Set();
    try { recoverRuns(send, arranged); } finally { reportInterruptedChats(arranged); }
  }
  // What the sub-chat gets: the assignment that was never sent (bundled just before the restart), the resume text, or, when
  // the restart came before the session existed (nothing was done yet), the assignment again.
  function resumeText(slot) {
    if (slot.pendingText) return slot.pendingText;
    if (db.prepare('SELECT sdk_session FROM conversations WHERE id = ?').get(slot.sub)?.sdk_session) return RESUME_TEXT;
    return db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'user' AND time >= ? ORDER BY id LIMIT 1").get(slot.sub, slot.pointStart || 0)?.text || '';
  }
  function resume(run, slot, send) {
    const now = Date.now(), count = now - (slot.resumedAfterRestart || 0) > RESUME_WINDOW_MS ? 0 : slot.resume || 0;
    if (!slot.sub || count >= RESUME_MAX) return false;
    const text = resumeText(slot);
    if (!text) return false;
    Object.assign(slot, { wait: null, waitAnswer: '', quietReported: false, quietStopping: false, quietFail: null, restartSince: null, restartWaits: 0, resume: count + 1, resumedAfterRestart: now });
    keepRun(run);
    report(run.parent, `Steward has restarted; item ${slot.current} is resumed in its sub-chat.`,
      { sub: slot.sub, translate: { s: 'Steward was restarted; item {n} is resumed in its subchat.', w: { n: slot.current } } });
    sendState(run.parent);
    try { send(slot.sub, text, [], { head: fixedHead(run) }); slot.pendingText = null; keepRun(run); } catch (e) { closePoint(run, slot, 'aborted', h.agent.lastAnswerSince(slot.sub, slot.pointStart), tt('resuming after the restart failed: {e}', { e: e.message })); }
    return true;
  }
  function reportInterruptedChats(arranged) {
    for (const { id } of h.agent.interrupted()) {
      if (arranged.has(id) || !conversationExists(id)) continue;
      try { h.reportInterrupted(id); } catch (e) { event('error', `Restart notice in ${id} failed: ${e.message}`); }
    }
  }
  function recoverRuns(send, arranged) {
    for (const r of db.prepare(`SELECT * FROM workplan_runs WHERE status IN (${RUNNING.map(() => '?').join(', ')})`).all(...RUNNING)) {
      if (runs.has(r.parent)) continue;
      try {
        const run = loadRun(r);
        runs.set(run.parent, run);
        for (const s of run.slots) if (s.sub) arranged.add(s.sub);
        recoverRun(run, send);
      } catch (e) { recoveryFailed(r, e); }
    }
  }
  // One broken row must not stop the other plans.
  function recoveryFailed(r, e) {
    clearTimeout(runs.get(r.parent)?.sessionTimer);
    runs.delete(r.parent);
    event('error', `Work plan ${r.name}: recovery failed: ${e.message}`);
    db.prepare("UPDATE workplan_runs SET status = 'error', updated = ? WHERE parent = ?").run(Date.now(), r.parent);
    if (conversationExists(r.parent)) report(r.parent, tt('⚠ Work plan "{w}" could not be recovered after the restart ({e}). Check what its sub-chats did and start it again; the items that were not finished are still open.', { w: r.name, e: e.message }));
    sendState(r.parent);
  }
  // Until recover() has run: the stored run that start() would collide with (the same plan, or another plan in this chat).
  function pendingRun(parent, name) {
    if (recovered) return null;
    return db.prepare(`SELECT parent, name FROM workplan_runs WHERE status IN (${RUNNING.map(() => '?').join(', ')}) AND (name = ? OR parent = ?)`).all(...RUNNING, name, parent).find((r) => !runs.has(r.parent)) || null;
  }
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function recoverRun(run, send) {
    if (!conversationExists(run.parent)) { end(run.parent, 'aborted', 'the main chat no longer exists'); return; }
    if (run.stopped) {
      for (const s of [...run.slots]) closePoint(run, s, 'stopped', '', 'stopped by the user');
      if (runs.get(run.parent) === run) end(run.parent, 'stopped');
      return;
    }
    if (!run.slots.length) {
      report(run.parent, tt(run.sessionWait?.reset > Date.now() ? 'Steward has restarted; work plan "{w}" is still waiting for the usage limit to reset.' : 'Steward has restarted; work plan "{w}" continues.', { w: run.name }));
      distribute(run.parent);
      return;
    }
    let limited = false;
    for (const slot of [...run.slots]) {
      if (runs.get(run.parent) !== run || !run.slots.includes(slot)) continue;
      if (recoverSlot(run, slot, send) === 'limit') limited = true;
    }
    if (limited && runs.get(run.parent) === run) resumeLimited(run, send); // once per run: it handles all waiting slots
    if (runs.get(run.parent) === run) distribute(run.parent);
  }
  function recoverSlot(run, slot, send) {
    if (slot.paused) { // paused from the main chat (#267): the pause survives the restart; resume is manual
      slot.paused = 'paused'; keepRun(run); sendState(run.parent);
      report(run.parent, tt('Steward has restarted; item {n} is still paused.', { n: slot.current }), { sub: slot.sub });
      return;
    }
    if (slot.limitUntil) { // still waiting for the usage limit: the timer is gone with the restart
      report(run.parent, tt('Steward has restarted; item {n} is still waiting for the usage limit to reset.', { n: slot.current }), { sub: slot.sub });
      return 'limit';
    }
    if (slot.wait === 'full' && !announcesRestart(slot.waitAnswer)) { // stored by 1.95 or older: it waited for this restart (#662)
      report(run.parent, tt('Steward has restarted; item {n} is still waiting for your choice in the sub-chat.', { n: slot.current }), { sub: slot.sub, workplanFurther: true });
      sendState(run.parent);
      return;
    }
    if (slot.pendingText && resume(run, slot, send)) return;
    // If the last answer of the subchat was already the final answer (RESULT), the item counts; otherwise it was aborted.
    const last = db.prepare("SELECT role, text, time FROM messages WHERE conversation = ? AND role != 'system' ORDER BY id DESC LIMIT 1").get(slot.sub);
    const own = last?.role === 'assistant' ? finalAnswer(h.agent, slot) : '';
    if (resultLine(own)) {
      report(run.parent, tt('Steward has restarted; item {n} was already done and is being processed now.', { n: slot.current }));
      assess(run, slot, { status: 'done' }, own);
      return;
    }
    if (resume(run, slot, send)) return;
    if (!resumeText(slot)) { // nothing was sent yet: distribute() (recoverRun) starts the item in a fresh sub-chat
      run.slots = run.slots.filter((s) => s !== slot);
      run.startedPoints = run.startedPoints.filter((n) => n !== slot.current);
      keepRun(run);
      return;
    }
    closePoint(run, slot, 'aborted', h.agent.lastAnswerSince(slot.sub, slot.pointStart), 'Steward was restarted while this item was running');
  }

  return { recover, pendingRun };
}
