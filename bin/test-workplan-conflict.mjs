// #269: conflict handling: a wish that contradicts finished work → proposal with undo info, no steer or plan change until
// the user chose; missing undo info and irreversible actions are named (manual rollback), restart keeps the wait.
// Usage: node bin/test-workplan-conflict.mjs
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-edit.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';
const tmp = tempData('wp-conflict');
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
const finish = (sub, text) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };
const edit = (parent, input) => Sup.toolPlanEdit(parent, input);
const { reportPath } = await import('../lib/workplan/texts.js');
const { rollbackInfo } = await import('../lib/workplan/conflict.js');

// ---- parsing ----
ok(rollbackInfo('x', 'done: moved the config; undo: git revert abc123', '').undo === 'git revert abc123', 'undo part of the RESULT line');
ok(rollbackInfo('x', 'done', 'text\nUndo: restore the backup\n').undo === 'restore the backup', 'Undo line of the report');
ok(rollbackInfo('x', 'done: delivered 1.84 with steward-lever', '').irreversible !== null && rollbackInfo('x', 'done: edited a file', '').irreversible === null, 'irreversible markers');

const alice = makeUser(db, 'alice', 'user');
writePlan('cf', [item('1. build the sorting feature'), item('2. deliver the sorting feature with steward-lever', '1'), item('3. write docs', '2'), item('4. cleanup', '3')]);
const parent = agent.fresh('all', 'auto', '', { owner: alice.id });
W.start(parent, 'cf');
addNotes('cf');
const s1 = subOf(parent, 1);
fs.mkdirSync(path.dirname(reportPath('cf', 1)), { recursive: true });
fs.writeFileSync(reportPath('cf', 1), 'Built the sorting feature.\nUndo: git revert 1a2b3c\n');
finish(s1, 'done\nRESULT: done sorting feature built; undo: git revert 1a2b3c');
await sleep(300);
const s2 = subOf(parent, 2);
ok(!!s2, 'item 2 runs after item 1');
finish(s2, 'ok\nRESULT: done delivered the sorting feature with steward-lever');
await sleep(300);
const s3 = subOf(parent, 3);
ok(!!s3, 'item 3 runs (still running below)');

// ---- no clash: nothing waits ----
{
  const r = await edit(parent, { op: 'conflicts', wish: 'please make the coffee' });
  ok(/^No overlap/.test(r), 'unrelated wish: no proposal', r);
  const r2 = await edit(parent, { op: 'add', text: `fifth\nAfter: none\nLoad: small (~0.1 M) · subchat\nMachines: ${SELF}` });
  ok(/^Item 5 added/.test(r2), 'and nothing is blocked', r2);
}

// ---- clash: proposal, nothing happens until the choice ----
let id;
{
  const before = planText('cf');
  const r = await edit(parent, { op: 'conflicts', wish: 'actually do not build the sorting feature, remove sorting again' });
  id = /proposal ([0-9a-f]{8})/.exec(r)?.[1];
  ok(!!id && /item 1 \[done\][\s\S]*undo: git revert 1a2b3c/.test(r) && !/item 1[^\n]*MANUAL/.test(r), 'done item with undo info: proposal names it and its undo steps', r);
  ok(/item 2 \[done\][^\n]*MANUAL ROLLBACK NEEDED: cannot be undone automatically[^\n]*no undo info/.test(r), 'delivered item (steward-lever, no undo info): manual rollback stated explicitly', r);
  const steer = await Sup.toolSubControl(parent, { sub: s3, action: 'steer', text: 'drop sorting' });
  const rew = await edit(parent, { op: 'rewrite', point: 4, text: 'cleanup without sorting' });
  const drop = await edit(parent, { op: 'drop', point: 4 });
  ok(/^Refused: A conflict proposal/.test(steer) && /^Refused: A conflict proposal/.test(rew) && /^Refused: A conflict proposal/.test(drop), 'steer, rewrite and drop are refused while the proposal waits', steer);
  ok(planText('cf') === before && !sent.some((m) => /drop sorting/.test(m.text)) && !W.state(parent)?.active?.every?.((a) => a.state === 'stopped'), 'no action happened: plan unchanged, nothing sent to the sub-chat');
  ok(/^Item 3|view|Plan/.test(await edit(parent, { op: 'view' })), 'view and reading stay possible');
  ok(/^Refused: .*waits is/.test(await edit(parent, { op: 'confirm', proposal: 'deadbeef', choice: 'continue' })), 'confirm with the wrong id is refused');
  ok(/^Refused: .*"choice" must be/.test(await edit(parent, { op: 'confirm', proposal: id, choice: 'maybe' })) && /^Refused: A conflict/.test(await edit(parent, { op: 'drop', point: 4 })), 'confirm with an invalid choice is refused and the wait stays');
}

