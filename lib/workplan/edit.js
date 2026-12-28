// Change a running work plan from the main chat (#268, part 1): add, drop, reorder or rewrite items that have not
// started. Every change runs under the plan lock (lock.js) and is checked by the plan lint (plan.js) before it is
// written; the in-memory run (run.open, run.total) follows the file in the same step.
// Numbering rule: Steward numbers items by their place in the file and "After:" points to that place, so existing items
// are never renumbered or moved. A new item is appended with the next number; "reorder" changes the order of execution
// by rewriting the "After:" line of one item. A dropped item stays in the file, ticked and struck through, so every
// number and every report file (verslagen/<n>.md) keeps pointing at the same item.
// An item that started is never changed, unless it was stopped explicitly (its last outcome is "stopped") and no
// sub-chat runs it now. Part 2 (rerun.js): op rerun runs a finished, failed or stopped item again in a fresh sub-chat, with
// an optional new text (stop, rewrite and run again in one step); op limit changes how many items run at the same time (the
// After lines are changed with reorder).
// Every attempt (done or refused) is logged in wp_supervisor_log, with the sub-chat of the item when it had one.
import fs from 'node:fs';
import { utf8Of, writeAtomic } from '../util.js';
import { hashText, withPlanLockAsync } from './lock.js';
import { afterNumbers, lintMessage, lintPlan, normalizeItem, parsePlan } from './plan.js';
import { fill, tk as tt, tl } from '../text.js';
import { CUT, oneLine, reportPath, withoutNumber } from './texts.js';
import { endedBy, keepOldReport, parallelOf, refusal, parseLimit, reopenRun, rerunnable } from './rerun.js';
import { config } from '../config.js';
import { createConflicts } from './conflict.js';
import { accessIsOpen } from '../agent/rules.js';
import { startAccess } from './level.js';
import { readForce } from './force.js';

export const EDIT_OPS = ['view', 'add', 'drop', 'reorder', 'rewrite', 'rerun', 'limit', 'conflicts', 'confirm'];
const TEXT_MAX = 8000;
const ITEM_START = /^(\s{0,3}[-*]\s+\[)( |x|X)(\]\s+)(.*)$/;
const AFTER_LINE = /^(\s*)(After|Na):/i;
// Lines kept from the old item when a rewrite text leaves them out (the control lines of plan.js).
const KEPT = [/^(?:After|Na):/i, /^(?:Load|Last):/i, /^Machines:/i, /^(?:Kind|Soort):/i, /^(?:Check|Controle):/i, /^Model:/i, /^Effort:/i];
const FORCE_LINE = /^(?:Model|Effort):/i;
// A line that changes the choice of the item; a line without "(approved)" is only a proposal (#923) and changes nothing.
const forces = (r) => FORCE_LINE.test(r) && !readForce([r]).proposal;
const MODEL_WITH_EFFORT = /^(Model:\s*\S+)\s+(?:low|medium|high|xhigh|max|auto)(?=\s|$)/i;

// [{ start, end }] per checklist item: the item line plus the indented (and blank) lines below it, trailing blanks off.
function itemBlocks(lines) {
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    if (!ITEM_START.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !ITEM_START.test(lines[j]) && (/^\s+\S/.test(lines[j]) || !lines[j].trim())) j++;
    while (j > i + 1 && !lines[j - 1].trim()) j--;
    blocks.push({ start: i, end: j });
  }
  return blocks;
}
// "2, 3" | [2, 3] | "none" | [] → sorted list of item numbers; null when nothing was given.
export function parseAfter(value) {
  if (value == null || value === '') return null;
  const nums = Array.isArray(value) ? value.map(Number) : afterNumbers(value);
  if (!nums || nums.some((n) => !Number.isInteger(n) || n < 1)) throw refusal(400, '"after" must be item numbers (e.g. [2, 3]) or "none".');
  return [...new Set(nums)].sort((a, b) => a - b);
}
const afterText = (kw, list) => `${kw}: ${list.length ? list.join(', ') : 'none'}`;
// The indentation and After keyword this plan already uses (a Dutch plan keeps "Na:").
function style(lines) {
  for (const r of lines) { const m = r.match(AFTER_LINE); if (m && m[1]) return { indent: m[1], kw: m[2] }; }
  return { indent: '  ', kw: 'After' };
}
// Item text from the caller → { title, details }. A leading checkbox or item number is removed: the number is the place.
function splitText(text) {
  const length = String(text ?? '').length;
  if (length > TEXT_MAX) throw refusal(400, `The item text is ${length} characters, more than the ${TEXT_MAX} allowed; nothing changed. Shorten it, or put the details in a file and name it.`);
  const rows = String(text ?? '').replace(/\r/g, '').split('\n');
  const title = withoutNumber(rows[0].replace(/^\s*[-*]\s+\[[ xX]\]\s+/, '')).trim();
  if (!title) throw refusal(400, 'The item needs a text (first line = the title).');
  const details = rows.slice(1).map((r) => r.trim()).filter(Boolean);
  if (details.some((r) => ITEM_START.test(r))) throw refusal(400, 'The text holds a checklist line ("- [ ] ..."), which would become an item of its own and shift the numbers. Use plain "- " lines, or add the items one by one.');
  return { title, details };
}
// The new detail lines of an item: what the caller wrote, plus the control lines of the old item it left out.
function withKept(details, old) {
  const rest = [...details];
  for (const re of KEPT) {
    if (rest.some((r) => re.test(r))) continue;
    const kept = old.find((r) => re.test(r));
    // The effort in a Model line wins over an Effort line: a new Effort line must not lose to the old Model line.
    if (kept) rest.push(details.some((r) => forces(r) && /^Effort:/i.test(r)) ? kept.replace(MODEL_WITH_EFFORT, '$1') : kept);
  }
  return rest;
}

