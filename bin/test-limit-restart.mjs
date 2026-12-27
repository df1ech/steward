// What the work plan runner starts near the usage limit and before a restart (#681 #682 #685 #788 #789), and what the status
// page says about a delivery that still waits for its restart (#718). Real runner, simulated chat engine, no CLI.
// Usage: node bin/test-limit-restart.mjs
import fs from 'node:fs';
import { planRun, sleep } from './fixtures/plan-run.mjs';

const t = await planRun('limit-restart', { parallel: 12 });
const { ok, done, db, W, lines, subOf, finish } = t;
const H = 3_600_000, M = 1e6;
const { LIMIT_TEXT, WEEKLY_TEXT } = await import('../lib/workplan/unattended.js');
const { createSchedule } = await import('../lib/workplan/schedule.js');
const { createSessionWait } = await import('../lib/workplan/session-wait.js');

// Session at `util`, 100 M tokens in a whole session.
function session(util) {
  db.exec('DELETE FROM limit_measurements');
  const now = Date.now(), add = (time, u, reset, tokens) => db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,?,?)').run(time, 'five_hour', u, reset, tokens, 'usage');
  for (let i = 0; i <= 3; i++) add(now - 10 * H + i * H, i * 0.2, now - 5 * H, i * 20 * M);
  add(now, util, now + 2 * H, 60 * M);
}
const sized = (n, m, after = 'geen') => `- [ ] job ${n}\n  Na: ${after}\n  Last: groot (~${m} M) · subchat\n  Machines: ${t.SELF}\n`;
const active = (parent) => (W.state(parent)?.active || []).map((a) => a.point);
const run = (name, sizes) => { t.writePlan(name, sizes.map((m, i) => sized(i + 1, m))); return t.start(name); };
const said = (parent, re) => lines(parent).filter((l) => re.test(l.text)).length;
const stop = async (parent) => { await W.stop(parent); await sleep(20); };

