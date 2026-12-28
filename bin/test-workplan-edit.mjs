// #268 part 1: change a running work plan from the main chat (lib/workplan/edit.js): add, drop, reorder and rewrite items
// that have not started, under the plan lock and the plan lint. Edit while the plan runs, a concurrent edit gets 409, an
// "After:" cycle or a broken reference is refused, a started item is never touched (unless stopped explicitly), numbers
// never shift, and every attempt is logged in wp_supervisor_log.
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-edit.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';
const tmp = tempData('wp-edit');
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
Object.assign(process.env, { STEWARD_PERMISSION: path.join(tmp, 'p.sock'), STEWARD_WORKPLANS: plans, STEWARD_REPORTS: path.join(tmp, 'reports'),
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
const { parseAfter } = await import('../lib/workplan/edit.js');
const { tickOff } = await import('../lib/workplan/plan.js');
const { default: Fastify } = await import('fastify');
const SELF = config.self.name;

const sent = [];
W.inject({ send: (sub, text) => { sent.push({ sub, text }); }, stop: async () => false, notifyHA: () => {} });
W.init(); W.recover();

const item = (t, na = 'geen') => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: ${SELF}\n`;
const fileOf = (name) => path.join(plans, `${name}.md`);
const writePlan = (name, items) => fs.writeFileSync(fileOf(name), `# Werkplan: ${name}\n\nOnbewaakt: ja\n\n${items.join('')}`);
const addNotes = (name) => fs.appendFileSync(fileOf(name), '\nNotes below the list stay.\n'); // after the start: the lint refuses them
const planText = (name) => fs.readFileSync(fileOf(name), 'utf8');
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const runRow = (parent) => db.prepare('SELECT * FROM workplan_runs WHERE parent = ?').get(parent);
const finish = (sub, text) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };
const tool = (parent, input) => Sup.toolPlanEdit(parent, input);
const hashOf = async (parent) => /hash ([0-9a-f]{64})/.exec(await tool(parent, { op: 'view' }))?.[1];
const log = (parent) => Sup.actionLog(parent, null, 100).map((l) => `${l.action}:${l.outcome.split(':')[0]}`);
const NEW = (t, na) => `${t}\nAfter: ${na}\nLoad: small (~0.1 M) · subchat\nMachines: ${SELF}`;

// ---- parsing of "after" ----
ok(JSON.stringify(parseAfter([3, 2, 3])) === '[2,3]' && JSON.stringify(parseAfter('none')) === '[]' && parseAfter(undefined) === null, 'after: list, "none" and missing');

const alice = makeUser(db, 'alice', 'user'), bob = makeUser(db, 'bob', 'user');
writePlan('ed', [item('1. first'), item('2. second', '1'), item('3. third', '2')]);
const parent = agent.fresh('ask', 'auto', '', { owner: alice.id });
W.start(parent, 'ed');
addNotes('ed');
const sub1 = subOf(parent, 1);
ok(!!sub1 && !subOf(parent, 2), 'item 1 runs, 2 and 3 wait (Na lines)');

// ---- view ----
const view = await tool(parent, { op: 'view' });
ok(/1\. \[running\] first/.test(view) && /2\. \[not started\] second · after 1/.test(view) && !!(await hashOf(parent)), 'view: state per item and the plan hash', view);

// ---- rewrite while the plan runs ----
{
  const before = planText('ed');
  const r = await tool(parent, { op: 'rewrite', point: 2, text: 'second, now with tests\nWrite the tests first.' });
  const t = planText('ed');
  ok(/^Item 2 rewritten/.test(r) && /- \[ \] 2\. second, now with tests\n  Write the tests first\.\n  Na: 1\n  Last: klein/.test(t), 'rewrite of a not-started item while item 1 runs; the control lines are kept', r);
  ok(t.replace(/- \[ \] 2\.[\s\S]*?(?=- \[ \] 3\.)/, '') === before.replace(/- \[ \] 2\.[\s\S]*?(?=- \[ \] 3\.)/, ''), 'rewrite changes only that item');
  ok(JSON.parse(runRow(parent).open).find((p) => p.number === 2).text.startsWith('2. second, now with tests'), 'the running plan follows the file (stored)');
  const refused = await tool(parent, { op: 'rewrite', point: 1, text: 'hijack' });
  ok(/^Refused: Item 1 is running/.test(refused) && planText('ed') === t, 'a running item is never touched', refused);
  ok(/^Refused: .*not an open item/.test(await tool(parent, { op: 'drop', point: 9 })), 'an item that does not exist is refused');
}

// ---- add: appended with the next number, nothing renumbered ----
{
  const r = await tool(parent, { op: 'add', text: NEW('fourth', '1') });
  const t = planText('ed');
  ok(/^Item 4 added/.test(r) && /- \[ \] 3\. third[\s\S]*- \[ \] 4\. fourth\n  After: 1\n  Load: small/.test(t) && /Notes below the list stay\.\n$/.test(t), 'add: appended as item 4 after the last item (indent of the plan), the rest of the file stays', r);
  ok(runRow(parent).open.includes('"number":4') && JSON.parse(runRow(parent).extra).total === 4, 'add: the run knows item 4 (total 4)');
  const r2 = await tool(parent, { op: 'add', text: '5. no lines' });
  ok(/^Refused: Refused, the plan would be wrong: item 5: Missing "After:"/.test(r2) && planText('ed') === t, 'add without the required lines: lint refuses, the file is unchanged', r2);
  ok(/^Refused: .*item 5: "After:" names item 9, which does not exist/.test(await tool(parent, { op: 'add', text: NEW('ghost', '9') })), 'add with a broken After reference is refused');
}

// ---- reorder and the cycle check ----
{
  const r = await tool(parent, { op: 'reorder', point: 3, after: [4] });
  ok(/^Item 3 reordered/.test(r) && /- \[ \] 3\. third\n  Na: 4\n/.test(planText('ed')), 'reorder: the After line of item 3 now names 4 (item numbers unchanged)', r);
  const t = planText('ed');
  const cyc = await tool(parent, { op: 'reorder', point: 4, after: [3] });
  ok(/^Refused: .*"After:" forms a cycle/.test(cyc) && planText('ed') === t, 'reorder that forms an After cycle (3 → 4 → 3) is refused atomically', cyc);
  ok(/^Refused: .*names the item itself/.test(await tool(parent, { op: 'reorder', point: 4, after: [4] })), 'After naming the item itself is refused');
}

// ---- concurrent edits ----
{
  const h = await hashOf(parent);
  const [a, b] = await Promise.all([tool(parent, { op: 'reorder', point: 3, after: [1, 4], expect: h }), tool(parent, { op: 'rewrite', point: 2, text: 'second, now with tests\nWrite the tests first.\nAnd docs.', expect: h })]);
  ok([a, b].filter((x) => /^Item \d (reordered|rewritten)/.test(x)).length === 1 && [a, b].filter((x) => /^Refused: The plan changed since you read it/.test(x)).length === 1, 'two edits with the same expected hash: one wins, the other is refused', `${a} | ${b}`);
  // someone else holds the plan lock (the plan editor, a Gemini review): 409 after the wait
  const lock = path.join(plans, '.ed.md.lock');
  fs.writeFileSync(lock, `${process.pid} ${Date.now()}`);
  const t0 = Date.now();
  const app = Fastify();
  const { routes } = await import('../lib/chat-routes.js');
  routes(app); await app.ready();
  const req = (who, method, url, payload) => app.inject({ method, url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json', origin: 'x' } });
  const locked = await req(alice, 'POST', `/api/conversations/${parent}/workplan/plan/reorder`, { point: 2, after: [1] });
  fs.rmSync(lock, { force: true });
  ok(locked.statusCode === 409 && /being written by something else/.test(locked.json().message) && Date.now() - t0 >= 4000, 'route: plan lock held elsewhere → 409', `${locked.statusCode} ${locked.body}`);
  const got = await req(alice, 'GET', `/api/conversations/${parent}/workplan/plan`);
  ok(got.statusCode === 200 && /^[0-9a-f]{64}$/.test(got.json().hash), 'route GET: view with hash for the owner');
  const stale = await req(alice, 'POST', `/api/conversations/${parent}/workplan/plan/reorder`, { point: 2, after: [1], expect: '0'.repeat(64) });
  ok(stale.statusCode === 409, 'route: a stale expected hash → 409', String(stale.statusCode));
  const fresh = await req(alice, 'POST', `/api/conversations/${parent}/workplan/plan/reorder`, { point: 2, after: [1], expect: got.json().hash });
  ok(fresh.statusCode === 200 && /^[0-9a-f]{64}$/.test(fresh.json().hash), 'route: with the current hash the change goes through and returns the new hash', `${fresh.statusCode} ${fresh.body}`);
  ok((await req(bob, 'POST', `/api/conversations/${parent}/workplan/plan/add`, { text: NEW('evil', 'none') })).statusCode === 403 && !/evil/.test(planText('ed')), 'route: a stranger gets 403, nothing changes');
  ok((await req(alice, 'POST', `/api/conversations/${parent}/workplan/plan/shuffle`, {})).statusCode === 400, 'route: unknown change → 400');
  // the plan file changed outside the run (item count differs): refused, nothing written
  const t = planText('ed');
  fs.writeFileSync(fileOf('ed'), `${t}- [ ] 9. smuggled\n`);
  ok(/^Refused: The plan file has 5 item\(s\), the running plan 4/.test(await tool(parent, { op: 'reorder', point: 2, after: [1] })), 'plan file changed elsewhere (item count) → refused');
  fs.writeFileSync(fileOf('ed'), t);
}

// ---- drop ----
{
  const blocked = await tool(parent, { op: 'drop', point: 4 });
  ok(/^Refused: Item 3 waits for item 4/.test(blocked), 'drop of an item another open item waits for is refused', blocked);
  const r = await tool(parent, { op: 'drop', point: 2 });
  ok(/^Item 2 dropped/.test(r) && /- \[x\] ~~2\. second, now with tests~~ \(dropped from the main chat\)\n  Write the tests first\./.test(planText('ed')), 'drop: the item stays in its place, ticked and struck through (numbers do not shift)', r);
  ok(/^Refused: .*names a dropped item/.test(await tool(parent, { op: 'add', text: NEW('late', '2'), after: [2] })), 'a new After line on a dropped item is refused');
  ok(/^Refused: Item 2 was dropped/.test(await tool(parent, { op: 'rewrite', point: 2, text: 'again' })), 'a dropped item cannot be changed again');
}

// ---- the run carries out the changed plan ----
{
  finish(sub1, 'done\nRESULT: klaar first');
  await sleep(300);
  const sub4 = subOf(parent, 4);
  ok(!!sub4 && !subOf(parent, 2) && !subOf(parent, 3), 'after item 1: the added item 4 starts, dropped item 2 does not, item 3 waits for 4');
  ok(/^Refused: Item 4 is running/.test(await tool(parent, { op: 'reorder', point: 4, after: 'none' })), 'the added item, once started, is not touched');
  finish(sub4, 'RESULT: klaar fourth');
  await sleep(300);
  const sub3 = subOf(parent, 3);
  ok(!!sub3, 'after item 4: item 3 starts (its reordered After line)');
  finish(sub3, 'RESULT: klaar third');
  await sleep(500);
  const end = db.prepare('SELECT text FROM messages WHERE conversation = ?').all(parent).map((m) => m.text).join('\n');
  ok(!W.state(parent) && /⊘ \*\*Item 2\*\*: dropped from the main chat/.test(end), 'the plan ends; the summary shows the dropped item');
  ok(/✎ item 4: added: fourth/.test(end) && /✎ item 2: dropped/.test(end), 'each change is reported in the main chat');
  ok(/- \[x\] 1\. first/.test(planText('ed')) && /- \[x\] 4\. fourth/.test(planText('ed')) && /- \[x\] 3\. third/.test(planText('ed')), 'ticking off still finds the right items after the changes');
  const l = log(parent);
  ok(['plan-rewrite:done', 'plan-rewrite:refused', 'plan-add:done', 'plan-add:refused', 'plan-reorder:done', 'plan-reorder:refused', 'plan-drop:done', 'plan-drop:refused'].every((x) => l.includes(x)), 'every change and refusal is in wp_supervisor_log', l.join(' '));
  const subRow = Sup.actionLog(parent, sub1, 100).map((x) => x.action);
  ok(subRow.includes('plan-rewrite'), 'log per sub-chat: the refused change of running item 1 is logged under its sub-chat', subRow.join(' '));
  { const v = await tool(parent, { op: 'view' }); ok(/^Refused: No work plan runs in this chat/.test(v), 'no run → nothing to change', v); }
}

// ---- a stop ends the chain: the plan can no longer be changed ----
{
  writePlan('st', [item('1. alpha'), item('2. beta')]);
  const p2 = agent.fresh('ask', 'auto', '', { owner: alice.id });
  W.start(p2, 'st');
  const s1 = subOf(p2, 1);
  ok(/^Refused: Item 1 is running/.test(await tool(p2, { op: 'rewrite', point: 1, text: 'alpha v2' })), 'running: refused');
  await Sup.toolSubControl(p2, { sub: s1, action: 'stop' });
  await sleep(300);
  const before = planText('st');
  const r = await tool(p2, { op: 'rewrite', point: 2, text: 'beta v2' });
  ok(/^Refused: The plan is stopping or ending/.test(r) && planText('st') === before, 'after a stop the chain ends: no more changes (item 2 still finishing)', r);
  await W.stop(p2);
}

// ---- #811: a plan that is not UTF-8 is never written back, by an edit or by ticking off ----
{
  writePlan('enc', [item('1. alpha'), item('2. beta')]);
  const p3 = agent.fresh('ask', 'auto', '', { owner: alice.id });
  W.start(p3, 'enc');
  const good = fs.readFileSync(fileOf('enc'));
  for (const [what, extra] of [['latin1', [0x63, 0x61, 0x66, 0xe9]], ['a lone continuation byte', [0x80]], ['a cut off character', [0xe2, 0x82]], ['UTF-16', [0xff, 0xfe, 0x61, 0]]]) {
    const bytes = Buffer.concat([good, Buffer.from(extra), Buffer.from('\n')]);
    fs.writeFileSync(fileOf('enc'), bytes);
    const r = await tool(p3, { op: 'rewrite', point: 2, text: 'beta v2' });
    ok(/^Refused: .*not valid UTF-8/.test(r) && fs.readFileSync(fileOf('enc')).equals(bytes), `#811: edit refused and file whole (${what})`, r);
    let error = '';
    try { tickOff(fileOf('enc'), 1); } catch (e) { error = e.message; }
    ok(/not valid UTF-8/.test(error) && fs.readFileSync(fileOf('enc')).equals(bytes), `#811: tick off refused and file whole (${what})`, error);
  }
  await W.stop(p3);
}

done();
fs.rmSync(tmp, { recursive: true, force: true });