// The answers of the earlier attempt name the report that moved (#652).
function pointAtKept(run, n, kept) {
  const from = reportPath(run.name, n);
  for (const r of run.results) if (r.number === n) r.text = String(r.text || '').split(from).join(kept);
}

export function createPlanEdit(h, { logAction, mayControl, openRefusal, actorName, lastConflict }) {
  const conflicts = createConflicts(h, { logAction, actorName, lastConflict });
  const { blocker } = conflicts;
  const lastOutcome = (run, n) => [...run.results].reverse().find((r) => r.number === n)?.outcome || null;
  const subOf = (run, n) => run.slots.find((s) => s.current === n)?.sub || [...run.results].reverse().find((r) => r.number === n)?.sub || '';

  function stateOf(run, n) {
    const p = run.open.find((q) => q.number === n);
    if (!p) return 'ticked before this run';
    if (p.dropped) return 'dropped';
    if (run.slots.some((s) => s.current === n)) return 'running';
    if (run.startedPoints.includes(n)) return lastOutcome(run, n) || 'started';
    if (run.retry?.[n]) return `waiting to be tried again (was ${lastOutcome(run, n)})`;
    const was = run.results.some((r) => r.number === n && r.rerun) ? [...run.results].reverse().find((r) => r.number === n).outcome : null;
    return was ? `waiting to run again (was ${was})` : 'not started';
  }
  function view(run) {
    const text = fs.readFileSync(run.file, 'utf8');
    const plan = parsePlan(text);
    const rows = plan.points.map((p, i) => `${i + 1}. [${stateOf(run, i + 1)}] ${oneLine(withoutNumber(p.text.split('\n')[0]), 100)}${p.after?.length ? ` · after ${p.after.join(', ')}` : ''}`);
    const hash = hashText(text);
    const limit = `At most ${parallelOf(run)} item(s) at the same time${run.parallel ? ` (set from the main chat; default ${config.limits.workplan_parallel})` : ''}.`;
    return { code: 200, ok: true, hash, message: `Plan "${run.name}" (hash ${hash}; pass it as "expect" to refuse a change if the plan changed meanwhile):\n${rows.join('\n')}\n${limit}` };
  }
  // An item that may be changed: part of this run, not dropped, not running, and not started unless explicitly stopped.
  function editable(run, n) {
    const p = run.open.find((q) => q.number === n);
    if (!p) throw refusal(409, `Item ${n} is not an open item of this run (ticked off before it started, or it does not exist).`);
    if (p.dropped) throw refusal(409, `Item ${n} was dropped already.`);
    if (run.slots.some((s) => s.current === n)) throw refusal(409, `Item ${n} is running; stop it first (workplan_control stop).`);
    const outcome = lastOutcome(run, n);
    if (run.startedPoints.includes(n) && outcome !== 'stopped') throw refusal(409, `Item ${n} already started (${outcome || 'started'}); only an item that was stopped explicitly can be changed. To change it and run it again: rerun with "text".`);
    return p;
  }
  const depsOf = (p, n, total) => (p.after ?? (n > 1 ? [n - 1] : [])).filter((d) => d >= 1 && d <= total && d !== n);

  // The new lines of the plan for one change; throws a refusal. Runs under the plan lock.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function change(run, op, input, lines, blocks) {
    const { indent, kw } = style(lines);
    const after = parseAfter(input.after);
    const dropped = new Set(run.open.filter((p) => p.dropped).map((p) => p.number));
    if (after?.some((d) => dropped.has(d))) throw refusal(422, `"after" names a dropped item (${after.filter((d) => dropped.has(d)).join(', ')}).`);
    if (op === 'add') {
      const { title, details } = splitText(input.text);
      const n = run.total + 1;
      const rest = after == null ? [...details] : details.filter((r) => !AFTER_LINE.test(r));
      if (after != null) rest.unshift(afterText(kw, after));
      const at = blocks.length ? blocks.at(-1).end : lines.length;
      lines.splice(at, 0, `- [ ] ${n}. ${title}`, ...rest.map((r) => indent + r));
      return { n, parts: [tt('added: {t}', { t: oneLine(title, CUT.plan) })] };
    }
    const n = Number(input.point);
    if (!Number.isInteger(n) || n < 1) throw refusal(400, 'This change needs "point" = the item number.');
    if (op === 'rerun') {
      const { p, last } = rerunnable(run, n);
      const m = lines[blocks[n - 1].start].match(ITEM_START);
      if (!m || normalizeItem(m[4]) !== normalizeItem(p.text)) throw refusal(409, `The text of item ${n} in the plan file is not the text of the running plan (edited elsewhere); read it again.`);
      if (m[2] !== ' ') lines[blocks[n - 1].start] = `${m[1]} ${m[3]}${m[4]}`; // a done item was ticked off: open again
      const again = { n, parts: [tt('run again (was {o})', { o: tt(last.outcome) })] };
      if (String(input.text ?? '').trim()) { const w = rewrite(m, lines, blocks[n - 1], n, input.text, after, { indent, kw }); return { ...w, parts: [...again.parts, ...w.parts] }; }
      if (after != null) { setAfter(lines, blocks[n - 1], after, { indent, kw }); return { ...again, changed: true }; }
      return again;
    }
    const p = editable(run, n);
    const b = blocks[n - 1];
    const m = lines[b.start].match(ITEM_START);
    if (!m || normalizeItem(m[4]) !== normalizeItem(p.text)) throw refusal(409, `The text of item ${n} in the plan file is not the text of the running plan (edited elsewhere); read it again.`);
    if (op === 'drop') {
      const waiting = run.open.filter((q) => !q.dropped && q.number !== n && !run.startedPoints.includes(q.number) && q.deps.includes(n)).map((q) => q.number);
      if (waiting.length) throw refusal(409, `Item ${waiting.join(', ')} waits for item ${n}; change their "After:" line first (reorder).`);
      lines[b.start] = `${m[1]}x${m[3]}~~${m[4]}~~ (dropped from the main chat)`;
      return { n, parts: [tt('dropped')] };
    }
    if (op === 'reorder') {
      if (after == null) throw refusal(400, 'reorder needs "after" = the items this one waits for (e.g. [2, 3] or "none").');
      setAfter(lines, b, after, { indent, kw });
      return { n, changed: true, parts: [after.length ? tt('after {l}', { l: after.join(', ') }) : tt('after none')] };
    }
    return rewrite(m, lines, b, n, input.text, after, { indent, kw });
  }
  function setAfter(lines, b, after, { indent, kw }) {
    const at = lines.slice(b.start + 1, b.end).findIndex((r) => AFTER_LINE.test(r));
    if (at >= 0) lines[b.start + 1 + at] = lines[b.start + 1 + at].replace(/^(\s*)(After|Na):.*$/i, (_, sp, k) => `${sp}${afterText(k, after)}`);
    else lines.splice(b.start + 1, 0, indent + afterText(kw, after));
  }
  // A new title and details; control lines the new text leaves out are kept from the old item. ownForce = the text names a
  // model or effort itself; otherwise the choice of the start popup stays.
  function rewrite(m, lines, b, n, text, after, { indent, kw }) {
    const { title, details } = splitText(text);
    const old = lines.slice(b.start + 1, b.end).map((r) => r.trim()).filter(Boolean);
    const rest = withKept(details, old);
    if (after != null) { const i = rest.findIndex((r) => AFTER_LINE.test(r)); if (i >= 0) rest.splice(i, 1); rest.unshift(afterText(kw, after)); }
    lines.splice(b.start, b.end - b.start, `${m[1]} ${m[3]}${n}. ${title}`, ...rest.map((r) => indent + r));
    return { n, changed: true, ownForce: details.some(forces), ownModel: details.some((r) => forces(r) && /^Model:/i.test(r)), parts: [tt('rewritten: {t}', { t: oneLine(title, CUT.plan) })] };
  }
  // The plan can end or be stopped while a change waits for the lock: → why it may not be changed any more, or ''.
  function closed(run, op, input) {
    if (h.runs.get(run.parent) !== run) return 'The plan ended in the meantime; nothing changed.';
    if (!run.stopped && !run.end) return '';
    if (op === 'rerun' && endedBy(run, Number(input.point))) return '';
    return `The plan is stopping or ending; it can no longer be changed.${run.stopped ? '' : ' Run the item that ended it again with rerun (with "text" to rewrite it in the same step), then change the others.'}`;
  }
  // Checks on the parsed result: every number still names the same item, and no changed item waits for a dropped one.
  function checkResult(run, op, plan, done) {
    if (plan.points.length !== run.total + (op === 'add' ? 1 : 0)) throw refusal(422, 'Refused: the change would shift the item numbers.');
    if (op === 'drop') return;
    const dropped = new Set(run.open.filter((p) => p.dropped).map((p) => p.number));
    const gone = (plan.points[done.n - 1]?.after || []).filter((d) => dropped.has(d));
    if (gone.length) throw refusal(422, `"after" names a dropped item (${gone.join(', ')}).`);
  }

  // Read, check, change, lint and write the plan in one synchronous step under the lock; then update the run.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function apply(run, op, input) {
    const shut = closed(run, op, input);
    if (shut) throw refusal(409, shut);
    const text = utf8Of(fs.readFileSync(run.file)); // never write back a damaged plan (#811)
    if (input.expect && String(input.expect) !== hashText(text)) throw refusal(409, 'The plan changed since you read it (hash differs); read it again (op "view").');
    if (op === 'limit') {
      const limit = parseLimit(input.limit), was = parallelOf(run);
      run.parallel = limit;
      const parts = [tt(limit ? 'parallel limit {a} → {b}' : 'parallel limit {a} → {b} (default)', { a: was, b: parallelOf(run) })];
      if (run.slots.length > parallelOf(run)) parts.push(tt('{n} running item(s) finish, new items start when fewer than {m} run', { n: run.slots.length, m: parallelOf(run) }));
      return { n: 0, parts, hash: hashText(text) };
    }
    const lines = text.split('\n');
    const blocks = itemBlocks(lines);
    if (blocks.length !== run.total) throw refusal(409, `The plan file has ${blocks.length} item(s), the running plan ${run.total}: it was changed elsewhere; nothing changed.`);
    const done = change(run, op, input, lines, blocks);
    const next = lines.join('\n');
    const plan = parsePlan(next);
    // What was wrong before this change does not refuse it: a run started by an older version may hold such a plan.
    const key = (e) => lintMessage([e]).replace(/^Line \d+/, ''); // the change may move a line
    const known = new Set(lintPlan(parsePlan(text)).map(key));
    const errors = lintPlan(plan).filter((e) => !known.has(key(e)));
    if (errors.length) throw refusal(422, `Refused, the plan would be wrong: ${lintMessage(errors)}`);
    checkResult(run, op, plan, done);
    if (next !== text) writeAtomic(run.file, next);
    const total = plan.points.length;
    if (op === 'rerun') {
      reopen(run, plan, done, total);
    } else if (op === 'drop') {
      const p = run.open.find((q) => q.number === done.n);
      p.dropped = true;
      if (!run.startedPoints.includes(done.n)) run.startedPoints.push(done.n); // never started; counts as handled for the plan end
      if (run.sessionWait?.number === done.n) run.sessionWait = null;
    } else follow(run, plan, done, total);
    run.total = total;
    return { ...done, hash: hashText(next) };
  }
  function reopen(run, plan, done, total) {
    const reopened = reopenRun(run, done.n);
    let kept = null;
    try { kept = keepOldReport(run.name, done.n); } catch (e) { done.parts.push(tt('the old report could not be renamed ({e})', { e: e.message })); }
    if (kept) { done.parts.push(tt('old report kept as {k}', { k: kept })); pointAtKept(run, done.n, kept); }
    if (reopened) done.parts.push(tt('the chain goes on'));
    if (done.changed) follow(run, plan, done, total);
  }
  // The running plan takes over the changed item from the file; the model/effort it had (perhaps from the start popup, which
  // the file does not know) stays, unless the new text names one itself.
  function follow(run, plan, done, total) {
    const parsed = plan.points[done.n - 1];
    const fresh = { ...parsed, number: done.n, deps: depsOf(parsed, done.n, total) };
    const i = run.open.findIndex((q) => q.number === done.n);
    if (i < 0) { run.open.push(fresh); return; }
    const had = run.open[i].force;
    if (!done.ownForce) fresh.force = had;
    else if (!done.ownModel) { // only an Effort line (valid or not): the model of the running plan stays
      const model = had?.model || '', effort = fresh.force?.effort || '';
      fresh.force = model || effort ? { model, effort, why: fresh.force?.why || had?.why || '' } : null;
    }
    const step = run.retry?.[done.n];
    if (step && done.ownForce && fresh.force) run.retry[done.n] = { ...step, model: fresh.force.model || step.model, effort: fresh.force.effort || step.effort, forced: true, why: 'retry with the choice of the rewritten item' };
    run.open[i] = fresh;
  }

  // → { code, ok, message, hash? }; code mimics HTTP (403 not yours, 404 no run, 409 conflict/started/locked, 422 lint).
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  async function edit(actor, parent, input = {}) {
    if (!mayControl(actor, parent)) return { code: 403, ok: false, message: 'Not allowed: this is not your work plan.' };
    const op = String(input.op || '');
    if (!EDIT_OPS.includes(op)) return { code: 400, ok: false, message: `Unknown change "${op}" (use ${EDIT_OPS.join(', ')}).` };
    const run = h.runs.get(parent);
    if (!run) return { code: 404, ok: false, message: 'No work plan runs in this chat.' };
    if (op === 'view') return view(run);
    const open = openRefusal(actor, parent, accessIsOpen(startAccess(run))); // a changed item starts with this access
    if (open) { logAction(parent, '', `plan-${op}`, actorName(actor), `item ${Number(input.point) || 0}`, `refused: ${open}`); return { code: 403, ok: false, message: open }; }
    if (op === 'conflicts') return conflicts.analyse(actor, parent, run, input);
    if (op === 'confirm') return conflicts.confirm(actor, parent, run, input);
    const waiting = blocker(parent);
    if (waiting) { logAction(parent, '', `plan-${op}`, actorName(actor), `item ${Number(input.point) || 0}`, `refused: ${waiting}`); return { code: 409, ok: false, message: waiting }; }
    const by = actorName(actor);
    const log = (n, detail, outcome) => logAction(parent, n ? subOf(run, n) : '', `plan-${op}`, by, `${op === 'limit' ? 'plan' : `item ${n || '?'}`}${detail ? `: ${detail}` : ''}`, outcome);
    const shut = closed(run, op, input);
    if (shut) { log(Number(input.point) || 0, '', 'refused: the plan is ending'); return { code: 409, ok: false, message: shut }; }
    let done;
    try {
      done = await withPlanLockAsync(run.file, () => apply(run, op, input));
    } catch (e) {
      const code = e.refusal || e.statusCode || 500;
      const message = e.refusal || e.statusCode ? e.message : `The change failed: ${e.message}`;
      log(op === 'add' || op === 'limit' ? 0 : Number(input.point) || 0, oneLine(String(input.text || input.after || input.limit || ''), 120), `refused: ${message}`);
      return { code, ok: false, message };
    }
    const parts = tl(done.parts, '; '), detail = fill(parts);
    log(done.n, detail, 'done');
    h.report(parent, tt(done.n ? '✎ item {n}: {d} (plan changed from the main chat, {u}).' : '✎ plan: {d} (plan changed from the main chat, {u}).', { n: done.n, d: parts, u: by }), done.n ? { workplanPoint: done.n } : null);
    const invalid = done.n && op !== 'drop' ? run.open.find((p) => p.number === done.n)?.forceWarnings || [] : [];
    for (const w of invalid) h.report(parent, tt('⚠ item {n}: {w}', { n: done.n, w }), { workplanPoint: done.n });
    const warnings = invalid.map((w) => fill(w));
    h.keepRun(run);
    h.distribute(parent); // a new or freed item may start now; a plan with nothing left ends
    const what = { add: 'added', drop: 'dropped', reorder: 'reordered', rewrite: 'rewritten', rerun: 'runs again in a fresh sub-chat when its After items are done' }[op];
    if (op === 'limit') return { code: 200, ok: true, hash: done.hash, message: `Plan: ${detail} (plan hash ${done.hash}).` };
    return { code: 200, ok: true, hash: done.hash, message: `Item ${done.n} ${what} (${detail}; new plan hash ${done.hash}).${warnings.length ? ` ⚠ ${warnings.join('; ')}` : ''}` };
  }
  return { edit, blocker };
}