// ---- the wait survives a new module state (restart: state is in the log) ----
{
  const rows = Sup.actionLog(parent, null, 50);
  ok(rows.some((l) => l.action === 'conflict' && l.outcome === 'pending'), 'the proposal is logged as pending');
}

// ---- choice → unblocked ----
{
  const r = await edit(parent, { op: 'confirm', proposal: id, choice: 'undo' });
  ok(/chose "undo"[\s\S]*MANUAL ROLLBACK NEEDED/.test(r), 'confirm undo: the main chat is told to roll back by hand where needed', r);
  const rew = await edit(parent, { op: 'rewrite', point: 4, text: 'cleanup without sorting' });
  ok(/^Item 4 rewritten/.test(rew), 'after the choice the plan change goes through', rew);
  ok(/^Refused: No conflict proposal/.test(await edit(parent, { op: 'confirm', proposal: id, choice: 'undo' })), 'a proposal can only be answered once');
  const r2 = await edit(parent, { op: 'conflicts', wish: 'forget the sorting docs idea' });
  const id2 = /proposal ([0-9a-f]{8})/.exec(r2)?.[1];
  await edit(parent, { op: 'confirm', proposal: id2, choice: 'cancel' });
  const st = await Sup.toolSubControl(parent, { sub: s3, action: 'steer', text: 'x' });
  ok(!!id2 && !/conflict proposal/.test(st), 'cancel also ends the wait', st);
  ok(Sup.actionLog(parent, null, 50).some((l) => l.action === 'conflict-confirm' && /choice=undo/.test(l.detail)), 'the choice is logged');
}

// ---- a result without any undo info and a missing report: no crash, manual rollback stated ----
{
  fs.rmSync(reportPath('cf', 1), { force: true });
  const r = await edit(parent, { op: 'conflicts', wish: 'revert the sorting feature', points: [1] });
  ok(/item 1 \[done\][^\n]*undo: git revert 1a2b3c/.test(r), 'undo info still read from the RESULT line without a report file', r);
  const id3 = /proposal ([0-9a-f]{8})/.exec(r)?.[1];
  await edit(parent, { op: 'confirm', proposal: id3, choice: 'continue' });
  ok(/^Refused: conflicts needs "wish"/.test(await edit(parent, { op: 'conflicts' })), 'conflicts without a wish is refused');
}
// no undo info and no irreversible marker: manual rollback still stated, no crash
{
  finish(s3, 'ok\nRESULT: done wrote the docs');
  await sleep(300);
  const r = await edit(parent, { op: 'conflicts', wish: 'the docs are wrong, undo the docs' });
  ok(/item 3 \[done\][^\n]*undo: unknown ⚠ MANUAL ROLLBACK NEEDED: no undo info/.test(r) && !/cannot be undone/.test(r.split('item 3')[1].split('\n')[0]), 'no undo info at all: manual rollback needed, said explicitly', r);
  await edit(parent, { op: 'confirm', proposal: /proposal ([0-9a-f]{8})/.exec(r)?.[1], choice: 'continue' });
}
await W.stop(parent);
done();
