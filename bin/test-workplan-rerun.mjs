// #268 part 2: change a running work plan from the main chat (lib/workplan/rerun.js via lib/workplan/edit.js):
// run a done or a failed item again (fresh sub-chat, the old report kept under another name, items that already
// started are not touched, items that have not started wait for the re-run), and change the parallel limit while
// the plan runs (running items always finish). Same plan lock as part 1: a concurrent change gets 409. Every attempt
// is logged in wp_supervisor_log.
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-rerun.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';
const tmp = tempData('wp-rerun');
const plans = path.join(tmp, 'plans');
const reports = path.join(tmp, 'reports');
fs.mkdirSync(plans);
Object.assign(process.env, { STEWARD_PERMISSION: path.join(tmp, 'p.sock'), STEWARD_WORKPLANS: plans, STEWARD_REPORTS: reports,
  STEWARD_MEASUREMENTS: path.join(tmp, 'metingen.csv'), STEWARD_WORKPLAN_PARALLEL: '2' });
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
const { ok, done } = counter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { config } = await import('../lib/config.js');
const { call, turnListeners } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const Sup = await import('../lib/workplan/supervise-sub.js');
const { parseLimit, keepOldReport } = await import('../lib/workplan/rerun.js');
const { default: Fastify } = await import('fastify');
const { lastOutcomes } = await import('../lib/workplan-outcomes.js');
const SELF = config.self.name;

W.inject({ send: () => {}, stop: async () => false, notifyHA: () => {} });
W.init(); W.recover();

const item = (t, na = 'geen') => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: ${SELF}\n`;
const fileOf = (name) => path.join(plans, `${name}.md`);
const writePlan = (name, items, unattended = true) => fs.writeFileSync(fileOf(name), `# Werkplan: ${name}\n\n${unattended ? 'Onbewaakt: ja\n\n' : ''}${items.join('')}\n`);
const planText = (name) => fs.readFileSync(fileOf(name), 'utf8');
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const running = (parent) => (W.state(parent)?.active || []).map((a) => a.point).sort((a, b) => a - b).join(',');
const runRow = (parent) => db.prepare('SELECT * FROM workplan_runs WHERE parent = ?').get(parent);
const finish = (sub, text) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };
const tool = (parent, input) => Sup.toolPlanEdit(parent, input);
const hashOf = async (parent) => /hash ([0-9a-f]{64})/.exec(await tool(parent, { op: 'view' }))?.[1];
const log = (parent) => Sup.actionLog(parent, null, 200).map((l) => `${l.action}:${l.outcome.split(':')[0]}`);
const messages = (parent) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(parent).map((m) => m.text).join('\n');
const writeReport = (name, n, text) => { fs.mkdirSync(path.join(reports, name), { recursive: true }); fs.writeFileSync(path.join(reports, name, `${n}.md`), text); };
// Fail an item until it is final (a ✗ is retried once one step higher, in a new sub-chat).
async function failHard(parent, n) {
  for (let i = 0; i < 4; i++) { const s = subOf(parent, n); if (!s) return; finish(s, 'RESULT: FAILED broken'); await sleep(300); }
}

// ---- parsing ----
ok(parseLimit(3) === 3 && parseLimit('default') === 0 && parseLimit('2') === 2, 'limit: a number or "default"');
for (const bad of [0.5, -1, 'many', 999, '']) { let e = null; try { parseLimit(bad); } catch (x) { e = x; } ok(e?.refusal === 400, `limit ${JSON.stringify(bad)} refused`); }
{
  writeReport('keep', 7, 'first');
  const a = keepOldReport('keep', 7); writeReport('keep', 7, 'second');
  const b = keepOldReport('keep', 7);
  ok(/7\.before-rerun-1\.md$/.test(a) && /7\.before-rerun-2\.md$/.test(b) && fs.readFileSync(a, 'utf8') === 'first' && fs.readFileSync(b, 'utf8') === 'second' && keepOldReport('keep', 7) === null, 'old reports are kept under a new name each time, never overwritten');
}

