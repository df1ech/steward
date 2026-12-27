#!/usr/bin/env node
// Audit 1.71b item 9: work plan core B (5) together with the agent stop (6). Phase A: the stop button during Auto
// (a busy turn without a process) in a work plan item, and leaving one item running and one waiting for a usage limit.
// Phase B (a fresh process on the same data = a restart): the running item is resumed, the limit wait is kept and
// does not block a calm restart, the stopped run stays stopped.
// Usage: node bin/test-workplan-stop-restart.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const phase = process.argv[2];
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!phase) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-restart-'));
  const plans = path.join(tmp, 'plans');
  fs.mkdirSync(plans);
  const env = { ...process.env, STEWARD_DATA: tmp, STEWARD_PERMISSION: path.join(tmp, 'p.sock'), STEWARD_WORKPLANS: plans,
    STEWARD_REPORTS: path.join(tmp, 'reports'), STEWARD_MEASUREMENTS: path.join(tmp, 'measurements.csv'), STEWARD_WORKPLAN_PARALLEL: '1' };
  let fail = 0;
  for (const p of ['a', 'b']) {
    const r = spawnSync(process.execPath, [self, p], { env, encoding: 'utf8', timeout: 60_000 });
    process.stdout.write(r.stdout || ''); if (r.stderr) process.stderr.write(r.stderr.split('\n').slice(-10).join('\n'));
    const m = /(\d+) ok, (\d+) failed/.exec(r.stdout || '');
    if (r.status !== 0 || !m) fail++;
    if (m) { good += +m[1]; bad += +m[2]; }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${good} ok, ${bad + (fail && !bad ? 1 : 0)} failed`);
  process.exit(fail || bad ? 1 : 0);
}

const plans = process.env.STEWARD_WORKPLANS;
const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { call, turnListeners, setStatus, state: chatState } = await import('../lib/agent/state.js');
const { busy } = await import('../lib/restart.js');
const sent = [];
W.inject({ send: (sub, text) => { sent.push({ sub, text }); }, notifyHA: () => {} }); // the real agent.stop
W.init(); W.recover();
const item = (t) => `- [ ] ${t}\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n`;
const writePlan = (name, items) => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${items.map(item).join('')}`);
const read = (name) => fs.readFileSync(path.join(plans, `${name}.md`), 'utf8');
const messagesOf = (parent) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(parent).map((r) => r.text).join('\n');
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const runOf = (name) => db.prepare('SELECT * FROM workplan_runs WHERE name = ?').get(name);
const ids = path.join(process.env.STEWARD_DATA, 'ids.json');

if (phase === 'a') {
  // 1. stop during Auto in a work plan item
  writePlan('p-auto', ['auto item']);
  const parent = agent.fresh('all', 'auto', ''); W.start(parent, 'p-auto');
  const sub = subOf(parent, 1);
  const s = chatState(sub);
  s.turn = new Promise(() => {}); s.queue = [{ text: 'follow-up' }]; s.p = null;
  setStatus(sub, 'busy', 'choosing');
  await W.stop(parent);
  ok(s.earlyStop === true && s.queue.length === 0, 'A1 stop during Auto: earlyStop set, queue emptied');
  await sleep(3500);
  ok(!!W.state(parent) && /\[ \] auto item/.test(read('p-auto')) && !/⏹ Item 1/.test(messagesOf(parent)), 'A1 still busy (Auto): not reported as stopped yet');
  s.turn = null; setStatus(sub, 'done');
  call(turnListeners, sub, { status: 'done', stopped: true, intern: false, full: null });
  await sleep(3500);
  ok(/⏹ Item 1/.test(messagesOf(parent)) && !W.state(parent), 'A1 once the turn has ended: reported as stopped, run ended', messagesOf(parent).slice(-100));
  ok(/\[ \] auto item/.test(read('p-auto')), 'A1 a stopped item is not ticked off');
  // 2. one item running, one waiting for the usage limit; then "Steward stops" (the process exits)
  writePlan('p-run', ['running item']); writePlan('p-lim', ['limit item']);
  const pRun = agent.fresh('all', 'auto', ''); W.start(pRun, 'p-run');
  const pLim = agent.fresh('all', 'auto', ''); W.start(pLim, 'p-lim');
  const subRun = subOf(pRun, 1), subLim = subOf(pLim, 1);
  ok(!!subRun && !!subLim, 'A2 both items started');
  db.prepare('UPDATE conversations SET sdk_session = ? WHERE id = ?').run('sess-run', subRun);
  const r = runOf('p-lim'); const x = JSON.parse(r.extra);
  x.slots[0].limitUntil = Date.now() + 3_600_000; x.slots[0].limitCount = 1;
  db.prepare('UPDATE workplan_runs SET extra = ? WHERE parent = ?').run(JSON.stringify(x), pLim);
  fs.writeFileSync(ids, JSON.stringify({ pRun, pLim, subRun, subLim, pAuto: parent }));
  ok(busy(db).length === 1, 'A2 before the restart: the running item blocks a calm restart, the limit wait does not', JSON.stringify(busy(db)));
} else {
  const { pRun, pLim, subRun, subLim, pAuto } = JSON.parse(fs.readFileSync(ids, 'utf8'));
  ok(sent.some((m) => m.sub === subRun && /Steward was restarted during this item/.test(m.text)), 'B1 the running item is resumed in its sub-chat');
  ok(/item 1 is resumed/.test(messagesOf(pRun)), 'B1 the main chat is told');
  ok(!sent.some((m) => m.sub === subLim && /restarted during this item/.test(m.text)), 'B2 the limit item is not resumed before the limit resets');
  ok(/still waiting for the usage limit/.test(messagesOf(pLim)), 'B2 the main chat is told it still waits for the limit');
  ok(!!W.state(pLim) && !!W.state(pRun), 'B2 both runs are still running after the restart');
  const ex = JSON.parse(runOf('p-lim').extra);
  ok(ex.slots[0]?.limitUntil > Date.now(), 'B2 the limit wait is kept');
  const blockers = busy(db).map((b) => b.reason).join(' | ');
  ok(!/p-lim/.test(blockers) && /p-run/.test(blockers), 'B2 after the restart: the limit wait does not block a calm restart, the resumed item does', blockers);
  ok(!W.state(pAuto) && runOf('p-auto')?.status !== 'running', 'B3 the stopped run stays stopped', runOf('p-auto')?.status);
  await W.stop(pRun); await W.stop(pLim);
}
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
