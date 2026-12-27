// The texts of a work plan run: the task header for a subchat, the limited final answer and the summary.
import { currentResults, lastOutcomes } from '../workplan-outcomes.js';
import fs from 'node:fs';
import path from 'node:path';
import { REPORTS_DIR, MEASUREMENTS, OS_USER, DELIVERY_DIR, DELIVERY_EXCEPT, DELIVERY_HELPER } from '../paths.js';
import { read } from './plan.js';
import { tk as tt, tl, trimTrailing, withoutLine } from '../text.js';
import { mask } from '../file.js';
import { formatNumber } from '../time.js';
import { worktreeNote } from './worktree.js';

const ANSWER_MAX_CHARS = 4000;
const RESULT_LINE_MAX = 500;
const REPORT_LINES = 12, REPORT_BYTES = 1024;
// Lengths of the one-line texts in the reports.
export const CUT = { title: 60, line: 90, overview: 80, parallel: 120, plan: 160, retry: 200, result: 220 };
// Per outcome of an item: the mark and text of its final line (x = a check that did not run, t = what follows), the icon in the summary and how the chain ends because of it.
export const OUTCOMES = {
  done: { mark: '✓', icon: '✅', line: '✓ item {n} done{x}: {r}{t}' },
  failed: { mark: '✗', icon: '❌', how: 'error', line: '✗ item {n} failed{x}: {r}{t}' },
  limit: { mark: '⏸', icon: '⏸' }, // waiting for the usage limit to reset: not a result, the same subchat resumes
  stopped: { mark: '■', icon: '⏹', how: 'stopped', line: '■ item {n} stopped{x}: {r}{t}' },
  aborted: { mark: '✗', icon: '❌', how: 'aborted', line: '✗ item {n} aborted{x}: {r}{t}' },
};
OUTCOMES.limiet = OUTCOMES.limit; // reports stored before 1.70 carry the Dutch name
// Line patterns: ^[^\S\n\r\u2028\u2029]* instead of ^\s* (see withoutLine in lib/text.js).
// The colon is required ("RESULTATEN" is a heading) and the last line counts.
const RESULT_LINES = /^[^\S\n\r\u2028\u2029]*\**RESULT(?:AAT)?\**:\**[^\S\n\r\u2028\u2029]*(\S.*)$/gm;
const valueIn = (m) => trimTrailing(m[1].trim(), '*').trim();
const lastResult = (t) => [...String(t || '').matchAll(RESULT_LINES)].filter(valueIn).at(-1);

