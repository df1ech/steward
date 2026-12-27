#!/usr/bin/env node
// Integration of #221 (wait watchdog, lib/workplan/wait-alert.js) and #267 (pause, lib/workplan/pause.js): the real pause
// module flips slot.paused; the real watchdog must stay silent for a paused or pausing sub-chat and speak again after resume.
// Usage: node bin/test-wait-pause-integration.mjs
import './fixtures/env.mjs';

const { createPause } = await import('../lib/workplan/pause.js');
const { createWaitAlert } = await import('../lib/workplan/wait-alert.js');

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const slot = { current: 1, sub: 'S1', paused: null };
const run = { parent: 'main-x', name: 'x', slots: [slot] };
let busy = true, t = 1_000_000_000_000;
const lines = [];
const hooks = { report: (_id, text) => lines.push(text), keepRun() {}, sendState() {}, runs: new Map([['main-x', run]]), sendDelayMs: 1_000_000,
  agent: { isBusy: () => busy, taskRunning: () => false, lastAnswerSince: () => '', send() {} }, resumeLimited() {}, assess() {}, closePoint() {} };
const pause = createPause(hooks, (sub) => (sub === 'S1' ? { run, slot } : {}));

let scans = 0;
const finding = { kind: 'deadlock', chat: 'S1', summary: 'stuck on a lock', args: 'flock x' };
const made = [], notes = [];
const w = createWaitAlert({ levelOf: () => 'read', runs: () => [run], roots: () => [], except: () => new Set(), spec: () => '', now: () => t,
  collect: () => { scans++; return { findings: [finding], trees: [{ chat: 'S1', processes: [] }], problems: [] }; },
  agent: { fresh: () => { made.push(1); return 'inv-1'; }, inheritOwner() {}, rename() {}, send() {}, isBusy: () => false, stop() { return true; } },
  report: () => {}, notify: (kind) => notes.push(kind), notifyHA() {}, setTimer() {}, log() {} });

pause.pause('S1');
ok(slot.paused === 'pending', 'pause of a busy sub-chat is pending');
let r = w.tick(true);
ok(scans === 0 && !r.alerts.length && !made.length && !notes.length, 'pending pause: no scan, no alert, no investigation chat, no notification');
busy = false;
pause.onTurn(run, slot, {});
ok(slot.paused === 'paused', 'at the turn boundary the item is paused');
t += 10 * 60_000;
r = w.tick(true);
ok(scans === 0 && !r.alerts.length && !made.length && !notes.length, 'paused: still silent after 10 minutes');
pause.resume('S1');
ok(slot.paused === null, 'resume clears the pause');
t += 10 * 60_000;
r = w.tick(true);
ok(scans === 1 && r.alerts.length === 1 && made.length === 1, 'after resume the watchdog reports the finding again', `scans=${scans} alerts=${r.alerts.length}`);

console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
