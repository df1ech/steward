// The supervisor of an unattended work plan ("Unattended: yes"): decides where an attended run would wait for the user.
// Built with the runner's own pieces (h), so the state of the runs stays in lib/workplan.js.
import { config } from '../config.js';
import { currentResults } from '../workplan-outcomes.js';
import { db, event, setting } from '../db.js';
import { MINUTE, formatLocal, LOCALE } from '../time.js';
import { sessionLimit, limitReset } from '../limit.js';
import { tk as tt } from '../text.js';
import { read } from './plan.js';
import { resultLine } from './texts.js';
import { earlierResult } from './verdict.js';

const LIMIT_MARGIN_MS = 2 * MINUTE; // after the reset of a usage limit, before the subchat resumes
const LIMIT_FALLBACK_MS = 15 * MINUTE; // reset unknown: try again after this long
const LIMIT_MAX = config.limits.unattended_limit_resumes; // usage-limit waits of one item before it is a ✗ (against a loop)
const LIMIT_ANSWER_MAX = 400; // a successful answer longer than this is real work that may mention limits, not the CLI's limit notice
export const DENY_TEXT = 'Denied automatically: this work plan runs unattended and nobody is here to answer. Take another route that needs no permission, or end the item with "RESULT: FAILED <reason>".';
const FOLLOW_UP_TEXT = 'Nobody answers during this unattended run. Decide for yourself, finish the item and end with one line "RESULT: done <what>" or "RESULT: FAILED <reason>".';
const NO_LINE_TEXT = 'Your last answer has no RESULT line, and the item is judged by it. Finish the item if something is still open and end with one line "RESULT: done <what>" or "RESULT: FAILED <reason>".';
const LIMIT_RESUME_TEXT = 'The usage limit has been reset. Check what has already been done (do not redo it blindly) and continue this item; end with the RESULT line.';
const QUIET_RESUME_TEXT = 'The previous turn was stopped because it made no progress for a long time. Check what has already been done (do not redo it blindly), take a different approach to the step that hung, and continue this item; end with the RESULT line.';
// Also the limit of one model ("You've reached your Fable limit for this week"). Not "out of usage credits": that does
// not pass by itself, so waiting for a reset is useless (#685).
const MODEL = String.raw`(?:claude )?(?:opus|sonnet|haiku|fable)(?: \d+(?:\.\d+)?)?`;
export const LIMIT_TEXT = new RegExp(String.raw`\b(hit|reached) (your|the) (usage |session |weekly |5-hour |${MODEL} (weekly )?)?limit\b|\busage limit (reached|hit)\b|\blimit reached\b|\bout of (extra )?usage\b(?! credits)`, 'i');
// The limit of one model is a weekly one, also when the text does not say so.
export const WEEKLY_TEXT = new RegExp(String.raw`\bweek|\b${MODEL} limit\b`, 'i');
// Does this plan run without anybody to answer? Only when its header says so and an admin allows it (Settings → Security);
// otherwise it runs as a normal plan, which waits for the user.
export const runsAlone = (plan) => plan.unattended === true && setting('unattended_plans') === true;

export const FAILED = new Set(['failed', 'aborted']);

