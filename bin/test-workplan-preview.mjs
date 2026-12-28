// #1034: the start popup gets per open item what auto chooses, and what would run with another choice, from the same
// function as the runner: the preview equals the choice of the sub-chat that is then really started.
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-preview.mjs
import Fastify from 'fastify';
import { planRun, sleep } from './fixtures/plan-run.mjs';

const { ok, done, W, db, item, writePlan, start, subOf, finish } = await planRun('wp-preview', { parallel: 16 });
const { currentOf } = await import('../lib/model-catalog.js');
const OPUS = currentOf('opus'), SONNET = currentOf('sonnet'), HAIKU = currentOf('haiku');
const j = JSON.stringify;
const choiceOf = (sub) => JSON.parse(db.prepare('SELECT switches FROM conversations WHERE id = ?').get(sub).switches).workplanChoice;
const same = (a, k) => !!a && !!k && a.model === k.model && a.effort === k.effort && a.why === k.why;

const app = Fastify(); W.routes(app, () => ({ user: 1, role: 'admin' })); await app.ready();
const get = async (name) => (await app.inject({ method: 'GET', url: `/api/workplans/${name}` })).json().points;
const preview = (name, body) => app.inject({ method: 'POST', url: `/api/workplans/${name}/preview`, payload: body });

const ITEMS = [
  item('1. ticked'),
  item('2. small change'),
  item('3. check the authentication and passkey security'),
  item('4. grep the logs, read-only'),
  item('5. small change d', 'geen', { extra: '  Model: opus high (approved) - rewrite\n' }),
  item('6. small change e', 'geen', { extra: '  Model: fable max - not approved\n' }),
];
ITEMS[0] = ITEMS[0].replace('- [ ]', '- [x]');
writePlan('pre', ITEMS);
const points = await get('pre');
ok(points[0].ready && !points[0].auto, 'a ticked item gets no choice');
ok(points.slice(1).every((p) => p.auto?.model && p.auto.label && p.auto.why), 'every open item carries model, name, effort and reason', j(points[2].auto));
ok(points[2].auto.model === OPUS && points[2].auto.effort === 'high' && points[3].auto.model === HAIKU, 'the choice follows the item text', j([points[2].auto, points[3].auto]));
ok(points[4].planned?.model === OPUS && points[4].planned.effort === 'high' && points[4].auto.model === SONNET, 'approved line: auto and what runs differ', j(points[4]));
ok(!points[5].planned && points[5].auto.model === SONNET, 'proposal: no planned choice, auto unmoved by it', j(points[5]));
const xhigh = (await preview('pre', { item: 2, model: '', effort: 'xhigh' })).json().runs;
ok(xhigh.model === OPUS && xhigh.effort === 'xhigh', 'effort only xhigh raises to at least Opus', j(xhigh));
const haiku = (await preview('pre', { item: 3, model: HAIKU, effort: '' })).json().runs;
ok(haiku.model === HAIKU, 'model only', j(haiku));
const back = (await preview('pre', { item: 5, model: '', effort: '' })).json().runs;
ok(same(back, points[4].auto), 'back to auto over an approved line = the auto choice', j(back));
ok((await preview('pre', { item: 2, model: 'nope', effort: '' })).statusCode === 400 && (await preview('pre', { item: 99 })).statusCode === 404, 'unknown model or item is refused');

// equal to the runner: without the popup and with choices
{
  const parent = start('pre');
  for (const p of points.slice(1)) {
    const sub = subOf(parent, p.number);
    ok(sub && same(p.planned || p.auto, choiceOf(sub)), `item ${p.number}: preview = choice of the runner`, sub && j([p.planned || p.auto, choiceOf(sub)]));
  }
  await W.stop(parent);
}
{
  writePlan('pre2', ITEMS);
  const parent = start('pre2', { models: { 2: { model: '', effort: 'xhigh' }, 3: { model: HAIKU, effort: '' }, 5: { model: '', effort: '' } } });
  for (const [n, p] of [[2, xhigh], [3, haiku], [5, back]]) ok(same(p, choiceOf(subOf(parent, n))), `item ${n}: overruled preview = choice of the runner`, j([p, choiceOf(subOf(parent, n))]));
  await W.stop(parent);
}
// an earlier failed Sonnet attempt counts in the preview too
{
  writePlan('pre3', [item('1. small change')]);
  const parent = start('pre3');
  const first = subOf(parent, 1);
  db.prepare('UPDATE conversations SET auto_model = ? WHERE id = ?').run(SONNET, first); // the chat engine records it on a real turn
  finish(first, 'RESULT: FAILED broken');
  await sleep(20);
  await W.stop(parent);
  const [p] = await get('pre3');
  ok(p.auto.model === OPUS && /earlier Sonnet attempt failed/.test(p.auto.why), 'earlier failed attempt in the preview', j(p.auto));
}
await app.close();
done();
