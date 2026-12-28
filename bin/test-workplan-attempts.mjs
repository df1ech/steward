// Counting and model choice over several attempts of a work plan item (#378 #395 #396 #397 #519 #520 #652): retry
// effort, old reports, "Retry at end" while items still wait, re-runs. Throwaway database, simulated chat engine.
// Usage: node bin/test-workplan-attempts.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { planData, counter } from './fixtures/harness.mjs';
const { tmp, plans } = planData('wp-attempts', { parallel: 2 });
const reports = path.join(tmp, 'reports');
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { call, turnListeners } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const { switchesOf, saveSwitches } = await import('../lib/agent/switches.js');
const { note } = await import('../lib/limit.js');
const { read } = await import('../lib/workplans.js');
const Sup = await import('../lib/workplan/supervise-sub.js');

const told = [];
W.inject({ send: () => {}, stop: async () => false, notifyHA: (_title, text) => told.push(text) });
W.init(); W.recover();

const item = (t, na = 'geen') => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n`;
const writePlan = (name, items, header = 'Onbewaakt: ja') => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${header}\n\n${items.join('')}`);
const start = (name) => { const parent = agent.fresh('all', 'auto', ''); W.start(parent, name); return parent; };
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const results = (parent) => JSON.parse(db.prepare('SELECT results FROM workplan_runs WHERE parent = ?').get(parent)?.results || '[]');
const choice = (sub) => switchesOf(sub).workplanChoice;
const ranOn = (sub, model) => db.prepare('UPDATE conversations SET auto_model = ? WHERE id = ?').run(model, sub);
const finish = (sub, text) => { if (!sub) return; keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };
const report = (name, file) => path.join(reports, name, file);
const textOf = (name, file) => (fs.existsSync(report(name, file)) ? fs.readFileSync(report(name, file), 'utf8') : '');
const writeReport = (name, file, text) => { fs.mkdirSync(path.join(reports, name), { recursive: true }); fs.writeFileSync(report(name, file), text); };
const rerun = async (parent, n) => {
  const hash = /hash ([0-9a-f]{64})/.exec(await Sup.toolPlanEdit(parent, { op: 'view' }))?.[1];
  return Sup.toolPlanEdit(parent, { op: 'rerun', point: n, hash });
};
const FAIL = 'RESULT: FAILED broke', DONE = 'RESULT: done fine';

// ---- #378: the retry at the end of an Opus/high item stays high ----
{
  writePlan('high', [item('fix the security hole in the login')], 'Onbewaakt: ja\nRetry at end: yes');
  const parent = start('high');
  const first = subOf(parent, 1);
  ok(choice(first).effort === 'high' && /opus/.test(choice(first).model), '#378 the security item starts on Opus/high', JSON.stringify(choice(first)));
  ranOn(first, choice(first).model);
  finish(first, FAIL);
  const again = subOf(parent, 1);
  ok(!!again && choice(again).effort === 'high', '#378 the retry at the end is not lowered to medium', JSON.stringify(again && choice(again)));
  await W.stop(parent);
}

// ---- #395: a report of an earlier run does not count ----
{
  writeReport('old', '1.md', 'earlier run\nRESULT: done earlier');
  writePlan('old', [item('one')]);
  const parent = start('old');
  const seen = await Sup.toolSubReport(parent, { sub: subOf(parent, 1) });
  ok(!/earlier run/.test(seen), '#395 the report of an earlier run is not shown for a running item', seen);
  ok(textOf('old', '1.before-rerun-1.md').startsWith('earlier run'), '#395 and it is kept under another name');
  finish(subOf(parent, 1), `${Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')}\n${DONE}`);
  ok(/line 39/.test(textOf('old', '1.md')), '#395 a long answer is stored as the new report');
}

// ---- #396: "Retry at end" waits until nothing is left to start ----
{
  writePlan('wait', [item('one'), item('two'), item('three', '2')], 'Onbewaakt: ja\nRetry at end: yes');
  process.env.STEWARD_WORKPLAN_PARALLEL = '2';
  const reset = Date.now() + 3_600_000;
  const parent = start('wait');
  const one = subOf(parent, 1);
  finish(one, FAIL); finish(subOf(parent, 1), FAIL); // final ✗
  note('five_hour', 0.99, reset, 'event'); // item 3 has to wait for the reset
  finish(subOf(parent, 2), DONE);
  const st = JSON.parse(db.prepare('SELECT extra FROM workplan_runs WHERE parent = ?').get(parent).extra);
  ok(st.sessionWait?.number === 3 && !st.retriedAtEnd && !subOf(parent, 1), '#396 no retry at the end while an item waits for the limit', JSON.stringify([st.sessionWait, st.retriedAtEnd]));
  await W.stop(parent);
  db.prepare('DELETE FROM limit_measurements').run();
}