export const oneLine = (t, n = CUT.line) => String(t).replace(/\s+/g, ' ').trim().slice(0, n);
export const resultLine = (t) => { const m = lastResult(t); return m ? valueIn(m) : ''; };
// FAILED as the first word, also behind markup or an icon ("**FAILED**", "❌ FAILED").
export const isFailed = (rule) => /^[^\p{L}\p{N}]*(?:FAILED|MISLUKT)\b/iu.test(rule);
// The title of an item for a line in the chat: its first line only (no control lines), secrets masked.
export const titleOf = (p, n = CUT.plan) => oneLine(mask(withoutNumber(String(p?.text ?? '').split('\n')[0])), n);
// The fixed end of every task header. It is byte-identical per plan, so the next subchats read it from the cache.
const FINISH = `

Never write in ${MEASUREMENTS} yourself (Steward measures itself). Limit the output of commands (head/tail/grep).

Bundle work on another machine: one SSH action runs one script (heredoc or script file on that machine) with all steps that do not wait for intermediate output. Never do two separate SSH actions in a row if the second does not depend on the output of the first. The same applies to separate local commands.

If you are waiting for a script or job: check at least every 15 s whether it is done (pid, systemctl is-active or a done file) with an until loop via Monitor or a background command, and continue as soon as it is done. Progress updates may come every 10 minutes, but in a separate loop; never a fixed sleep of more than 30 s and never the end only in a loop with a long interval.

Do only the item under "## Task". Other items of this plan may run at the same time in other sub-chats, also ones that start later and are not listed under "## Task": leave their work alone. Write the full report (what you did, test output, numbers, findings) to the report file from "## Task". Your final answer is at most 12 lines and 1 KB: the gist plus the path of the report. End with one line that starts with "RESULT:" and briefly says what happened. If the item fails, start that line with "RESULT: FAILED –" and say why.`;
// Report per item; Steward creates the folder and shortens an overly long final answer itself.
export const reportPath = (name, number) => path.join(REPORTS_DIR, name, `${number}.md`);
export function reportFolder(name) { try { fs.mkdirSync(path.join(REPORTS_DIR, name), { recursive: true }); } catch { /* no folder: the subchat reports it */ } }
const reportLine = (run, number) => `

Report: ${reportPath(run.name, number)} · final answer ≤ ${REPORT_LINES} lines and 1 KB, last line RESULT:.`;
// Longer than REPORT_LINES lines or REPORT_BYTES: the full answer goes to the report (if the subchat did not write
// one itself), in the work plan chat only the start, the RESULT line and the path.
export function limitAnswer(name, number, answer) {
  const t = String(answer || '').trim();
  const filePath = reportPath(name, number);
  let exists = fs.existsSync(filePath);
  if (t.split('\n').length <= REPORT_LINES && Buffer.byteLength(t) <= REPORT_BYTES) {
    const inAddition = `
_Report: ${filePath}_`;
    return exists && !t.includes(filePath) && t.split('\n').length < REPORT_LINES && Buffer.byteLength(t + inAddition) <= REPORT_BYTES ? t + inAddition : t;
  }
  if (!exists) { try { reportFolder(name); fs.writeFileSync(filePath, `${t}\n`); exists = true; } catch { /* then only shorten */ } }
  const res = (lastResult(t)?.[0].trim() || '').slice(0, RESULT_LINE_MAX);
  const tail = [exists ? `_… full report: ${filePath}_` : '_… (truncated)_', res].filter(Boolean);
  const space = REPORT_BYTES - Buffer.byteLength(tail.join('\n')) - 2;
  const head = [];
  for (const r of t.split('\n')) {
    if (res && r.trim().startsWith(res)) continue;
    if (head.length >= REPORT_LINES - tail.length || Buffer.byteLength([...head, r].join('\n')) > space) break;
    head.push(r);
  }
  return [...head, ...tail].join('\n');
}
// lib/workplan/verdict.js holds an item that ends its turn like this until the restart.
const RESTART_END = ' That is the only turn that ends without a RESULT line: its last line is `WAIT: restart`. After the restart Steward resumes the item in this sub-chat (also after a restart that you did not plan); check the result there and end with the RESULT line.';
// Delivering with a restart of Steward only via the calm restart (waits for the other chats and items); as non-root,
// Steward's own code is delivered through the helper, which also does the calm restart.
const restartRule = (sub) => OS_USER === 'root' ? `

If you have to restart Steward (steward) to deliver something: only do it with \`steward restart --calm --except ${sub}\` (waits until no other chat or work plan item is busy) and end your turn right after; never systemctl restart steward or an own systemd-run.${RESTART_END}` : `

If you have to deliver a change to Steward's own code: build and test it in ${DELIVERY_DIR}/, write ${sub} into ${DELIVERY_EXCEPT}, run \`sudo -n ${DELIVERY_HELPER}\` (checks, backups, install as root, calm restart) and end your turn right after. A restart without a code change only with \`steward restart --calm --except ${sub}\`; never systemctl restart steward or an own systemd-run.${RESTART_END}`;
// If other items run at the same time, the subchat knows (do not restart a shared service, only append to shared files).
// run.starting = the items that start in the same round (lib/workplan.js startReady).
function parallelNote(run, number) {
  const numbers = new Set([...run.slots.map((s) => s.current), ...(run.starting || [])]);
  const others = [...numbers].filter((n) => n !== number).sort((a, b) => a - b).map((n) => {
    const p = run.open.find((q) => q.number === n);
    return `- item ${n}: ${oneLine(p?.text.split('\n')[0] || '', CUT.parallel)}`;
  });
  if (!others.length) return '';
  return `

# Items running at the same time
In other sub-chats these run at the same time now:
${others.join('\n')}
Do not touch their work. Restart a service they also use only if your item really needs it, and then briefly. Shared files (change log, memory, plan file) only append to (e.g. \`>>\`), do not rewrite: another sub-chat may be writing at the same time.`;
}
export const taskSection = (run, p, sub, previous = '') => `## Task
Your item: ${p.number}.

${p.text}${previous}${worktreeNote(run, p.number)}${parallelNote(run, p.number)}${restartRule(sub)}${reportLine(run, p.number)}`;

