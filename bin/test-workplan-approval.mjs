// #923: model and effort of a work plan item are auto by default; only a "Model:"/"Effort:" line marked "(approved)" or a
// choice in the start popup forces something. The "done when" list of the ticket as a table, for a start without the popup
// (unattended), a start from the popup and the retry after a failed item.
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-approval.mjs
import { planRun, sleep } from './fixtures/plan-run.mjs';

const { ok, done, W, rowOf, item, writePlan, start, subOf, finish, db, planText } = await planRun('wp-approval', { parallel: 16 });
const { parsePlan } = await import('../lib/workplan/plan.js');
const auto = await import('../lib/auto.js');
const F = await import('../lib/workplan/force.js');
const { currentOf } = await import('../lib/model-catalog.js');
const OPUS = currentOf('opus'), SONNET = currentOf('sonnet'), FABLE = currentOf('fable'), HAIKU = currentOf('haiku');
const j = JSON.stringify;
const choiceOf = (sub) => JSON.parse(db.prepare('SELECT switches FROM conversations WHERE id = ?').get(sub).switches).workplanChoice;
const picked = (k) => ({ model: k.model, effort: k.effort, forced: !!k.forced });
const AUTO = { model: SONNET, effort: 'low', forced: false }; // what auto takes for these small items
const f = (model, effort) => ({ model, effort });
/** @typedef {{ model: string, effort: string, forced?: boolean }} Run */

// [name, item lines, force of the plan, proposal, what runs without the popup]
/** @type {[string, string, object | null, object | null, Run][]} */
const TABLE = [
  ['no lines', '', null, null, AUTO],
  ['not approved', '  Model: opus high - rewrite\n', null, f(OPUS, 'high'), AUTO],
  ['old line without a mark', '  Model: fable xhigh - security audit\n', null, f(FABLE, 'xhigh'), AUTO],
  ['old Effort line', '  Effort: max\n', null, f('', 'max'), AUTO],
  ['mark after the dash approves nothing', '  Model: opus high - not (approved) yet\n', null, f(OPUS, 'high'), AUTO],
  ['approved', '  Model: opus high (approved) - rewrite\n', f(OPUS, 'high'), null, { model: OPUS, effort: 'high', forced: true }],
  ['approved without effort', '  Model: fable (approved)\n', f(FABLE, ''), null, { model: FABLE, effort: 'medium', forced: true }],
  ['approved Effort line', '  Effort: high (Approved) - deep\n', f('', 'high'), null, { model: SONNET, effort: 'high', forced: true }],
  ['approved model, proposed effort', '  Model: opus (approved)\n  Effort: max\n', f(OPUS, ''), f('', 'max'), { model: OPUS, effort: 'medium', forced: true }],
  ['proposed model, approved effort', '  Model: fable\n  Effort: high (approved)\n', f('', 'high'), f(FABLE, ''), { model: SONNET, effort: 'high', forced: true }],
];
const title = (i) => `${i + 1}. small change ${i + 1}`;
const items = () => TABLE.map(([, extra], i) => item(title(i), 'geen', { extra }));

writePlan('table', items(), 'Onbewaakt: ja\n\n');
const parsed = parsePlan(planText('table')).points;
const popupWant = [];
{
  const parent = start('table'); // no popup: an unattended start
  for (const [i, [name, , force, proposal, runs]] of TABLE.entries()) {
    const p = parsed[i];
    ok(j(p.force && f(p.force.model, p.force.effort)) === j(force) && j(p.proposal && f(p.proposal.model, p.proposal.effort)) === j(proposal), `${name}: popup prefill and proposal`, j([p.force, p.proposal]));
    const sub = subOf(parent, i + 1);
    ok(sub && j(picked(choiceOf(sub))) === j(runs), `${name}: unattended start runs ${runs.forced ? 'the approved choice' : 'on auto'}`, sub && j(choiceOf(sub)));
    popupWant.push(p);
  }
  ok(rowOf(parent).status === 'running', 'a plan with old lines starts');
  await W.stop(parent);
}
// A choice in the popup always wins, also back to auto.
{
  writePlan('popup', items());
  const models = Object.fromEntries(TABLE.map((_, i) => [i + 1, i % 2 ? { model: '', effort: '' } : { model: HAIKU, effort: 'high' }]));
  const parent = start('popup', { models });
  for (const [i, [name]] of TABLE.entries()) {
    const k = choiceOf(subOf(parent, i + 1));
    const want = i % 2 ? AUTO : { model: HAIKU, effort: 'high', forced: true };
    ok(j(picked(k)) === j(want), `${name}: popup choice ${i % 2 ? 'auto' : 'Haiku high'} wins`, j(k));
  }
  await W.stop(parent);
}
// A failed item is retried one step higher, as before: from auto and from an approved choice, also at the end of the run.
{
  writePlan('retry', [item('1. small change a', 'geen', { extra: '  Model: fable max - not approved\n' }), item('2. small change b', 'geen', { extra: '  Model: sonnet xhigh (approved)\n' })], 'Onbewaakt: ja\nOpnieuw bij einde: ja\n\n');
  const parent = start('retry');
  const seen = /** @type {Record<number, Run[]>} */ ({ 1: [], 2: [] });
  for (let round = 0; round < 6; round++) {
    for (const n of [1, 2]) {
      const sub = subOf(parent, n);
      if (!sub) continue;
      const k = choiceOf(sub);
      if (j(seen[n].at(-1)) !== j(picked(k))) seen[n].push(picked(k));
      finish(sub, 'RESULT: FAILED broken');
      await sleep(20);
    }
  }
  const up = auto.escalation(SONNET, null);
  ok(j(seen[1][0]) === j(AUTO) && seen[1][1]?.model === up.model && seen[1][1]?.effort === up.effort && !seen[1].some((k) => k.model === FABLE), 'retry of a proposal item: auto, then one step higher, never the proposal', j(seen[1]));
  ok(seen[2][0].model === SONNET && seen[2][1]?.model === OPUS && seen[2][1]?.effort === 'xhigh' && seen[2][1].forced, 'retry of an approved item: one step higher, the effort not lower', j(seen[2]));
  await W.stop(parent);
}
// The planning instruction asks before a line goes into the plan.
{
  const { default: fs } = await import('node:fs');
  const prompt = fs.readFileSync(new URL('../lib/agent/prompts.js', import.meta.url), 'utf8');
  ok(/write NO "Model:" and NO "Effort:" line/.test(prompt) && /ask the user for a yes or no/.test(prompt) && /Never write "\(approved\)" without/.test(prompt), 'the plan instruction asks for approval first');
}
ok(F.readForce(['Model: opus (approved)']).force?.model === OPUS && !F.readForce(['Model: opus (approved)']).warnings.length, 'the mark itself gives no warning');
done();