// ---- #397: after a re-run the attempt is counted once, and escalates again ----
{
  writePlan('again', [item('one'), item('two')]);
  const parent = start('again');
  finish(subOf(parent, 1), FAIL);
  finish(subOf(parent, 1), FAIL); // one step higher also failed
  await rerun(parent, 1);
  finish(subOf(parent, 1), FAIL);
  ok(results(parent).filter((r) => !r.rerun && r.again).length === 1 && !!subOf(parent, 1), '#397 a re-run item that fails is escalated again', JSON.stringify(results(parent).map((r) => [r.number, r.outcome, !!r.again, !!r.rerun])));
  finish(subOf(parent, 1), DONE);
  await rerun(parent, 1);
  const panel = read('again.md').points[0];
  ok(panel.state === 'busy', '#397 the re-run item is shown as running', panel.state);
  told.length = 0;
  finish(subOf(parent, 1), DONE);
  ok(W.state(parent)?.ready === 1, '#397 one finished item counts once', String(W.state(parent)?.ready));
  finish(subOf(parent, 2), DONE);
  ok(told.some((t) => /2 of 2 item/.test(t)), '#397 the final message says 2 of 2', told.join(' | '));
}
{ // the panel: an item that waits to run again is open, not failed
  writePlan('panel', [item('one'), item('two'), item('three')]);
  const parent = start('panel');
  finish(subOf(parent, 1), FAIL); finish(subOf(parent, 1), FAIL); // three takes the free place
  await rerun(parent, 1);
  const p = read('panel.md').points[0];
  ok(p.state === 'open' && !p.outcome, '#397 an item waiting to run again is open in the panel', `${p.state} ${p.outcome}`);
  await W.stop(parent);
}

// ---- #520: only a failed Sonnet attempt leads to Opus ----
for (const [name, answer, model, label] of [['ok-before', DONE, 'sonnet', 'a succeeded Sonnet attempt does not count'], ['bad-before', FAIL, 'opus', 'a failed one does']]) {
  writePlan(name, [item('one')]);
  const parent = start(name);
  const sub = subOf(parent, 1);
  ranOn(sub, 'claude-sonnet-5');
  saveSwitches(sub, { ...switchesOf(sub), workplanChoice: { model: 'claude-sonnet-5', effort: 'medium' } });
  finish(sub, answer);
  await W.stop(parent);
  writePlan(name, [item('one')]); // ticked off when it succeeded
  const next = start(name);
  ok(new RegExp(model).test(choice(subOf(next, 1)).model), `#520 ${label}`, JSON.stringify(choice(subOf(next, 1))));
  await W.stop(next);
}

// ---- #652 and the reports of earlier attempts: the old answer names the report where it is now ----
{
  writePlan('ref', [item('one'), item('two')]);
  const parent = start('ref');
  writeReport('ref', '1.md', 'first attempt');
  finish(subOf(parent, 1), `see ${report('ref', '1.md')}\n${DONE}`);
  await rerun(parent, 1);
  const old = results(parent).find((r) => r.number === 1 && r.rerun) || { text: '' };
  ok(old.text.includes(report('ref', '1.before-rerun-1.md')) && !old.text.includes(report('ref', '1.md')), '#652 the old attempt names the renamed report', old.text);
  writeReport('ref', '1.poging1.md', 'kept');
  writeReport('ref', '1.md', 'second attempt');
  finish(subOf(parent, 1), FAIL);
  ok(textOf('ref', '1.poging1.md') === 'kept' && textOf('ref', '1.poging2.md') === 'second attempt', '#397 an earlier attempt report is never overwritten');
  await W.stop(parent);
}

// ---- #519: ahead of the weekly schedule Haiku still moves up to Sonnet ----
{
  note('seven_day', 0.5, Date.now() + 6 * 86_400_000, 'event');
  writePlan('week', [item('zoek en lees de logregels, niets wijzigen')]);
  const parent = start('week');
  const sub = subOf(parent, 1);
  ok(/haiku/.test(choice(sub).model), '#519 the reading item starts on Haiku', JSON.stringify(choice(sub)));
  ranOn(sub, choice(sub).model);
  finish(sub, FAIL);
  const again = subOf(parent, 1);
  ok(!!again && /sonnet/.test(choice(again).model), '#519 and is retried on Sonnet', JSON.stringify(again && choice(again)));
  await W.stop(parent);
}
await done();