ok(JSON.stringify(lastOutcomes([{ number: 1, outcome: 'failed', rerun: true }, { number: 2, outcome: 'done', rerun: true }, { number: 2, outcome: 'failed' }])) === '{"done":[],"failed":[2]}', 'lastOutcomes skips attempts before a re-run');
const alice = makeUser(db, 'alice', 'user');
// 1, 2, 3 have no After items; 4 waits for 1; 5 waits for 1 and 4.
writePlan('rr', [item('1. one'), item('2. two'), item('3. three'), item('4. four', '1'), item('5. five', '1, 4')]);
const parent = agent.fresh('ask', 'auto', '', { owner: alice.id });
W.start(parent, 'rr');
ok(running(parent) === '1,2', 'limit 2 (default): items 1 and 2 run, 3 waits', running(parent));
const sub1 = subOf(parent, 1);

// ---- re-run refusals ----
ok(/^Refused: Item 1 is running; stop it first/.test(await tool(parent, { op: 'rerun', point: 1 })), 'a running item cannot run again');
ok(/^Refused: Item 3 has not run in this run yet/.test(await tool(parent, { op: 'rerun', point: 3 })), 'an item that has not run cannot run again');
ok(/^Refused: This change needs "point"/.test(await tool(parent, { op: 'rerun' })), 'rerun without a point is refused');

// ---- limit while the plan runs ----
{
  const r = await tool(parent, { op: 'limit', limit: 1 });
  ok(/^Plan: parallel limit 2 → 1; 2 running item\(s\) finish/.test(r) && running(parent) === '1,2', 'lower the limit while 2 run: nothing running is touched', r);
  ok(JSON.parse(runRow(parent).extra).parallel === 1, 'the limit is stored with the run (survives a restart)');
  ok(/^Refused: "limit" must be a whole number/.test(await tool(parent, { op: 'limit', limit: 99 })), 'a limit above the cap is refused');
  finish(sub1, 'RESULT: klaar one');
  await sleep(300);
  ok(running(parent) === '2', 'item 1 done: with limit 1 and item 2 running, items 3 and 4 do not start', running(parent));
  ok(/- \[x\] 1\. one/.test(planText('rr')), 'item 1 is ticked off');
  const r2 = await tool(parent, { op: 'limit', limit: 3 });
  ok(/^Plan: parallel limit 1 → 3/.test(r2) && running(parent) === '2,3,4', 'raise the limit to 3: items 3 and 4 start at once', `${r2} | ${running(parent)}`);
  ok(/At most 3 item\(s\) at the same time \(set from the main chat; default 2\)/.test(await tool(parent, { op: 'view' })), 'view shows the limit');
}

