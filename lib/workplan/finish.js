// How an item and a run of a work plan end: judging the final answer, the final line, the retry one step higher, the summary.
// Built with the runner's own pieces (h), so the state of the runs stays in lib/workplan.js.
import { event } from '../db.js';
import { label as modelLabel } from '../auto.js';
import { fill as fillText, tk as tt, tl } from '../text.js';
import { currentResults, lastOutcomes } from '../workplan-outcomes.js';
import { gateItem } from './issue-refs.js';
import { measure } from './measure.js';
import { endText, finalLine, ruleValues } from './notices.js';
import { tickOff } from './plan.js';
import { stepUp } from './retry.js';
import { tokensOf } from './run-store.js';
import { CUT, OUTCOMES, isFailed, limitAnswer, oneLine, resultLine, ruleOf, summary } from './texts.js';
import { FAILED } from './unattended.js';

export const REM_FACTOR = 2; // optional stop per plan at 2× the estimate

const turnFailed = (status, subtype) => status === 'error' || (subtype && subtype !== 'success');

// A ✓ item whose turn ended with an error after its RESULT line says so in its final line (#792).
function withTurnNote(slot, outcome, notRun) {
  if (outcome !== 'done' || slot.turnError?.number !== slot.current) return notRun;
  return notRun ? tl([slot.turnError.note, notRun], '; ') : slot.turnError.note;
}
// A good RESULT line counts also when the turn ended with an error afterwards, as after a restart (#792).
// → the reason to fail the item for, or null (then the error, if any, is kept for the final line).
function brokenTurn(slot, status, subtype, rule) {
  const broke = turnFailed(status, subtype) ? tt('the turn ended with {r}', { r: subtype || tt('an error') }) : null;
  slot.turnError = broke && { number: slot.current, note: broke };
  return broke && (!rule || isFailed(rule)) ? broke : null;
}

