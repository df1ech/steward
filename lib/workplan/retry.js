// "Retry at end: yes" (#222): when a run would end because items failed, those items start once more, one step higher,
// and the items that wait for them follow. Built with the runner's own pieces (h); the state of the runs stays in lib/workplan.js.
import fs from 'node:fs';
import { event } from '../db.js';
import { escalation, heavierEffort, label as modelLabel } from '../auto.js';
import { familyOf } from '../model-catalog.js';
import { tk as tt, fill as fillText } from '../text.js';
import { sessionLimit } from '../limit.js';
import { read } from './plan.js';
import { reportPath } from './texts.js';

// The next step for a failed attempt, or null. Ahead of the weekly schedule no step to Opus; Haiku → Sonnet stays (#519).
export function stepUp(source, floor) {
  const k = escalation(source, floor);
  return k && sessionLimit()?.sonnetOnly && familyOf(k.model) === 'opus' ? null : k;
}

export function createRetry(h) {
  const { report, keepRun, distribute, skippedNumbers } = h;
  // "Retry at end: yes" (#222): when the run would end because items failed, those items start once more, one step higher
  // (the same model when it already was the highest), and the items that wait for them follow. Once per run; a second
  // failure ends the run as usual. → true when items were restarted.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function retryAtEnd(run, failed) {
    try { run.retryFailedAtEnd = read(run.name).retryAtEnd === true; } catch { /* plan file unreadable: last known value */ }
    failed = failed.filter((n) => !run.results.findLast((r) => r.number === n)?.noRetry);
    if (!run.retryFailedAtEnd || run.retriedAtEnd || !failed.length) return false;
    run.retriedAtEnd = true;
    run.retry ||= {};
    for (const n of failed) {
      const prior = run.results.findLast((r) => r.number === n);
      const k = stepUp(prior?.source || '', prior?.floor);
      // the same model when no step is left: with the effort of the attempt, at least medium (#378)
      run.retry[n] = k ? { ...k, source: prior?.source || '' } : { model: prior?.source || '', effort: heavierEffort(prior?.floor?.effort || '', 'medium'), source: prior?.source || '', ...(prior?.floor?.forced ? { forced: true } : {}) };
      run.startedPoints = run.startedPoints.filter((x) => x !== n);
    }
    const waiting = skippedNumbers(run);
    const v = tt('↻ failed items restarted at the end: {n}{w}', { n: failed.join(', '), w: waiting.length ? tt(' (items waiting for them: {s})', { s: waiting.join(', ') }) : '' });
    report(run.parent, fillText(v), { translate: v });
    keepRun(run);
    distribute(run.parent);
    return true;
  }
  // The retry of an item (see retryAtEnd, and again() in lib/workplan.js: with its own why and attempt 1) as the newPoint option: the step and the limited result of the failed attempt.
  function retryOptions(run, p) {
    const step = run.retry?.[p.number];
    if (!step) return {};
    const prior = run.results.findLast((r) => r.number === p.number) || {};
    return { choice: { model: step.model, effort: step.effort, why: step.why || `retry at the end after ✗ on ${step.source || 'unknown model'}`, ...(step.forced ? { forced: true } : {}) }, previous: previousAttempt(run, p, prior, step.source, step.attempt || 2) };
  }
  // Moves the report of a failed attempt to <n>.poging<k>.md and returns the "Previous attempt" block for the next one.
  function previousAttempt(run, p, prior, sourceModel, k) {
    const filePath = reportPath(run.name, p.number);
    let old = filePath.replace(/\.md$/, `.poging${k}.md`);
    for (let i = k + 1; fs.existsSync(old); i++) old = filePath.replace(/\.md$/, `.poging${i}.md`); // never over an earlier one
    let kept = '';
    try { if (fs.existsSync(filePath)) { fs.renameSync(filePath, old); kept = old; } } catch (e) { event('error', `Work plan ${run.name}: report of item ${p.number} not stored: ${e.message}`); }
    if (kept) prior.text = String(prior.text || '').split(filePath).join(old);
    const where = kept ? `; the full report is in ${kept} (use grep there to read what you need)` : '';
    return `

  ## Previous attempt (failed on ${modelLabel(sourceModel) || 'unknown model'})
  This item has already failed once. Below is the limited result of that attempt${where}. Start fresh: first check what the previous attempt already changed and do not repeat what went wrong there.

  ${(String(prior.text || '').trim() || '(no result)')}`;
  }

  return { retryAtEnd, retryOptions };
}
