#!/usr/bin/env node
// #267: pause and resume one running item of a work plan from the main chat. Phase A: a pause on a turn boundary (the
// turn is not judged, no new turn starts, the plan end waits, resume continues, a pause survives in the database and does
// not block a calm restart). Phase B (a fresh process on the same data = a restart): the item is still paused, nothing is
// sent to its sub-chat, the calm restart is not blocked, and a resume then continues it.
// Usage: node bin/test-workplan-pause.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-pause-'));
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
const Sup = await import('../lib/workplan/supervise-sub.js');
const { RESUME_TEXT } = await import('../lib/workplan/pause.js');
const { call, turnListeners, setStatus, state: chatState } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const { busy } = await import('../lib/restart.js');
const sent = [];
W.inject({ send: (sub, text) => { sent.push({ sub, text }); }, notifyHA: () => {} });
W.init(); W.recover();
const SELF = (await import('../lib/config.js')).config.self.name;
const item = (t, na = 'geen') => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: ${SELF}\n`;
const writePlan = (name, items) => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${items.join('')}`);
const messagesOf = (parent) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(parent).map((r) => r.text).join('\n');
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const runOf = (name) => db.prepare('SELECT * FROM workplan_runs WHERE name = ?').get(name);
const slotOf = (name) => JSON.parse(runOf(name).extra).slots[0];
const ids = path.join(process.env.STEWARD_DATA, 'ids.json');
const ctl = (parent, sub, action) => Sup.toolSubControl(parent, { sub, action });
const logOf = (parent) => Sup.actionLog(parent).map((l) => `${l.action}:${l.outcome}`).join(' ');
const turnEnds = (sub, text) => { if (text) keep(sub, 'assistant', text); const s = chatState(sub); s.turn = null; setStatus(sub, 'done'); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };
const busyTurn = (sub) => { const s = chatState(sub); s.turn = new Promise(() => {}); s.p = null; setStatus(sub, 'busy'); };

if (phase === 'a') {
  // 1. pause while a turn runs: pending, then paused at the turn boundary; the final answer is NOT judged
  writePlan('p-two', [item('first'), item('second', '1')]);
  const parent = agent.fresh('all', 'auto', ''); W.start(parent, 'p-two');
  const sub = subOf(parent, 1);
  busyTurn(sub);
  ok((await ctl(parent, sub, 'pause'), /will pause at the end/.test(messagesOf(parent))) && slotOf('p-two').paused === 'pending', '1 pause during a turn: pending (nothing is interrupted)', JSON.stringify(slotOf('p-two').paused));
  ok(/already paused/.test(await ctl(parent, sub, 'pause')), '1 a second pause is refused (409)');
  turnEnds(sub, 'All done.\nRESULT: klaar first');
  await sleep(300);
  ok(slotOf('p-two').paused === 'paused' && !!W.state(parent) && !subOf(parent, 2), '1 at the boundary: paused, the item is not judged as finished, item 2 does not start');
  ok(/⏸ item 1 is paused/.test(messagesOf(parent)), '1 the main chat is told');
  await sleep(1300);
  ok(!sent.some((m) => m.sub === sub) || sent.filter((m) => m.sub === sub).length === 1, '1 no new turn starts while paused (only the start prompt was sent)', String(sent.length));
  ok(runOf('p-two').status === 'waiting' && JSON.parse(runOf('p-two').results).length === 0, '1 the plan waits (not ended, no result yet)', runOf('p-two').status);
  ok(busy(db).filter((b) => b.id === parent).length === 0, '1 a paused item does not block a calm restart', JSON.stringify(busy(db)));
  ok(/pause:done/.test(logOf(parent)), '1 logged in wp_supervisor_log', logOf(parent));
  // resume: the RESULT line was already there, so the item is judged now and the plan continues with item 2
  await ctl(parent, sub, 'resume');
  ok(/resume:done/.test(logOf(parent)), '2 resume is logged');
  await sleep(300);
  ok(JSON.parse(runOf('p-two').results).some((r) => r.number === 1 && r.outcome === 'done') && !!subOf(parent, 2), '2 resume: item 1 is judged and the plan continues with item 2');
  ok(/not paused/.test(await ctl(parent, subOf(parent, 2), 'resume')), '2 resume of an item that is not paused is refused');
  await W.stop(parent);
  // 2. pause of an idle sub-chat is immediate; resume without a RESULT sends one resume message; a pending pause can be cancelled
  writePlan('p-one', [item('only')]);
  const p2 = agent.fresh('all', 'auto', ''); W.start(p2, 'p-one');
  const s2 = subOf(p2, 1);
  await ctl(p2, s2, 'pause');
  ok(slotOf('p-one').paused === 'paused', '3 pause of an idle item is immediate');
  await ctl(p2, s2, 'resume'); await sleep(1500);
  ok(sent.filter((m) => m.sub === s2 && m.text === RESUME_TEXT).length === 1, '3 resume without a RESULT line: one resume message to that sub-chat only', JSON.stringify(sent));
  busyTurn(s2); await ctl(p2, s2, 'pause');
  await ctl(p2, s2, 'resume');
  ok(/cancelled/.test(messagesOf(p2)) && !slotOf('p-one').paused, '4 a pending pause can be cancelled');
  turnEnds(s2, 'RESULT: klaar only'); await sleep(300);
  ok(!W.state(p2), '4 after the cancel the turn is judged normally and the plan ends');
  // 3. a real stop wins over a pending pause
  writePlan('p-stop', [item('stopme')]);
  const p3 = agent.fresh('all', 'auto', ''); W.start(p3, 'p-stop');
  const s3 = subOf(p3, 1);
  busyTurn(s3); await ctl(p3, s3, 'pause'); await W.stop(p3);
  call(turnListeners, s3, { status: 'done', stopped: true, intern: false, full: null }); setStatus(s3, 'done'); chatState(s3).turn = null;
  await sleep(3500);
  ok(!W.state(p3), '5 stop wins over a pause: the run ends');
  // 4. a pause that survives the "restart": one paused item stays in the database
  writePlan('p-keep', [item('kept')]);
  const p4 = agent.fresh('all', 'auto', ''); W.start(p4, 'p-keep');
  const s4 = subOf(p4, 1);
  db.prepare('UPDATE conversations SET sdk_session = ? WHERE id = ?').run('sess-keep', s4);
  await ctl(p4, s4, 'pause');
  fs.writeFileSync(ids, JSON.stringify({ p4, s4 }));
  ok(slotOf('p-keep').paused === 'paused' && busy(db).filter((b) => b.id === p4).length === 0, '6 before the restart: stored as paused, no blocker', JSON.stringify(busy(db)));
} else {
  const { p4, s4 } = JSON.parse(fs.readFileSync(ids, 'utf8'));
  await sleep(300);
  ok(slotOf('p-keep').paused === 'paused', 'B1 the pause is still there after the restart');
  ok(!sent.some((m) => m.sub === s4), 'B1 nothing is sent to the paused sub-chat (no automatic resume)', JSON.stringify(sent));
  ok(/still paused/.test(messagesOf(p4)), 'B1 the main chat is told');
  ok(busy(db).filter((b) => b.id === p4).length === 0, 'B1 a calm restart is not blocked by a paused item', JSON.stringify(busy(db)));
  await ctl(p4, s4, 'resume'); await sleep(1500);
  ok(sent.some((m) => m.sub === s4 && m.text === RESUME_TEXT) && !slotOf('p-keep').paused, 'B2 resume after the restart continues the item');
  await W.stop(p4);
}
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