// The assignment of the next item in a sub-chat that already has the heading and the rules.
export const bundledTask = (run, p, sub) => `Next item of the same work plan, in this sub-chat right after: item ${p.number} of "${run.name}" (plan file ${run.file}; the main chat ticks it off itself). The heading and the rules from before still apply.

${taskSection(run, p, sub)}`;

export const fixedHead = (run) => `You are carrying out one item of work plan "${run.name}" (plan file ${run.file}; the main chat ticks it off itself). Which item is under "## Task".

# Context
${String(run.context || '(none)').trim()}${FINISH}`;
// Line breaks stay (oneLine() glues everything onto one line); headings from subchat answers become subordinate.
// "3. text" and "3) text", not a version number at the start ("1.96 delivery", #903).
export const withoutNumber = (t) => String(t).replace(/^\s*\d+[.)](?=\s|$)\s*/, '');
function answerBlock(text) {
  const t = withoutLine(String(text || ''), { exec: lastResult }).replace(/^#{1,6}\s+/gm, '#### ').trim();
  if (!t) return tt('_(no further explanation)_');
  return t.length > ANSWER_MAX_CHARS ? tl([t.slice(0, ANSWER_MAX_CHARS).replace(/\n[^\n]*$/, ''), tt('_… (truncated)_')], '\n\n') : t;
}
// Tokens per item (estimate from the load line next to the actual usage of the subchat) and the total.
export const millions = (t) => `${formatNumber(t / 1e6, { maximumFractionDigits: 1 })}M`;
function tokenText(r) {
  const estimate = r.last?.estimate ? tt('estimated ~{m} ({k})', { m: millions(r.last.estimate), k: tt(r.last.kind) }) : r.last ? tt('estimated {k}', { k: tt(r.last.kind) }) : tt('no estimate');
  return tt('{e}, actual {a}{b}', { e: estimate, a: millions(r.actual || 0), b: r.bundled ? tt(' (bundled)') : '' });
}
function tokenTotal(res) {
  const sum = (list, of) => millions(list.reduce((n, r) => n + (of(r) || 0), 0));
  const estimated = res.filter((r) => r.last?.estimate), a = sum(res, (r) => r.actual);
  if (!estimated.length) return tt('**Tokens:** actual {a} in this run; no items with an estimate.', { a });
  const part = estimated.length < res.length ? tt(' (actual for those items {a})', { a: sum(estimated, (r) => r.actual) }) : '';
  return tt('**Tokens:** actual {a} in this run; estimated ~{e} for {n} item(s) with a load line{p}.', { a, e: sum(estimated, (r) => r.last.estimate), n: estimated.length, p: part });
}
// The result of an item as shown: translated as long as it is not cut.
export const ruleOf = (r) => (r.ruleV && r.rule.length <= CUT.result ? r.ruleV : oneLine(r.rule, CUT.result));
// Per item of the plan the status: result of this run, already ticked before the run, or not started.
function overviewLine(run, n, titles, perNumber) {
  const r = perNumber.get(n), p = run.open.find((q) => q.number === n);
  const t = oneLine(mask(withoutNumber(r?.title || titles[n - 1] || p?.text.split('\n')[0] || '')), CUT.overview);
  if (r) {
    const retried = !r.again && currentResults(run.results).some((x) => x.number === n && x.again) ? tt(' · ↻ 2nd attempt') : '';
    return tt('- {i} **Item {n}** ({o}): {r} · {t}{x}', { i: OUTCOMES[r.outcome]?.icon || '❌', n, o: r.notRun ? tl([tt(r.outcome), r.notRun], '; ') : tt(r.outcome), r: ruleOf(r), t: tokenText(r), x: retried });
  }
  if (p?.dropped) return tt('- ⊘ **Item {n}**: dropped from the main chat – {t}', { n, t });
  if (!p) return tt('- ☑️ **Item {n}**: already ticked off before this run – {t}', { n, t });
  const dep = p.deps?.find((d) => perNumber.get(d) && perNumber.get(d).outcome !== 'done');
  return dep ? tt('- ⏸ **Item {n}**: not started, blocked because item {d} did not succeed ({o}) – {t}', { n, d: dep, o: tt(perNumber.get(dep).outcome), t }) : tt('- ⬜ **Item {n}**: not started – {t}', { n, t });
}
// An item with more than one result: the heading says which attempt it is (#898).
const attemptNote = (run, r) => { const all = run.results.filter((x) => x.number === r.number); return all.length > 1 ? tt(' (attempt {k})', { k: all.indexOf(r) + 1 }) : ''; };
// The summary as translation key plus values: the chat keeps the English text (Claude reads it), the page translates it.
export function summary(run, headline) {
  const ready = lastOutcomes(run.results).done.length;
  const perNumber = new Map(currentResults(run.results).map((r) => [r.number, r]));
  let titles = [];
  try { titles = read(run.name).points.map((p) => p.text.split('\n')[0]); } catch { /* plan file gone: only the items of this run */ }
  const overview = [];
  for (let n = 1; n <= Math.max(run.total, titles.length); n++) overview.push(overviewLine(run, n, titles, perNumber));
  const share = [...run.results].sort((a, b) => a.number - b.number).map((r) => tt('### {i} Item {n}{e}: {t}\n\n{a}', { i: OUTCOMES[r.outcome]?.icon || '❌', n: r.number, e: r.rerun ? tt(' (earlier attempt, run again)') : attemptNote(run, r),
    t: oneLine(mask(withoutNumber(r.title)), CUT.overview), a: answerBlock(r.text) }));
  return tt('## Summary of work plan "{w}"\n\n**{h}** {k} of {n} item(s) succeeded in this run.\n\n### Overview\n\n{o}{t}\n\n{a}', { w: run.name, h: headline, k: ready, n: run.total, o: tl(overview, '\n'),
    t: run.results.length ? tl(['\n\n', tokenTotal(run.results)], '') : '', a: share.length ? tl(['---', ...share.flatMap((x, i) => (i ? ['---', x] : [x]))], '\n\n') : tt('_No results from sub-chats yet._') });
}

// The start line of a run in the main chat; o = { parallel (MAX_PARALLEL), remFactor (REM_FACTOR) } of lib/workplan.js.
export function startText(run, o) {
  const how = run.open.some((p) => p.after)
    ? tt('; items that do not wait for each other (Na line) run at the same time, at most {n}', { n: o.parallel })
    : tt('; they run one after the other (no Na lines in the plan)');
  const rem = run.rem ? tt(' Stop at 2× the estimate is on: an item with a Last estimate stops (■) if it uses more than double ({f}×).', { f: o.remFactor }) : '';
  const un = run.unattended ? tt(' Unattended (Unattended: yes): nothing waits for you; a full context, a permission question, a usage limit, a missing RESULT line and a quiet sub-chat are handled automatically, and a ✗ only skips the items that depend on it.') : '';
  return tt('Work plan "{w}" started: {n} item(s), each in its own sub-chat (small items sometimes together in one sub-chat as long as the context stays below ~80k){h}. Per item one final line comes back here (✓ done, ✗ failed, ■ stopped, ⏸ waiting for you, ⚠ no activity) and at the end always a summary; you can stop with the stop button.{r}{u}',
    { w: run.name, n: run.open.length, h: how, r: rem, u: un });
}
