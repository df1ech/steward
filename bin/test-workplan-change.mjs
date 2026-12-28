// Audit 17 (#343, #347, #433, #488, #489, #491, #653): changing a running plan keeps what the change does not name (model,
// effort, check, the choice of the start popup), never shifts a number, never waits for a dropped item; stop + rerun with a
// new text; a plan with an item that failed does not end as done; the start popup's choices belong to the plan it showed.
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-change.mjs
import fs from 'node:fs';
import path from 'node:path';
import { planRun, sleep } from './fixtures/plan-run.mjs';

const { ok, done, W, agent, sent, SELF, plans, planText, item: planItem, writePlan, start, subOf, rowOf, lines, finish, edit, control } = await planRun('wp-change');
const { parsePlan } = await import('../lib/workplan/plan.js');
const { hashText } = await import('../lib/workplan/lock.js');
const { currentOf } = await import('../lib/model-catalog.js');
const item = (title, after, extra) => planItem(title, after, { extra });
const point = (name, n) => parsePlan(planText(name)).points[n - 1];
const inRun = (parent, n) => JSON.parse(rowOf(parent).open).find((p) => p.number === n);
const messages = (parent) => lines(parent).map((m) => m.text).join('\n');
const NEW = (t, na) => `${t}\nAfter: ${na}\nLoad: small (~0.1 M) · subchat\nMachines: ${SELF}`;
async function failHard(parent, n) { for (let i = 0; i < 4; i++) { const s = subOf(parent, n); if (!s) return; finish(s, 'RESULT: FAILED broken'); await sleep(20); } }
const opus = currentOf('opus'), fable = currentOf('fable'), sonnet = currentOf('sonnet');

// ---- #343: rewrite and reorder keep every control line and the popup choice ----
{
  writePlan('keep', [item('1. first'), item('2. second', '1', `  Soort: code\n  Model: opus xhigh (approved) - deep audit\n  Controle: true @${SELF}\n`), item('3. third', '1', '  Effort: high (approved)\n'), item('4. fourth', '1')]);
  const parent = start('keep', { models: { 4: { model: fable, effort: 'max' }, 3: { model: '', effort: '' } } });
  const before = point('keep', 2);
  await edit(parent, { op: 'rewrite', point: 2, text: 'second, renamed' });
  const after = point('keep', 2);
  const strip = (p) => JSON.stringify({ ...p, text: '' });
  ok(after.text.startsWith('2. second, renamed') && strip(before) === strip(after), 'rewrite with only a title: the parsed item is the same, on the title after', strip(after));
  ok(inRun(parent, 2).force?.model === opus && inRun(parent, 2).force.effort === 'xhigh' && inRun(parent, 2).check?.command === 'true', 'the running plan has the model, effort and check too');
  await edit(parent, { op: 'reorder', point: 4, after: [2] });
  ok(inRun(parent, 4).force?.model === fable && inRun(parent, 4).force.effort === 'max' && JSON.stringify(inRun(parent, 4).deps) === '[2]', 'reorder keeps the choice of the start popup', JSON.stringify(inRun(parent, 4).force));
  await edit(parent, { op: 'rewrite', point: 4, text: 'fourth, other words' });
  ok(inRun(parent, 4).force?.model === fable, 'rewrite keeps the choice of the start popup');
  await edit(parent, { op: 'rewrite', point: 3, text: 'third, other words' });
  ok(inRun(parent, 3).force === null && /Effort: high \(approved\)/.test(planText('keep')), 'also a popup choice "auto" over the plan line');
  await edit(parent, { op: 'rewrite', point: 4, text: 'fourth\nModel: sonnet (approved) - cheap' });
  ok(inRun(parent, 4).force?.model === sonnet, 'a model in the new text wins');
  await edit(parent, { op: 'rewrite', point: 2, text: 'second\nEffort: low (approved)' });
  ok(inRun(parent, 2).force?.model === opus && inRun(parent, 2).force.effort === 'low', 'a new Effort line wins over the effort in the kept Model line', JSON.stringify(inRun(parent, 2).force));

  // ---- #347: a checklist line in the text ----
  const t = planText('keep');
  for (const [op, extra] of /** @type {[string, object][]} */ ([['add', {}], ['rewrite', { point: 2 }]])) {
    const r = await edit(parent, { op, ...extra, text: `x\nAfter: none\nLoad: small (~0.1 M) · subchat\nMachines: ${SELF}\n  - [ ] sub step\nAfter: none\nLoad: small (~0.1 M)\nMachines: none` });
    ok(/^Refused: The text holds a checklist line/.test(r) && planText('keep') === t && JSON.parse(rowOf(parent).extra).total === 4, `${op} with an indented "- [ ]" line is refused, nothing shifts`, r);
  }
  ok(/^Item 5 added/.test(await edit(parent, { op: 'add', text: NEW('fifth\n- a plain list line', '4') })), 'a plain list line is fine');

  // ---- #491: After on a dropped item through the text ----
  await edit(parent, { op: 'drop', point: 5 });
  const u = planText('keep');
  for (const [op, extra] of /** @type {[string, object][]} */ ([['add', {}], ['rewrite', { point: 4 }], ['reorder', { point: 4, after: [5] }]])) {
    const r = await edit(parent, { op, ...extra, ...(op === 'reorder' ? {} : { text: NEW('late', '5') }) });
    ok(/^Refused: "after" names a dropped item \(5\)/.test(r) && planText('keep') === u, `${op}: waiting for a dropped item is refused`, r);
  }
}