// #681: running items count. [session now, sizes in M, items that start]
for (const [name, util, sizes, start] of /** @type {[string, number, number[], number][]} */ ([
  ['ten that fit alone but not together', 0.10, Array(10).fill(20), 4],
  ['all fit together', 0.10, [20, 20, 20], 3],
  ['one large and small ones', 0.50, [40, 20, 3], 2],
  ['tiny items are not held', 0.50, [0.1, 0.1, 0.1], 3],
])) {
  session(util);
  const parent = run(`p-${start}-${sizes.length}-${Math.round(util * 100)}`, sizes);
  ok(active(parent).length === start, `#681 ${name}: ${start} start`, JSON.stringify(active(parent)));
  await stop(parent);
}
{
  session(0.50);
  const parent = run('p-room', [30, 30]);
  ok(active(parent).join() === '1' && said(parent, /running items are expected to fill/) === 1, '#681 the second waits and says why', JSON.stringify(lines(parent).map((l) => l.text)));
  finish(subOf(parent, 1), 'RESULT: done one');
  await sleep(50);
  ok(active(parent).join() === '2', '#681 after the first one the next starts', JSON.stringify(active(parent)));
  await stop(parent);
}
{ // a second plan counts the running items of the first
  session(0.50);
  const a = run('p-a', [30]), b = run('p-b', [30]);
  ok(active(a).join() === '1' && !active(b).length && W.state(b), '#681 another plan waits, and is not ended as stuck', JSON.stringify([active(a), active(b)]));
  await stop(a); await stop(b);
}
// #789: an item that is too large does not hold back the smaller ones behind it.
for (const [name, sizes, start] of [['large first', [60, 0.1], '2'], ['large in the middle', [5, 60, 5], '1,3'], ['two large first', [60, 70, 1, 2], '3,4']]) {
  session(0.50);
  const parent = run(`p-large-${sizes.length}`, sizes);
  ok(active(parent).join() === start, `#789 ${name}: items ${start} start`, JSON.stringify(active(parent)));
  await stop(parent);
}
// #788: "one item at a time" (session 0.65) holds over all plans, and the note names no item that does not start.
{
  session(0.65);
  t.sent.length = 0;
  const a = run('s-a', [1, 1, 1]);
  await sleep(30);
  ok(active(a).join() === '1' && !t.sent.some((s) => /Items running at the same time/.test(s.text)), '#788 one item starts, without a note about others', JSON.stringify(active(a)));
  const b = run('s-b', [1]);
  ok(!active(b).length && W.state(b) && said(b, /one item at a time/) === 1, '#788 a second plan waits for it', JSON.stringify(lines(b).map((l) => l.text)));
  await stop(a); await stop(b);
}
// #682: nothing new starts while an item waits for its restart, in no plan.
{
  session(0.10);
  t.writePlan('r-a', [sized(1, 1), sized(2, 1, '1'), sized(3, 1)]);
  const a = t.start('r-a');
  finish(subOf(a, 1), 'Delivered.\nWAIT: restart');
  finish(subOf(a, 3), 'RESULT: done three');
  await sleep(50);
  ok(active(a).join() === '1', '#682 item 1 waits for the restart', JSON.stringify(active(a)));
  const b = run('r-b', [1, 1]);
  ok(!active(b).length && W.state(b) && said(b, /planned restart of Steward comes first/) === 1, '#682 another plan starts nothing', JSON.stringify([active(b), lines(b).map((l) => l.text)]));
  const { busy } = await import('../lib/restart.js');
  ok(!busy(db).some((x) => x.id === b), '#682 the waiting plan does not block the restart', JSON.stringify(busy(db)));
  await stop(a); await stop(b);
}
{ // the wait ends by itself (verdict.js gave up on the restart, or another plan finished): looked at again, said once
  session(0.10);
  const other = { name: 'x', slots: [{ current: 1, wait: 'restart' }], open: [] };
  const mine = { parent: 'm', name: 'y', open: [{ number: 1, deps: [], text: '1. a', last: { kind: 'small', route: 'subchat' } }], startedPoints: [], slots: [], total: 1, results: [] };
  const runs = new Map([['o', other], ['m', mine]]), notes = [], started = [];
  const h = { runs, keepRun: () => {}, sendState: () => {}, end: () => notes.push('end') };
  let distribute;
  const wait = createSessionWait({ report: (_p, text) => notes.push(text), retryMs: 15, wake: () => distribute('m') });
  ({ distribute } = createSchedule(h, { supervise: () => {}, unattended: () => false, failedNumbers: () => [], skippedNumbers: () => [], retryAtEnd: () => false, retryOptions: () => ({}), mayBundle: () => false, bundle: () => {}, newPoint: (r, p) => { started.push(p.number); r.slots.push({ current: p.number }); }, sessionWait: wait.sessionWait }));
  distribute('m');
  await sleep(80);
  ok(!started.length && notes.length === 1, '#682 held: still waiting after several looks, one message', String(notes.length));
  other.slots = [];
  await sleep(80);
  ok(started.join() === '1' && !mine.sessionWait, '#682 starts by itself once nothing waits for a restart', started.join());
}
// #685: the limit sentences of the CLI. [text, is a limit, weekly]
for (const [text, limit, weekly = false] of /** @type {[string, boolean, boolean?][]} */ ([
  ["You've hit your session limit · resets 8pm", true], ["You've reached your weekly limit", true, true], ["You've reached your Fable limit for this week", true, true],
  ["You've hit your Opus limit", true, true], ["You've reached your Sonnet weekly limit", true, true], ["You've hit your Claude Opus 4.1 limit", true, true],
  ["You've reached your Haiku limit", true, true], ['Claude usage limit reached', true], ["You're out of extra usage", true],
  ["You're out of usage credits", false], ['The request hit the rate of the API', false], ['You reached your goal: the opus limit test passes', false],
])) ok(LIMIT_TEXT.test(text) === limit && (!limit || WEEKLY_TEXT.test(text) === weekly), `#685 ${limit ? (weekly ? 'weekly' : 'limit') : 'no limit'}: ${text}`);
// #718: the status page shows a delivery that still waits for its restart.
const { appCheck } = await import('../lib/status.js');
for (const [name, running, disk, state] of [['same version', '2.01', '2.01', 'ok'], ['newer on disk', '2.00', '2.01', 'warn'], ['rolled back on disk', '2.01', '2.00', 'warn'], ['VERSION unreadable', '2.01', '', 'ok']]) {
  const c = appCheck(running, disk, 5);
  ok(c.state === state && (state === 'ok' || (JSON.stringify(c.w).includes(`"v":"${running}","d":"${disk}"`))), `#718 ${name}: ${state}`, JSON.stringify(c));
}
ok(/cfg STEWARD_LEVER_CALM_MAX 43200\)/.test(fs.readFileSync(new URL('../deploy/steward-lever', import.meta.url), 'utf8')), '#718 the delivery waits 12 hours for a calm moment');
done();