// p = the pieces of the supervisor (unattended.js).
export function createFinish(h, { unattended, tell, handleTurn }) {
  const { runs, report, keepRun, distribute } = h;

  // Tick a ✓ item off in the plan. When that goes wrong: no tick, and a line in the main chat (not only in the event log).
  function tick(run, number, point, sub) {
    try { tickOff(run.file, number, point?.text); } catch (e) {
      event('error', `Work plan ${run.name}: ticking off failed: ${e.message}`);
      report(run.parent, tt('⚠ item {n} is done but was NOT ticked off in the plan: {e}. Tick it off by hand.', { n: number, e: e.message }), { sub, workplanPoint: number });
    }
  }
  // An item that ends without a ✓ ends the chain, unless it is tried again or the others carry on.
  function stopChain(run, number, outcome) {
    if (outcome !== 'done' && !run.end) run.end = { how: OUTCOMES[outcome]?.how || 'error', reason: `item ${number} ${outcome}` };
  }
  // Nothing may go on in the sub-chat of an item that did not succeed (#661): its background task, and the turn the CLI
  // starts when that task is done, would work on beside the next attempt. → a promise while its process ends, or null.
  function endSub(run, number, sub, outcome) {
    if (outcome === 'done') return null;
    const failed = (e) => event('error', `Work plan ${run.name}: ending the Claude process of item ${number} failed: ${e.message}`);
    try { return h.agent.endProcess(sub, tt('work plan item {n} ended without ✓', { n: number }))?.catch(failed) || null; } catch (e) { failed(e); return null; }
  }
  // One place where an item ends: one final line in the main chat (link to the subchat), then continue or stop.
  // retry: false = a stronger model would fail for the same reason. notRun = why a "Check:" or ticket check of a ✓ item was
  // not carried out: it stands in the line itself.
  /** @param {any} run @param {any} slot @param {string} outcome @param {string} [answer] @param {string | import('../text.js').Translation} [reason] @param {{ retry?: boolean, notRun?: any }} [how] */
  function closePoint(run, slot, outcome, answer = '', reason = '', { retry = true, notRun = '' } = {}) {
    if (!run || !slot || !run.slots.includes(slot) || !slot.sub) return;
    const number = slot.current, sub = slot.sub;
    const point = run.open.find((p) => p.number === number);
    notRun = withTurnNote(slot, outcome, notRun);
    /** @type {any} */
    const result = recordResult(run, slot, point, { outcome, answer, reason, notRun });
    run.slots = run.slots.filter((s) => s !== slot);
    const ending = endSub(run, number, sub, outcome);
    const higher = outcome === 'failed' && retry ? nextStep(run, number, sub) : null; // ✗ → once more, one step higher
    if (higher) result.again = higher.model;
    if (!retry) result.noRetry = true;
    if (outcome === 'done') tick(run, number, point, sub);
    const carryOn = FAILED.has(outcome) && unattended(run); // unattended: only the items that depend on this one are skipped
    if (!higher && !carryOn) stopChain(run, number, outcome);
    keepRun(run);
    announce(run, { number, sub, outcome, notRun, rule: ruleOf(result), retry: !!higher, carryOn });
    if (higher) { again(run, point, higher, result, ending); return; }
    distribute(run.parent, outcome === 'done' ? slot : null); // the free subchat may get a next small item appended
  }
  // The final line of an item in the main conversation, and the same for the phone of an unattended run.
  function announce(run, { number, sub, outcome, notRun, rule, retry, carryOn }) {
    const line = finalLine(run, { number, outcome, notRun, rule, retry, carryOn });
    report(run.parent, line.full, { sub, workplanPoint: number, outcome });
    if (!retry) tell(run, fillText(line.short));
  }
  function recordResult(run, slot, point, { outcome, answer, reason, notRun }) {
    const { peak = 0, compacts = 0 } = h.agent.contextMeasurement(slot.sub);
    const result = {
      number: slot.current, sub: slot.sub, title: point?.text.split('\n')[0] || '', text: limitAnswer(run.name, slot.current, answer),
      source: h.agent.modelOf(slot.sub), ...ruleValues(outcome, answer, reason), outcome,
      last: point?.last || null, actual: Math.max(0, tokensOf(slot.sub) - (slot.tokensStart || 0)), bundled: !!slot.bundled,
      started: slot.pointStart, peak, compacts: Math.max(0, compacts - (slot.compactsStart || 0)), floor: floorOf(slot.sub), ...(notRun ? { notRun } : {}),
    };
    run.results.push(result);
    h.agent.noteOutcome(slot.sub, slot.current, outcome); // a later attempt of this item looks at it (#520)
    measure(run, result);
    return result;
  }
  // A ✗ item restarts once on the next step (Haiku → Sonnet/medium → Opus/medium), in a fresh subchat (no --resume) with
  // the limited result and the path of the report of the failed attempt, not the transcript. Not after the stop button or
  // if the chain is already stopping, not if the item already failed on Opus, and never a second time per item.
  // The effort of the attempt (forced: #307): the retry only goes up from there, never down (#378).
  function floorOf(sub) { const c = h.agent.switchesOf(sub)?.workplanChoice; return c && { effort: c.effort, ...(c.forced ? { forced: true } : {}) }; }
  function nextStep(run, number, sub) {
    if (run.stopped || run.end || !run.open.some((p) => p.number === number)) return null;
    if (currentResults(run.results).some((r) => r.number === number && r.again)) return null;
    const source = h.agent.modelOf(sub);
    const k = stepUp(source, floorOf(sub));
    return k && { ...k, source };
  }
  // ending = the process of the failed attempt that is still stopping: the new attempt must not run beside it.
  function again(run, p, higher, prior, ending) {
    const v = tt('↻ retrying on {m}: {r}', { m: modelLabel(higher.model, higher.effort), r: oneLine(prior.rule, CUT.retry) });
    report(run.parent, fillText(v), { workplanPoint: p.number, translate: v });
    // Started by distribute() like every item, so also only within the limits (retryOptions reads this step).
    run.retry = { ...run.retry, [p.number]: { ...higher, attempt: 1, why: `escalation after ✗ on ${modelLabel(higher.source) || 'unknown model'}` } };
    run.startedPoints = run.startedPoints.filter((n) => n !== p.number);
    if (!ending) { distribute(run.parent); return; }
    keepRun(run);
    ending.then(() => { if (runs.get(run.parent) === run) distribute(run.parent); });
  }
  // Judge the final answer of a subchat: ✓ only with a RESULT line that does not say FAILED. A usage limit waits for the
  // reset; unattended a missing RESULT line gets one follow-up turn and a turn stopped for being quiet resumes.
  /** @param {object} run @param {object} slot @param {{ status?: string, stopped?: boolean, subtype?: string }} [end] @param {string} [answer] */
  function assess(run, slot, { status, stopped, subtype } = {}, answer = '') {
    if (slot.remStopped) return closePoint(run, slot, 'stopped', answer, tt('stopped at {f}× the estimate (stop per plan on)', { f: REM_FACTOR }));
    if (slot.quietFail && (stopped || !resultLine(answer))) return closePoint(run, slot, 'failed', answer, slot.quietFail);
    if (handleTurn(run, slot, { status, stopped, subtype }, answer)) return;
    if (stopped || run.stopped) return closePoint(run, slot, 'stopped', answer, 'stopped by the user');
    const rule = resultLine(answer);
    const broke = brokenTurn(slot, status, subtype, rule);
    if (broke) return closePoint(run, slot, 'failed', answer, broke);
    if (!rule) return closePoint(run, slot, 'failed', answer, 'no RESULT line in the final answer');
    if (isFailed(rule)) return closePoint(run, slot, 'failed', answer);
    // "Check:" line (#115): Steward runs the command itself before the item counts as done; red = the usual ✗ and retry.
    if (gateItem(h, run, slot, run.open.find((p) => p.number === slot.current), answer)) return;
    return closePoint(run, slot, 'done', answer);
  }
  /** @param {string} parent @param {string} how @param {string | import('../text.js').Translation} [reason] */
  function end(parent, how, reason = '') {
    const run = runs.get(parent);
    runs.delete(parent);
    if (!run) return;
    clearTimeout(run.sessionTimer);
    run.status = how; run.slots = []; run.itemAccess = null;
    try { keepRun(run); } catch (e) { event('error', `Work plan ${run.name}: saving state failed: ${e.message}`); }
    const text = endText(run, how, reason);
    report(parent, text);
    report(parent, summary(run, text), { summary: true }); // always, also without results
    tell(run, `${fillText(text)} ${lastOutcomes(run.results).done.length} of ${run.total} item(s) succeeded.`);
    event('chat', `Work plan ${run.name} in ${parent}: ${how}${reason ? ` (${fillText(reason)})` : ''}`);
    h.agent.emit('workplan', { conversation: parent, state: null });
  }

  return { closePoint, assess, end };
}