// ---- re-run of a done item ----
{
  writeReport('rr', 1, 'report of the first attempt');
  const before = planText('rr');
  const r = await tool(parent, { op: 'rerun', point: 1 });
  const t = planText('rr');
  ok(/^Item 1 runs again in a fresh sub-chat .*\(run again \(was done\); old report kept as .*1\.before-rerun-1\.md/.test(r), 'rerun of done item 1 while item 4 (which waited for it) runs', r);
  ok(/- \[ \] 1\. one/.test(t) && t.replace('- [ ] 1. one', '- [x] 1. one') === before, 'the plan file: only the tick of item 1 is undone');
  ok(fs.readFileSync(path.join(reports, 'rr', '1.before-rerun-1.md'), 'utf8') === 'report of the first attempt' && !fs.existsSync(path.join(reports, 'rr', '1.md')), 'the old report is kept under another name');
  ok(running(parent) === '2,3,4' && /1\. \[waiting to run again \(was done\)\] one/.test(await tool(parent, { op: 'view' })), 'item 4 (started) is not touched; item 1 waits for a free place (limit 3)');
  finish(subOf(parent, 4), 'RESULT: klaar four');
  await sleep(300);
  const again1 = subOf(parent, 1);
  ok(!!again1 && again1 !== sub1 && !subOf(parent, 5), 'item 4 done: item 1 runs again in a fresh sub-chat; item 5 waits for the re-run of item 1', running(parent));
}

// ---- re-run of a failed item (unattended: the chain carries on) ----
{
  await failHard(parent, 3);
  ok(!subOf(parent, 3) && W.state(parent), 'item 3 failed for good; the unattended chain carries on');
  writeReport('rr', 3, 'failed report');
  const r = await tool(parent, { op: 'rerun', point: 3 });
  ok(/^Item 3 runs again .*was failed/.test(r), 'rerun of failed item 3', r);
  ok(!(W.state(parent).failed || []).includes(3), 'the step bar and the sidebar no longer count the earlier ✗ of item 3', JSON.stringify(W.state(parent).failed));
  ok(!!subOf(parent, 3) && fs.existsSync(path.join(reports, 'rr', '3.before-rerun-1.md')), 'item 3 runs again at once (a place is free), its old report is kept');
  finish(subOf(parent, 3), 'RESULT: klaar three');
  finish(subOf(parent, 1), 'RESULT: klaar one again');
  await sleep(400);
  ok(!!subOf(parent, 5) && /- \[x\] 1\. one/.test(planText('rr')) && /- \[x\] 3\. three/.test(planText('rr')), 'after the re-runs: item 5 starts, items 1 and 3 are ticked off again', running(parent));
}

// ---- concurrent changes: one wins, the other 409; the lock held elsewhere → 409 ----
{
  const h = await hashOf(parent);
  const [a, b] = await Promise.all([tool(parent, { op: 'rerun', point: 4, expect: h }), tool(parent, { op: 'rerun', point: 4, expect: h })]);
  ok([a, b].filter((x) => /^Item 4 runs again/.test(x)).length === 1 && [a, b].filter((x) => /^Refused: (The plan changed since you read it|Item 4 (has not run|is running))/.test(x)).length === 1, 'two re-runs of the same item at the same time: one wins, the other is refused', `${a} | ${b}`);
  const app = Fastify();
  const { routes } = await import('../lib/chat-routes.js');
  routes(app); await app.ready();
  const req = (method, url, payload) => app.inject({ method, url, payload, headers: { cookie: alice.cookie, 'content-type': 'application/json', origin: 'x' } });
  const lock = path.join(plans, '.rr.md.lock');
  fs.writeFileSync(lock, `${process.pid} ${Date.now()}`);
  const locked = await req('POST', `/api/conversations/${parent}/workplan/plan/limit`, { limit: 2 });
  fs.rmSync(lock, { force: true });
  ok(locked.statusCode === 409 && JSON.parse(runRow(parent).extra).parallel === 3, 'route: limit while the plan lock is held elsewhere → 409, limit unchanged', `${locked.statusCode} ${locked.body}`);
  const stale = await req('POST', `/api/conversations/${parent}/workplan/plan/limit`, { limit: 2, expect: '0'.repeat(64) });
  ok(stale.statusCode === 409, 'route: limit with a stale plan hash → 409');
  const set = await req('POST', `/api/conversations/${parent}/workplan/plan/limit`, { limit: 'default' });
  ok(set.statusCode === 200 && /parallel limit 3 → 2 \(default\)/.test(set.json().message) && JSON.parse(runRow(parent).extra).parallel === 0, 'route: limit back to the default', set.body);
  await app.close();
}

// ---- the plan ends normally; summary and log ----
{
  await sleep(300);
  for (const n of [4, 5, 2]) { const s = subOf(parent, n); if (s) { finish(s, `RESULT: klaar ${n}`); await sleep(300); } }
  for (const n of [5, 4]) { const s = subOf(parent, n); if (s) { finish(s, `RESULT: klaar ${n}`); await sleep(300); } }
  await sleep(300);
  const end = messages(parent);
  ok(!W.state(parent), 'the plan ends', running(parent));
  ok(/Item 3 \(earlier attempt, run again\)/.test(end) && /Item 1 \(earlier attempt, run again\)/.test(end) && !/stopped|item 3 failed;/.test(end.split('## Summary').pop().split('\n')[2] || ''), 'the summary keeps the earlier attempts, marked as such');
  ok(/succeeded in this run/.test(end) && !/finished with errors|failed: item 3/.test(end.split('## Summary').pop().slice(0, 300)), 'a re-run that succeeded leaves no failure in the headline', end.split('## Summary').pop().slice(0, 300));
  ok(/✎ item 1: run again \(was done\)/.test(end) && /✎ plan: parallel limit 1 → 3/.test(end), 'each change is reported in the main chat');
  const l = log(parent);
  ok(['plan-rerun:done', 'plan-rerun:refused', 'plan-limit:done', 'plan-limit:refused'].every((x) => l.includes(x)), 'every re-run, limit change and refusal is in wp_supervisor_log', l.join(' '));
  ok(Sup.actionLog(parent, sub1, 100).some((x) => x.action === 'plan-rerun' && x.outcome === 'done'), 'log per sub-chat: the re-run of item 1 is logged under its earlier sub-chat');
}

// ---- attended plan: a ✗ ends the chain, a re-run of that item lets it go on ----
{
  writePlan('at', [item('1. alpha'), item('2. beta'), item('3. gamma', '1')], false);
  const p2 = agent.fresh('ask', 'auto', '', { owner: alice.id });
  W.start(p2, 'at');
  const s2 = subOf(p2, 2);
  await failHard(p2, 1);
  ok(!subOf(p2, 1) && !!subOf(p2, 2), 'attended: item 1 failed for good while item 2 still runs (the chain stops)');
  ok(/^Refused: The plan is stopping or ending/.test(await tool(p2, { op: 'rewrite', point: 3, text: 'gamma v2' })), 'the ending chain refuses other changes');
  ok(/^Refused: The plan is stopping or ending/.test(await tool(p2, { op: 'limit', limit: 3 })), 'and a limit change');
  const r = await tool(p2, { op: 'rerun', point: 1 });
  ok(/^Item 1 runs again .*the chain goes on/.test(r) && !!subOf(p2, 1), 're-run of the item that ended the chain: it goes on, item 1 runs again', r);
  finish(subOf(p2, 1), 'RESULT: klaar alpha');
  await sleep(300);
  ok(!!subOf(p2, 3), 'item 3 (waits for 1) starts after the re-run');
  finish(s2, 'RESULT: klaar beta'); finish(subOf(p2, 3), 'RESULT: klaar gamma');
  await sleep(400);
  ok(!W.state(p2) && /- \[x\] 1\. alpha/.test(planText('at')) && /- \[x\] 3\. gamma/.test(planText('at')), 'the attended plan ends with all items done');
}

// ---- an explicit stop is never undone by a re-run ----
{
  writePlan('st', [item('1. a'), item('2. b')]);
  const p3 = agent.fresh('ask', 'auto', '', { owner: alice.id });
  W.start(p3, 'st');
  const s1 = subOf(p3, 1), s2 = subOf(p3, 2);
  finish(s1, 'RESULT: klaar a');
  await sleep(300);
  await W.stop(p3);
  await sleep(200);
  const r = await tool(p3, { op: 'rerun', point: 1 });
  ok(!W.state(p3) || /^Refused: The plan is stopping or ending/.test(r), 'after the stop button no item runs again', r);
  if (W.state(p3)) { finish(s2, 'RESULT: klaar b'); await sleep(300); }
}

done();
fs.rmSync(tmp, { recursive: true, force: true });
