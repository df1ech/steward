// What the subchats of a running work plan do: a turn that ended, a question, and the watchdog for silence and overuse.
// Built with the runner's own pieces (h), so the state of the runs stays in lib/workplan.js.
import { db, event } from '../db.js';
import { config } from '../config.js';
import { tk as tt } from '../text.js';
import { MINUTE } from '../time.js';
import { REM_FACTOR } from './finish.js';
import { hangText, quietText, remText } from './notices.js';
import { tokensOf } from './run-store.js';
import { resultLine } from './texts.js';
import { DENY_TEXT } from './unattended.js';
import { finalAnswer } from './verdict.js';

const QUIET_MS = 30 * MINUTE; // watchdog: this long without activity in a running subchat gives a ⚠ line
const DONE_GRACE_MS = MINUTE; // a subchat that is done but was never reported is processed after this long

// p = the pieces of the other modules: supervisor (unattended.js), pause.js, verdict.js, background.js and child-go.js.
export function createTurns(h, { unattended, quietStop, pauser, restartWait, bg, childGo }) {
  const { runs, ofSub, report, keepRun, sendState, assess } = h;

  // When-full question in a subchat: the item waits (⏸) until the user chooses; after that the stored final answer counts.
  // id = the subchat, or the main conversation (then the first item that waits for that choice).
  function further(id) {
    let { run, slot } = ofSub(id);
    if (!run) { run = runs.get(id); slot = run?.slots.find((s) => s.wait === 'full'); }
    if (!run || slot?.wait !== 'full' || slot.paused) return false; // a paused item is judged when it is resumed
    assess(run, slot, { status: 'done' }, slot.waitAnswer);
    return true;
  }
  function waitForUser(run, slot, kind, text, keySuffix = '') {
    slot.wait = kind;
    const key = `${slot.current}:${kind}${keySuffix}`;
    if (!run.reported[key]) {
      run.reported[key] = true;
      report(run.parent, tt('⏸ item {n} is waiting for you: {t}', { n: slot.current, t: typeof text === 'string' ? tt(text) : text }), { sub: slot.sub, workplanPoint: slot.current, ...(kind === 'full' ? { workplanFurther: true } : {}) });
    }
    keepRun(run); sendState(run.parent);
  }
  const resumesByItself = (un, info, answer) => un || info.status === 'error' || !resultLine(answer);
  const asksUser = (un, run, info) => !un && info.full === 'question' && !info.stopped && !run.stopped && info.status !== 'error';
  function turnWhileFull(run, slot, info, answer) {
    if (!info.intern && resultLine(answer)) slot.waitAnswer = answer;
    if (info.full === 'question' && !info.intern) { keepRun(run); return; } // still full: keeps waiting
    assess(run, slot, { ...info, stopped: info.stopped }, slot.waitAnswer);
  }
  // The planned restart and a running background task go before the When-full question (#662): the item goes on by itself,
  // judging it now would fail a good delivery. The restart first: it must not wait for a task.
  function goesOn(run, slot, info, answer) {
    const answered = slot.wait === 'full' && resultLine(slot.waitAnswer); // already has its final answer, only the choice is open
    return !info.intern && !answered && (restartWait.hold(run, slot, info, answer) || bg.hold(run, slot, info, answer));
  }
  // A turn in a subchat has ended: tick it off and move on to the next items, or stop the chain. An internal turn
  // (compact) or a second turn also counts as the end if the item was waiting for the When-full choice.
  function onTurnReady(id, info) {
    const { run, slot } = ofSub(id);
    if (!run || h.agent.isBusy(id)) return;
    const un = unattended(run);
    const answer = finalAnswer(h.agent, slot);
    // Waiting for the reset: the subchat resumes by itself, unless the user went on there and the item is done.
    if (slot.limitUntil && resumesByItself(un, info, answer)) return;
    slot.limitUntil = null;
    if (pauser.onTurn(run, slot, info)) return; // paused from the main chat (#267): not judged
    if (un && slot.wait === 'full') slot.wait = null; // nobody can choose: the item is judged as it stands
    if (goesOn(run, slot, info, answer)) return;
    if (slot.wait === 'full') { turnWhileFull(run, slot, info, answer); return; }
    if (info.intern) return;
    if (asksUser(un, run, info)) {
      slot.waitAnswer = answer;
      waitForUser(run, slot, 'full', 'the context of the sub-chat is full; choose handoff, compact or continue there (or click continue here).', `:${id}`);
      return;
    }
    assess(run, slot, info, answer);
  }
  function onFullChoice(id) {
    const { run, slot } = ofSub(id);
    if (slot?.wait === 'full') { if (!slot.paused) assess(run, slot, { status: 'done' }, slot.waitAnswer); return; }
    // "Choose myself when full" turned on in the main conversation: items already waiting for that choice continue right away.
    const r = runs.get(id);
    if (r && h.agent.switchesOf(id).fullSelf) for (const s of r.slots.filter((x) => x.wait === 'full' && !x.paused)) assess(r, s, { status: 'done' }, s.waitAnswer);
  }
  function onStatus(id, status) {
    const { run, slot } = ofSub(id);
    if (!run) return;
    if (status === 'waiting' && unattended(run)) {
      if (h.agent.denyPending(slot.sub, DENY_TEXT) && !run.reported[`${slot.current}:denied`]) {
        run.reported[`${slot.current}:denied`] = true;
        report(run.parent, tt('ℹ item {n}: a permission question was denied automatically (nobody to answer in an unattended run); the item looks for another route or ends with FAILED.', { n: slot.current }), { sub: slot.sub, workplanPoint: slot.current });
      }
    } else if (status === 'waiting') waitForUser(run, slot, 'permission', ...childGo.waitLine(run, slot));
    else if (status === 'busy' && (slot.wait === 'permission' || slot.quietReported)) { slot.wait = null; slot.quietReported = false; keepRun(run); sendState(run.parent); }
  }
  // Watchdog: a subchat that is already done but was never reported is processed after all; a subchat that does
  // nothing for QUIET_MS gives one ⚠ line (the chain keeps waiting; stopping is possible with the stop button).
  function lastActive(sub) {
    const b = db.prepare('SELECT updated FROM conversations WHERE id = ?').get(sub)?.updated || 0;
    return Math.max(b, h.agent.lastActivity(sub));
  }
  // Stop per plan (🔐 popup, off by default): an item that uses more than REM_FACTOR× its Last estimate is stopped and
  // ends as ■ gestopt (the chain then starts nothing new).
  function remStop(run, slot) {
    const estimate = run.open.find((p) => p.number === slot.current)?.last?.estimate;
    const consumption = tokensOf(slot.sub) - (slot.tokensStart || 0);
    if (!estimate || consumption <= REM_FACTOR * estimate) return false;
    slot.remStopped = true; keepRun(run); sendState(run.parent);
    report(run.parent, remText(slot.current, consumption, REM_FACTOR, estimate), { sub: slot.sub, workplanPoint: slot.current });
    const sub = slot.sub;
    Promise.resolve(h.agent.isBusy(sub) && h.agent.stop(sub)).then((stopped) => {
      if (!stopped && run.slots.includes(slot)) assess(run, slot, { status: 'done', stopped: true }, h.agent.lastAnswerSince(sub, slot.pointStart));
    }).catch((e) => event('error', `Work plan ${run.name}: stop at ${REM_FACTOR}× failed: ${e.message}`));
    return true;
  }
  // Waits for a choice, a reset or a resume, or is done and Steward checks it (#786).
  const leftAlone = (slot) => !slot.sub || slot.wait === 'full' || slot.limitUntil || slot.paused === 'paused' || slot.checking || slot.refsBusy;
  function watchdog(now = Date.now(), quietMs = QUIET_MS) {
    for (const run of [...runs.values()]) {
      if (run.stopped) continue;
      for (const slot of [...run.slots]) {
        if (leftAlone(slot) || runs.get(run.parent) !== run) continue;
        if (run.rem && !slot.remStopped && remStop(run, slot)) continue;
        watchSlot(run, slot, now, quietMs);
      }
    }
  }
  // Unattended: a running tool is no reason to stop a quiet turn, but one that runs longer than limits.tool_hang_minutes
  // (0 = off) gets one ⚠ line, so a hanging tool does not block the plan unseen. Nothing is stopped.
  function warnToolHang(run, slot, since) {
    const max = config.limits.tool_hang_minutes * MINUTE;
    if (!(max > 0) || since <= max || slot.toolHangReported === slot.current) return;
    slot.toolHangReported = slot.current;
    report(run.parent, hangText(slot.current, since), { sub: slot.sub, workplanPoint: slot.current });
  }
  // A task may run without a turn having said so (a cancelled pause): then the item waits for it.
  function judgeQuiet(run, slot, status) {
    const answer = finalAnswer(h.agent, slot);
    if (!bg.hold(run, slot, { status }, answer)) assess(run, slot, { status }, answer);
  }
  function watchSlot(run, slot, now, quietMs) {
    if (slot.sendAt) return; // a message to this sub-chat goes out within a second
    const st = h.agent.statusOf(slot.sub), since = now - lastActive(slot.sub);
    const over = (st === 'done' || st === 'error') && since > DONE_GRACE_MS;
    if (pauser.watch(run, slot, over) || restartWait.watch(run, slot, now) || bg.watch(run, slot, st, now)) return;
    if (over) { judgeQuiet(run, slot, st); return; }
    if (st === 'busy' && since > quietMs && unattended(run)) {
      if (!h.agent.toolRunning(slot.sub)) quietStop(run, slot, since);
      else warnToolHang(run, slot, since);
      return;
    }
    if (st !== 'busy' || since <= quietMs || slot.quietReported) return;
    slot.quietReported = true; keepRun(run); sendState(run.parent);
    report(run.parent, quietText(slot.current, since), { sub: slot.sub, workplanPoint: slot.current });
  }

  return { further, onTurnReady, onFullChoice, onStatus, lastActive, watchdog };
}
