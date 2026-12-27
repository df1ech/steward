// Speed of the Gemini code review (#215): every phase, part and triage batch is timed in the review JSON (numbers
// only); the local pre-scans run scan_parallel at a time and name the refused files of every part; the Gemini calls
// never overlap (the runner's agy lock); triage of a part starts while Gemini reviews the next one, at most
// triage_parallel batches at once and the first alone; the defaults (triage at medium effort).
// Usage: node bin/test-code-review-speed.mjs   (throwaway data and project folder, fake wrapper/scrubber/Claude)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';
import { codeReviewFakes } from './fixtures/code-review-fakes.mjs';
const tmp = tempData('code-review-speed');
const { ok, done } = counter();
const { W_QUEUE, W_CALLS, S_MODE, C_QUEUE, TIMES, S_SLEEP, wrapper, scrub, claude, queue, lines, reset } = codeReviewFakes(tmp);

const G = path.join(tmp, 'proj');
for (let i = 1; i <= 4; i++) {
  fs.mkdirSync(path.join(G, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(G, 'lib', `f${i}.js`), Array.from({ length: 8 }, (_, k) => `export const f${i}_${k + 1} = ${k + 1};`).join('\n') + '\n');
}
const cr = await import('../lib/code-review.js');
const { config } = await import('../lib/config.js');
const PROJECTS = { proj: { label: 'Proj', enabled: true, path: G, source: 'git', forgejo_repo: null, exclude: [], extensions: [] } };
const base = { command: wrapper, scrub_command: scrub, claude_bin: claude, data_dir: path.join(tmp, 'cr-data'), project: PROJECTS,
  reviews_per_day: 100, review_timeout: 20, claude_timeout: 20, call_bytes: 400 };
cr.inject(base);
cr.setConsent('proj', true, 'boss');
const run = async () => {
  const scope = { kind: 'path', path: '' };
  const { id } = await cr.start('proj', scope, 'boss', (await cr.preview('proj', scope)).digest);
  ok(await cr.settle(20_000), 'the review ended in time');
  return cr.review('proj', id);
};
const spans = (k) => lines(TIMES).filter((x) => x.k === k);
const maxAtOnce = (list) => Math.max(0, ...list.map((a) => list.filter((b) => b.s < a.e && a.s < b.e).length));
const isMs = (v) => Number.isInteger(v) && v >= 0;

ok(config.code_review.claude_effort === 'medium' && config.code_review.scan_parallel === 3 && config.code_review.triage_parallel === 2,
  'config: triage at medium effort, 3 pre-scans and 2 triage batches at once', JSON.stringify([config.code_review.claude_effort, config.code_review.scan_parallel, config.code_review.triage_parallel]));

reset();
let r = await run();
const multi = r.parts.map((p) => p.files);
ok(multi.length >= 3, 'enough parts for the parallel tests', String(multi.length));

// ---------- the time per phase, per part and per triage batch ----------
reset(); queue(W_QUEUE, [{ findings: [{ file: multi[0][0], line: 1, title: 'From part 1' }] }, { exit: 4 }]);
r = await run();
ok(r.result === 'partial' && r.timing && ['select_ms', 'scan_ms', 'review_ms', 'triage_ms', 'total_ms'].every((k) => isMs(r.timing[k])) && r.timing.total_ms === r.ended - r.started
  && r.parts.every((p) => isMs(p.scan_ms)) && isMs(r.parts[0].gemini_ms) && isMs(r.parts[0].gemini_at_ms) && isMs(r.parts[1].gemini_ms) && r.parts.slice(2).every((p) => p.gemini_ms === undefined)
  && r.triage_batches.length === 1 && r.triage_batches[0].findings === 1 && isMs(r.triage_batches[0].ms) && isMs(r.triage_batches[0].at_ms) && r.triage_batches[0].tokens === 550 && r.triage_batches[0].ok === true
  && r.triage_config.effort === config.code_review.claude_effort && r.triage_config.batch === 10
  && Object.values(r.timing).concat(r.triage_batches.flatMap(Object.values)).every((v) => typeof v === 'number' || typeof v === 'boolean'),
  'the review JSON records the time per phase, per part (scan, Gemini) and per triage batch, numbers only', JSON.stringify({ timing: r.timing, batches: r.triage_batches }));

// ---------- the app side in parallel, the Gemini calls one after the other ----------
cr.inject({ ...base, scan_parallel: 2 });
reset(); fs.writeFileSync(S_SLEEP, '400');
queue(W_QUEUE, [{ findings: [{ file: multi[0][0], line: 1, title: 'P1' }] }, { sleep: 1500, findings: [{ file: multi[1][0], line: 1, title: 'P2' }] }, { sleep: 800, findings: [] }]);
r = await run();
const sc = spans('scan'), gm = spans('gemini'), tr = spans('triage');
ok(sc.length === multi.length && maxAtOnce(sc) === 2 && Math.max(...sc.map((x) => x.e)) <= Math.min(...gm.map((x) => x.s)) && r.timing.scan_ms < r.parts.reduce((a, p) => a + p.scan_ms, 0),
  'the local pre-scans run scan_parallel at a time, all before the first Gemini call', JSON.stringify({ atOnce: maxAtOnce(sc), scan: r.timing.scan_ms }));
ok(gm.length === multi.length && maxAtOnce(gm) === 1, 'the Gemini calls never overlap (one after the other, as the runner lock wants)', String(maxAtOnce(gm)));
const p2end = r.parts[1].gemini_at_ms + r.parts[1].gemini_ms;
ok(r.result === 'done' && tr.length === 2 && tr[0].s < gm[1].e && r.triage_batches[0].at_ms < p2end && r.findings.every((f) => f.triage?.verdict === 'confirmed') && isMs(r.timing.triage_tail_ms),
  'the triage of part 1 runs while Gemini reviews part 2', JSON.stringify({ triage1: r.triage_batches[0], p2end }));
const tEnd = Math.max(...r.triage_batches.map((b) => b.at_ms + b.ms)), tStart = Math.min(...r.triage_batches.map((b) => b.at_ms));
ok(Math.abs(r.timing.triage_ms - (tEnd - tStart)) <= 5, 'triage_ms = first triage start to last triage end (not to the end of the Gemini phase)', JSON.stringify(r.timing));

reset(); fs.writeFileSync(S_MODE, `${multi[0][0]},${multi.at(-1)[0]}`);
r = await run();
ok(r.result === 'refused' && r.refused.join() === [multi[0][0], multi.at(-1)[0]].sort().join() && lines(W_CALLS).length === 0,
  'refusals in two parts: both files named, nothing sent', r.refused.join());

cr.inject({ ...base, call_bytes: 120 * 1024, triage_batch: 1, triage_parallel: 2 });
reset(); queue(W_QUEUE, [{ findings: [1, 2, 3, 4].map((n) => ({ file: 'lib/f1.js', line: n, title: `Q${n}` })) }]);
queue(C_QUEUE, [1, 2, 3, 4].map(() => ({ sleep: 500 })));
r = await run();
const tq = spans('triage').sort((a, b) => a.s - b.s);
ok(tq.length === 4 && maxAtOnce(tq) === 2 && tq[1].s >= tq[0].e && r.findings.every((f) => f.triage?.verdict === 'confirmed') && r.triage_batches.length === 4,
  'triage_parallel: at most 2 batches at once, and the first runs alone (its cost decides about the cap)', JSON.stringify(tq.map((x) => [x.s - tq[0].s, x.e - tq[0].s])));
cr.inject({ ...base, call_bytes: 120 * 1024, triage_batch: 1, triage_parallel: 2, claude_token_cap: 1000 }); // 550 per batch: two calls, as one after the other
reset(); queue(W_QUEUE, [{ findings: [1, 2, 3, 4].map((n) => ({ file: 'lib/f1.js', line: n, title: `Q${n}` })) }]);
r = await run();
ok(spans('triage').length === 2 && r.findings.filter((f) => /token limit/.test(f.triage.reason)).length === 2 && r.triage_batches.filter((b) => b.skipped === 'token-cap').length === 2,
  'in parallel the token cap still holds: no batch starts once the cap is reached', JSON.stringify(r.triage_batches));

done();
