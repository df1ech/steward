// The parts of the runner on their own (#303), each with simulated hooks: lib/workplan/run-store.js, lib/workplan/schedule.js,
// lib/workplan/launch.js, lib/workplan/finish.js and lib/workplan/turns.js. The runner as a whole: test-workplan-core-*.mjs.
// Throwaway database, no CLI. Usage: node bin/test-workplan-parts.mjs
import { planRun, sleep } from './fixtures/plan-run.mjs';

const { ok, done, db } = await planRun('wp-parts');
const { keepRun, loadRun, tokensOf } = await import('../lib/workplan/run-store.js');
const { createSchedule, MAX_PARALLEL } = await import('../lib/workplan/schedule.js');
const { createLaunch } = await import('../lib/workplan/launch.js');
const { createFinish } = await import('../lib/workplan/finish.js');
const { createTurns } = await import('../lib/workplan/turns.js');

const point = (number, deps = [], o = {}) => ({ number, deps, text: `${number}. item`, last: { kind: 'small', route: 'bundel' }, ...o });
const newRun = (open, o = {}) => ({ parent: 'main', name: 'parts', file: '/nowhere/parts.md', context: '', open, startedPoints: [], slots: [], status: 'running', stopped: false, end: null, total: open.length, results: [], reported: {}, started: 1, retry: {}, ...o });
// The hooks of the runner, simulated: what was called stands in calls.
function fakeHooks(run) {
  const calls = [], note = (name) => (...a) => { calls.push([name, ...a]); };
  const agent = { isBusy: () => false, contextOf: () => 0, fullThreshold: () => 1e6, switchesOf: () => ({}), statusOf: () => 'done', lastActivity: () => 0, send: note('send'), emit: () => {}, lastAnswerSince: () => 'RESULT: done x' };
  const h = { agent, runs: new Map([[run.parent, run]]), ofSub: (id) => { const slot = run.slots.find((s) => s.sub === id); return slot ? { run, slot } : {}; },
    report: note('report'), keepRun: note('keepRun'), sendState: () => {}, closePoint: note('closePoint'), assess: note('assess'), distribute: note('distribute'), end: note('end'), sendDelayMs: 5 };
  return { h, agent, calls, called: (name) => calls.filter((c) => c[0] === name) };
}

{ // run-store.js
  const run = newRun([point(1), point(2, [1])], { slots: [{ current: 1, sub: 's', paused: 'paused', pendingText: 'the assignment', wait: null, sendAt: 5 }], startedPoints: [1], sessionWait: { number: 2, reset: 9 }, retry: { 2: { model: 'm' } } });
  keepRun(run);
  const back = loadRun(db.prepare("SELECT * FROM workplan_runs WHERE parent = 'main'").get());
  ok(back.status === 'waiting' && back.slots[0].pendingText === 'the assignment' && back.slots[0].paused === 'paused' && back.sessionWait.reset === 9 && back.retry[2].model === 'm' && back.open[1].deps[0] === 1, 'a run comes back from its row as it was', JSON.stringify(back.slots));
  ok(!('sendAt' in back.slots[0]) && tokensOf('no-such-chat') === 0, 'what only counts in this process is not stored');
}
{ // schedule.js
  const run = newRun([point(1), point(2, [1]), point(3), point(4), point(5), point(6)]), f = fakeHooks(run);
  const started = [], bundled = [];
  const p = { supervise: () => {}, unattended: () => false, failedNumbers: () => [], skippedNumbers: () => [], retryAtEnd: () => false, retryOptions: () => ({}), sessionWait: () => {},
    mayBundle: () => true, newPoint: (r, q) => { started.push(q.number); r.slots.push({ current: q.number, sub: `s${q.number}` }); }, bundle: (r, slot, q) => { bundled.push(q.number); slot.current = q.number; r.slots.push(slot); } };
  const { distribute } = createSchedule(f.h, p);
  distribute('main');
  ok(MAX_PARALLEL === 3 && started.join() === '1,3,4', 'items whose After items are done start, up to the limit', started.join());
  const free = run.slots.shift();
  run.results.push({ number: 1, outcome: 'done' });
  distribute('main', free);
  ok(bundled.join() === '2' && started.length === 3, 'a freed subchat gets the next small item', bundled.join());
  run.slots = []; run.stopped = true; distribute('main');
  ok(f.called('end')[0]?.[2] === 'stopped', 'a stopped run ends when nothing runs any more');
}
{ // launch.js
  const slot = { current: 2, sub: 's', bundleOpen: true, pendingText: 'do item 2', paused: 'paused' }, run = newRun([point(2)], { slots: [slot] }), f = fakeHooks(run);
  const { mayBundle, sendAssignment } = createLaunch(f.h, { reuseAccess: () => {} });
  ok(mayBundle(slot, point(3)) && !mayBundle({ ...slot, bundleOpen: false }) && !mayBundle(slot, point(3, [], { kind: 'code' })), 'bundling: only an open bundle, and never code with management');
  sendAssignment(run, slot); await sleep(30);
  ok(!f.called('send').length && slot.pendingText === 'do item 2', 'a paused item keeps its assignment');
  slot.paused = null; sendAssignment(run, slot); await sleep(30);
  ok(f.called('send')[0]?.[2] === 'do item 2' && slot.pendingText === null && !slot.sendAt, 'and gets it once it may go on');
}
{ // finish.js
  const slot = { current: 1, sub: 's', pointStart: 1 }, run = newRun([point(1)], { slots: [slot] }), f = fakeHooks(run);
  Object.assign(f.agent, { contextMeasurement: () => ({}), modelOf: () => '', noteOutcome: () => {} });
  const { assess } = createFinish(f.h, { unattended: () => false, tell: () => {}, handleTurn: () => false });
  assess(run, slot, { status: 'done' }, 'RESULT: FAILED no disk');
  ok(run.results[0]?.outcome === 'failed' && !run.slots.length, 'a RESULT line that says FAILED fails the item');
  ok(run.end?.reason === 'item 1 failed' || run.results[0].again, 'and the run ends or tries once more', JSON.stringify(run.end));
}
{ // turns.js
  const slot = { current: 1, sub: 's', wait: 'full', waitAnswer: 'RESULT: done y' }, run = newRun([point(1)], { slots: [slot] }), f = fakeHooks(run);
  const no = () => false;
  const { further, watchdog } = createTurns(f.h, { unattended: no, quietStop: () => {}, pauser: { onTurn: no, watch: no }, restartWait: { hold: no, watch: no }, bg: { hold: no, watch: no }, childGo: {} });
  watchdog();
  ok(!f.called('assess').length && further('main') && f.called('assess')[0][4] === 'RESULT: done y', 'an item with a When-full question waits for the choice, then its answer counts');
  Object.assign(slot, { wait: null, sendAt: 1 }); f.calls.length = 0;
  watchdog(); ok(!f.calls.length, 'a message on its way: the watchdog waits');
  slot.sendAt = null; watchdog(); ok(f.called('assess')[0]?.[4] === 'RESULT: done x', 'an item that ended unseen is judged after all');
}
done();