export function createSupervisor(h) {
  const { runs, report, keepRun, sendState, closePoint, armTimer } = h;
  // The plan header is read again on every use, so a change (or a restart in the middle of the run) applies at once; an
  // unreadable file keeps the last known value.
  function unattended(run) {
    try { run.unattended = runsAlone(read(run.name)); } catch { /* plan file unreadable: last known value */ }
    return !!run.unattended;
  }
  // "Decide myself when full" on the main chat: a full subchat then never asks the user.
  function supervise(run) {
    if (!unattended(run)) return;
    try { if (!h.agent.switchesOf(run.parent).fullSelf) h.agent.setSwitches(run.parent, { fullSelf: true }); } catch (e) { event('error', `Work plan ${run.name}: unattended switch not set: ${e.message}`); }
  }
  // Information only (phone + Telegram); never waits for an answer and never breaks the chain.
  function tell(run, text) {
    if (!unattended(run)) return;
    try { h.notifyHA(`Work plan ${run.name}`, text); } catch (e) { event('error', `Work plan ${run.name}: notification failed: ${e.message}`); }
  }
  // Items whose last result is a final ✗, and the open items that (transitively) wait for one of them.
  function failedNumbers(run) {
    const last = new Map();
    for (const r of currentResults(run.results)) last.set(r.number, r);
    return [...last.values()].filter((r) => FAILED.has(r.outcome) && !r.again).map((r) => r.number).sort((a, b) => a - b);
  }
  function skippedNumbers(run) {
    const bad = new Set(failedNumbers(run)), out = new Set();
    for (let grew = true; grew;) {
      grew = false;
      for (const p of run.open) if (!bad.has(p.number) && !out.has(p.number) && p.deps.some((d) => bad.has(d) || out.has(d))) { out.add(p.number); grew = true; }
    }
    return [...out].filter((n) => !run.startedPoints.includes(n)).sort((a, b) => a - b);
  }

  // A message to the same subchat after the previous turn has completely finished. slot.sendAt = a message is on its way:
  // until then the sub-chat still looks done and quiet, and the watchdog must not judge it (watchSlot in lib/workplan.js).
  function sendLater(run, slot, text) {
    slot.sendAt = Date.now();
    setTimeout(() => {
      slot.sendAt = null;
      if (runs.get(run.parent) !== run || !run.slots.includes(slot) || slot.limitUntil || slot.paused) return;
      try { h.agent.send(slot.sub, text); } catch (e) { closePoint(run, slot, 'failed', '', tt('could not continue: {e}', { e: e.message })); }
    }, h.sendDelayMs);
  }
  function followUp(run, slot) {
    const alone = unattended(run);
    slot.followUp = true; keepRun(run);
    report(run.parent, alone ? tt('↻ item {n} ended without a RESULT line (a question?). Nobody answers in an unattended run: one follow-up turn so that it decides itself.', { n: slot.current })
      : tt('↻ item {n} went on after its RESULT line and ended without one: one follow-up turn for the final line.', { n: slot.current }), { sub: slot.sub, workplanPoint: slot.current });
    sendLater(run, slot, alone ? FOLLOW_UP_TEXT : NO_LINE_TEXT);
  }
  // Did the turn end on the real usage limit? From the error messages first; from the answer only when the turn failed or
  // the answer is as short as the CLI's limit notice (a long answer that discusses limits is work, not a limit), or (after
  // an error) from the measured limit. Errors count from the last resume after a limit on: the old limit error must not
  // turn a later, other error into another limit pause.
  function limitHit(slot, answer, failed) {
    const since = Math.max(slot.pointStart || 0, slot.resumedAt || 0);
    const errors = db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'error' AND time >= ? ORDER BY id DESC LIMIT 3").all(slot.sub, since).map((r) => r.text).join('\n');
    if (LIMIT_TEXT.test(errors)) return { weekly: WEEKLY_TEXT.test(errors) };
    const said = String(answer || '');
    if ((failed || said.trim().length <= LIMIT_ANSWER_MAX) && LIMIT_TEXT.test(said)) return { weekly: WEEKLY_TEXT.test(said) };
    const sg = failed ? sessionLimit() : null;
    return sg?.kind === 'stop' ? { weekly: sg.window === 'seven_day' } : null;
  }
  // The limit outcome: no ✗, no escalation, not a retry; the same subchat resumes after the reset plus a margin.
  function waitForLimit(run, slot, { weekly }, answer) {
    slot.limitCount = (slot.limitCount || 0) + 1;
    if (slot.limitCount > LIMIT_MAX) return closePoint(run, slot, 'failed', answer, 'the usage limit was hit too often');
    const reset = limitReset({ weekly }) ?? Date.now() + LIMIT_FALLBACK_MS;
    slot.limitUntil = reset + LIMIT_MARGIN_MS; slot.quietReported = false;
    keepRun(run); sendState(run.parent);
    const time = formatLocal(slot.limitUntil, LOCALE, { hour: '2-digit', minute: '2-digit' });
    report(run.parent, tt('⏸ item {n} hit the usage limit; the same sub-chat resumes by itself at {t} (after the reset).', { n: slot.current, t: time }), { sub: slot.sub, workplanPoint: slot.current, outcome: 'limit' });
    armTimer(run, slot.limitUntil);
  }
  // Timer or restart: resume the subchats whose limit has passed; arm the timer again for the ones that still wait.
  function resumeLimited(run, send = null) {
    const now = Date.now();
    for (const slot of [...run.slots].filter((x) => x.limitUntil && !x.paused)) { // a paused item resumes through pause.js
      if (slot.limitUntil > now + h.retryMs) { armTimer(run, slot.limitUntil); continue; }
      slot.limitUntil = null; slot.resumedAt = now; keepRun(run); sendState(run.parent);
      report(run.parent, tt('▸ item {n}: the usage limit has been reset; the sub-chat continues.', { n: slot.current }), { sub: slot.sub, workplanPoint: slot.current });
      if (send) { try { send(slot.sub, LIMIT_RESUME_TEXT); } catch (e) { closePoint(run, slot, 'failed', '', tt('could not continue: {e}', { e: e.message })); } } else sendLater(run, slot, LIMIT_RESUME_TEXT);
    }
  }
  function quietResume(run, slot) {
    slot.quietStopping = false; slot.quietReported = false; keepRun(run); sendState(run.parent);
    report(run.parent, tt('▸ item {n}: the stalled turn was stopped; the sub-chat continues once.', { n: slot.current }), { sub: slot.sub, workplanPoint: slot.current });
    sendLater(run, slot, QUIET_RESUME_TEXT);
  }

  // Unattended: a subchat that is silent and has no tool running is stopped and resumed once; the second time it is a ✗.
  function quietStop(run, slot, since) {
    const sub = slot.sub, minutes = Math.round(since / MINUTE);
    if (slot.quietFail) { closePoint(run, slot, 'failed', h.agent.lastAnswerSince(sub, slot.pointStart), tt('{r}; the sub-chat did not confirm that it has stopped', { r: slot.quietFail })); return; }
    if ((slot.quietStops || 0) >= 1) {
      // The item ends when the stopped turn has ended (assess): a new attempt must not run beside the old one.
      slot.quietFail = tt('no activity for {m} minutes, again after a resume', { m: minutes }); keepRun(run);
      report(run.parent, tt('⚠ item {n}: no activity again for {m} minutes after a resume; the item fails.', { n: slot.current, m: minutes }), { sub, workplanPoint: slot.current });
      Promise.resolve(h.agent.isBusy(sub) && h.agent.stop(sub)).catch(() => false).then((stopped) => {
        if (!stopped && run.slots.includes(slot) && slot.quietFail) closePoint(run, slot, 'failed', h.agent.lastAnswerSince(sub, slot.pointStart), slot.quietFail);
      });
      return;
    }
    slot.quietStops = 1; slot.quietStopping = true; keepRun(run); sendState(run.parent);
    report(run.parent, tt('⚠ item {n}: no activity and no running tool for {m} minutes; the turn is being stopped and resumed once.', { n: slot.current, m: minutes }), { sub, workplanPoint: slot.current });
    Promise.resolve(h.agent.isBusy(sub) && h.agent.stop(sub)).then((stopped) => {
      if (!stopped && run.slots.includes(slot) && slot.quietStopping) quietResume(run, slot);
    }).catch((e) => event('error', `Work plan ${run.name}: stopping a quiet turn failed: ${e.message}`));
  }

  // The turn of an item has ended: resume a quiet turn, wait out a usage limit (attended too: a stronger model would hit
  // the same limit), or ask once for a RESULT line (attended: only when it went on after its RESULT line).
  // → true when the supervisor dealt with the turn.
  function handleTurn(run, slot, { status, stopped, subtype }, answer) {
    if (slot.quietStopping && !run.stopped) {
      if (stopped) { quietResume(run, slot); return true; }
      slot.quietStopping = false; // the turn ended by itself before the stop took effect
    }
    if (stopped || run.stopped) return false;
    const failed = status === 'error' || (subtype && subtype !== 'success'), noLine = !resultLine(answer);
    if (!failed && !noLine) return false;
    const hit = limitHit(slot, answer, failed);
    if (hit) { waitForLimit(run, slot, hit, answer); return true; }
    if (failed || slot.followUp || !(unattended(run) || earlierResult(slot))) return false;
    followUp(run, slot);
    return true;
  }

  return { unattended, supervise, tell, failedNumbers, skippedNumbers, handleTurn, resumeLimited, quietStop, sendLater };
}