// ---- #489: stop, rewrite and run again ----
{
  writePlan('again', [item('1. first', 'geen', '  Model: opus high (approved)\n'), item('2. second'), item('3. third', '1')], 'Onbewaakt: ja\n\n');
  const parent = start('again');
  const sub = subOf(parent, 1);
  await control(parent, sub, 'stop');
  ok(/^Refused: The plan is stopping or ending.*rerun \(with "text"/.test(await edit(parent, { op: 'rewrite', point: 1, text: 'x' })), 'rewrite after a stop is refused and names the way');
  const r = await edit(parent, { op: 'rerun', point: 1, text: 'first, better\nDo it this way.' });
  const again = subOf(parent, 1);
  ok(/^Item 1 runs again/.test(r) && again && again !== sub && /- \[ \] 1\. first, better\n {2}Do it this way\.\n {2}Na: geen/.test(planText('again')), 'rerun with text: rewritten and running again', r);
  ok(sent.at(-1).sub === again && sent.at(-1).text.includes('Do it this way.') && inRun(parent, 1).force?.model === opus, 'the new sub-chat gets the new text and the item keeps its model');
  finish(again, 'RESULT: done x'); finish(subOf(parent, 2), 'RESULT: done x'); await sleep(20);
  ok(/- \[x\] 1\. first, better/.test(planText('again')) && !!subOf(parent, 3), 'it is ticked off and the item that waited for it starts');
  ok(/^Refused: The text holds a checklist/.test(await edit(parent, { op: 'rerun', point: 1, text: 'a\n- [ ] b' })) && /- \[x\] 1\./.test(planText('again')), 'a refused text leaves the item as it was');
  finish(subOf(parent, 3), 'RESULT: done x'); await sleep(20);
  ok(rowOf(parent).status === 'done', 'the plan ends as done');
}

// ---- #488: one of two failed items run again ----
for (const both of [false, true]) {
  const name = both ? 'two-both' : 'two-one';
  writePlan(name, [item('1. first'), item('2. second'), item('3. third')]);
  const parent = start(name);
  await failHard(parent, 1); await failHard(parent, 2);
  await edit(parent, { op: 'rerun', point: 1 });
  if (both) ok(/^Item 2 runs again/.test(await edit(parent, { op: 'rerun', point: 2 })), 'the other failed item can run again too');
  finish(subOf(parent, 1), 'RESULT: done x'); if (both) finish(subOf(parent, 2), 'RESULT: done x');
  finish(subOf(parent, 3), 'RESULT: done x'); await sleep(20);
  if (both) ok(rowOf(parent).status === 'done', 'both run again: done');
  else ok(rowOf(parent).status === 'error' && /aborted: item 2 failed/.test(messages(parent)) && !/"two-one" done\./.test(messages(parent)) && /- \[ \] 2\./.test(planText(name)), 'only one run again: the plan ends on the item that failed, not as done', rowOf(parent).status);
}

// ---- #653: the plan ends while a change waits for the lock ----
{
  writePlan('lock', [item('1. first'), item('2. second', '1')]);
  const parent = start('lock'), before = planText('lock');
  const lock = path.join(plans, '.lock.md.lock');
  fs.writeFileSync(lock, `${process.pid} ${Date.now()}`);
  const busy = edit(parent, { op: 'rewrite', point: 2, text: 'changed too late' });
  await sleep(100);
  await W.stop(parent);
  fs.rmSync(lock, { force: true });
  const r = await busy;
  ok(!W.state(parent) && /^Refused: The plan (ended|is stopping)/.test(r) && planText('lock') === before, 'a change that waited while the plan ended is refused, the file stays', r);
}

// ---- #433: the start popup and a plan that changed ----
{
  const { default: Fastify } = await import('fastify');
  const app = Fastify(); W.routes(app, () => ({ user: 1, role: 'admin' })); await app.ready();
  writePlan('popup', [item('1. first'), item('2. second', '1')]);
  const info = (await app.inject({ method: 'GET', url: '/api/workplans/popup' })).json();
  ok(info.hash === hashText(planText('popup')), 'the popup gets the hash of the plan it shows');
  writePlan('popup', [item('1. first', 'geen', '  Model: opus xhigh (approved)\n'), item('2. second', '1')]);
  const go = (payload) => { const id = agent.fresh('all', 'auto', ''); return app.inject({ method: 'POST', url: `/api/conversations/${id}/workplan`, payload: { name: 'popup', ...payload } }).then((r) => ({ r, id })); };
  const late = await go({ expect: info.hash, models: {} });
  ok(late.r.statusCode === 409 && !W.state(late.id), 'start with the hash of the old plan: 409, nothing starts', `${late.r.statusCode} ${late.r.body}`);
  const now = (await app.inject({ method: 'GET', url: '/api/workplans/popup' })).json();
  const good = await go({ expect: now.hash, models: {} });
  ok(good.r.statusCode === 200 && inRun(good.id, 1).force?.model === opus && inRun(good.id, 1).force.effort === 'xhigh', 'no choice sent = the Model line of the plan counts', good.r.body.slice(0, 200));
  await app.close();
}
done();
