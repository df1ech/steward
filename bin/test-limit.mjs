// 1.30 proof script: tokens per percent only counts measurements after the last plan change. Usage: node bin/test-limit.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-'));
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
delete process.env.STEWARD_LIMIT_SINCE;
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const { db } = await import('../lib/db.js');
const L = await import('../lib/limit.js');
const H = 3_600_000, M = 1e6, NOW = Date.UTC(2026, 11, 21, 12);
const clear = () => db.exec('DELETE FROM limit_measurements');
const add = (win, time, util, reset, tokens) => db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,?,?)').run(time, win, util, reset, tokens, 'usage');
let tokens = 0;
// One 5-hour window ending at `end` (ms) that goes from 0 to `util` using perPct tokens per percent (4 measurements).
const window5 = (end, util, perPct) => {
  for (let i = 0; i <= 3; i++) { add('five_hour', end - 5 * H + i * H, (util * i) / 3, end, tokens + Math.round((util * 100 * perPct * i) / 3)); }
  tokens += Math.round(util * 100 * perPct);
};
const per = (v) => (v == null ? null : Math.round(v / 1e8 * 100) / 100); // in M per percent
const ending = (n) => NOW - n * 5 * H; // n windows before now (finished)

clear(); tokens = 0;
for (let i = 4; i >= 1; i--) window5(ending(i), 0.6, 0.26 * M);
ok(L.planChange(NOW) === 0 && per(L.tokensPerUnit('five_hour', NOW)) === 0.26, 'Pro only: no change, 0.26 M/%', String(per(L.tokensPerUnit('five_hour', NOW))));

clear(); tokens = 0;
for (let i = 4; i >= 1; i--) window5(ending(i), 0.6, 1.34 * M);
ok(L.planChange(NOW) === 0 && per(L.tokensPerUnit('five_hour', NOW)) === 1.34, 'Max only: 1.34 M/%');

clear(); tokens = 0;
for (let i = 5; i >= 4; i--) window5(ending(i), 0.6, 0.26 * M);
for (let i = 3; i >= 1; i--) window5(ending(i), 0.6, 1.34 * M);
ok(L.planChange(NOW) === ending(3) - 5 * H && per(L.tokensPerUnit('five_hour', NOW)) === 1.34, 'mixed: upward jump found, only Max counts', String(per(L.tokensPerUnit('five_hour', NOW))));

clear(); tokens = 0;
for (let i = 5; i >= 4; i--) window5(ending(i), 0.6, 1.34 * M);
for (let i = 3; i >= 1; i--) window5(ending(i), 0.6, 0.26 * M);
ok(L.planChange(NOW) === ending(3) - 5 * H && per(L.tokensPerUnit('five_hour', NOW)) === 0.26, 'downgrade: downward jump found');

clear(); tokens = 0;
for (let i = 5; i >= 3; i--) window5(ending(i), 0.6, 0.26 * M);
window5(ending(2), 0.02, 3 * M); // noise: 2% window with a wild ratio
window5(ending(1), 0.6, 0.26 * M);
ok(L.planChange(NOW) === 0, 'noise window of 2% is ignored (no jump)');

clear(); tokens = 0;
for (let i = 4; i >= 1; i--) window5(ending(i), 0.6, 0.26 * M);
// limits.since is read once at start: check it in a child process on the same database (env = the override layer).
const since = (value) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
  `const L = await import(${JSON.stringify(new URL('../lib/limit.js', import.meta.url).href)}); console.log(JSON.stringify([L.planChange(${NOW}), L.tokensPerUnit('five_hour', ${NOW})]))`],
  { env: { ...process.env, STEWARD_LIMIT_SINCE: value }, encoding: 'utf8' }));
const [pc, tpu] = since(new Date(ending(2) - 5 * H).toISOString());
ok(pc === ending(2) - 5 * H && per(tpu) === 0.26, 'override limits.since (env STEWARD_LIMIT_SINCE) is used');
ok(since('nonsense')[0] === 0, 'invalid override is not applied');

// seven_day: change in the middle of the week; only steps after it, none over a week reset
clear(); tokens = 0;
for (let i = 4; i >= 3; i--) window5(ending(i), 0.6, 0.26 * M);
for (let i = 2; i >= 1; i--) window5(ending(i), 0.6, 1.34 * M);
const change = L.planChange(NOW), wk = NOW + 3 * 24 * H;
add('seven_day', change - 10 * H, 0.10, wk, 1000 * M); add('seven_day', change - 5 * H, 0.18, wk, 1000 * M + 8 * 0.26 * M * 100 / 100 * 100); // before the change: must not count
add('seven_day', change, 0.20, wk, 5000 * M);
add('seven_day', change + 4 * H, 0.22, wk, 5000 * M + 2 * 20 * M);
add('seven_day', change + 8 * H, 0.25, wk, 5000 * M + 5 * 20 * M);
ok(per(L.tokensPerUnit('seven_day', NOW)) === 20, 'seven_day: only steps after the change, 20 M/%', String(per(L.tokensPerUnit('seven_day', NOW))));
// week reset inside the series: util falls back and reset differs -> that step is skipped, no negative delta
add('seven_day', change + 9 * H, 0.01, wk + 7 * 24 * H, 5000 * M + 5 * 20 * M + 1 * M);
add('seven_day', change + 10 * H, 0.05, wk + 7 * 24 * H, 5000 * M + 5 * 20 * M + 1 * M + 4 * 20 * M);
const after = L.tokensPerUnit('seven_day', NOW);
ok(per(after) === 20, 'seven_day: week reset step skipped', String(per(after)));
clear(); add('seven_day', change, 0.20, wk, 1); add('seven_day', change + H, 0.205, wk, 100);
ok(L.tokensPerUnit('seven_day', NOW) === null, 'seven_day: reset in the data, too little left gives null');

clear(); tokens = 0;
ok(L.tokensPerUnit('five_hour', NOW) === null && L.tokensPerUnit('seven_day', NOW) === null && L.planChange(NOW) === 0, 'no data: null as before');
add('five_hour', NOW - H, 0.10, NOW + 4 * H, 0); add('five_hour', NOW - 1000, 0.101, NOW + 4 * H, 1000);
ok(L.tokensPerUnit('five_hour', NOW) === null, 'too little data: null');

// #687: parallel processes report their own last answer, so the values arrive out of order. Truth: 1 M tokens per percent.
// One window of 40 measurements that rises 1 point per step; the pattern says how far behind each answer is.
for (const [name, lag, sources] of /** @type {[string, number[], string[]][]} */ ([['in order', [0], ['usage']], ['every other 3 points older', [0, 3], ['usage']], ['20 processes, up to 7 points', [0, 7, 1, 5, 2, 6, 3], ['event']],
  ['both sources mixed', [0, 4, 2], ['usage', 'event']]])) {
  clear();
  const end = NOW + H;
  for (let i = 0; i < 40; i++) for (const source of sources) {
    db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,?,?)').run(NOW - (40 - i) * 1000, 'five_hour', Math.max(0, i - lag[i % lag.length]) / 100, end, i * M, source);
  }
  const got = per(L.tokensPerUnit('five_hour', NOW));
  ok(Math.abs(got - 1) < 0.15, `tokens per percent, ${name}: about 1 M`, String(got));
}
// The state: an older answer does not lower it, a real drop comes through after ten minutes.
const at = (time, util, reset = NOW + H, source = 'event') => db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,?,?)').run(time, 'five_hour', util, reset, 0, source);
for (const [name, rows, want, kind] of /** @type {[string, number[][], number, string | null][]} */ ([
  ['older answer after a full one', [[-60_000, 0.96], [-1000, 0.90]], 0.96, 'stop'],
  ['several older answers', [[-5 * 60_000, 0.96], [-3 * 60_000, 0.7], [-1000, 0.5]], 0.96, 'stop'],
  ['a real drop (upgrade) after ten minutes', [[-20 * 60_000, 0.96], [-1000, 0.3]], 0.3, null],
  ['the reset: a new window starts low', [[-60_000, 0.99, NOW - 30_000], [-1000, 0.02, NOW + 5 * H]], 0.02, null],
  ['an answer of the ended window after the new one', [[-60_000, 0.02, NOW + 5 * H], [-1000, 0.99, NOW - 90_000]], 0.02, null],
])) {
  clear();
  for (const [dt, util, reset] of rows) at(NOW + dt, util, reset);
  ok(L.state('five_hour', NOW).util === want && (L.sessionLimit(NOW)?.kind ?? null) === kind, `state, ${name}`, `${L.state('five_hour', NOW).util} ${L.sessionLimit(NOW)?.kind}`);
}
// #806: the weekly limit of one model family (Fable), from the rate_limit_event shapes of the real CLI.
const { createSchedule } = await import('../lib/workplan/schedule.js');
const { limitText } = await import('../lib/workplan/notices.js');
const REAL = Date.now(), RESET = Math.round((REAL + 72 * H) / 1000), ID = 'aaaaaaaaaaaa';
const clearModel = () => { clear(); db.exec("DELETE FROM settings WHERE key = 'limit_scopes'"); };
const shared = { five_hour: { utilization: 0.1, resetsAt: Math.round((REAL + H) / 1000), status: 'allowed' }, seven_day: { utilization: 0.4, resetsAt: RESET, status: 'allowed' } };
// A turn on Fable: its own window plus the claimed scope. A turn on another model: the scope under its id only.
const fable = (util, extra = {}, reset = RESET) => ({ unifiedWindows: { ...shared, seven_day_overage_included: { utilization: util, resetsAt: reset, status: 'allowed', ...extra } },
  usageScopes: { claimed: { usage_scope: ID, utilization: util, resets_at: reset, at_limit: false }, others: {} } });
const other = (util, atLimit = false, id = ID, reset = RESET) => ({ unifiedWindows: shared, usageScopes: { others: { [id]: { utilization: util, resets_at: reset, at_limit: atLimit } } } });
/** @type {[string, object[], boolean][]} */
const modelCases = [
  ['no data', [], false],
  ['Fable turn below the limit', [fable(0.25)], false],
  ['Fable turn over the weekly stop', [fable(0.99)], true],
  ['Fable turn rejected below the stop', [fable(0.5, { status: 'rejected' })], true],
  ['another turn fills the known scope', [fable(0.25), other(0.99)], true],
  ['another turn says at_limit', [fable(0.25), other(0.5, true)], true],
  ['an older, lower answer arrives late', [fable(0.99), other(0.3)], true],
  ['scope never claimed: no model to tie it to', [other(1, true)], false],
  ['another scope id', [fable(0.25), other(1, true, 'bbbbbbbbbbbb')], false],
  ['the window has reset', [fable(0.99, {}, Math.round((REAL - H) / 1000))], false],
  ['a new week starts low', [fable(0.99), other(0.01, false, ID, RESET + 7 * 86400)], false],
  ['event without scopes', [{ unifiedWindows: shared }], false],
];
for (const [name, events, expected] of modelCases) {
  clearModel();
  for (const [i, e] of events.entries()) L.onEvent(e, REAL - 1000 + i);
  const m = L.modelLimit('fable', REAL);
  ok(!!m === expected, name, m ? `${m.util}` : 'free');
  ok(L.modelLimit('opus', REAL) === null && L.modelLimit('sonnet', REAL) === null && L.sessionLimit(REAL) === null, `${name}: other models and the general limit stay free`);
}

// The work plan: only the Fable item waits, and the others start.
clearModel(); L.onEvent(fable(1), REAL);
const start = (open, retry) => {
  const started = [], waits = [];
  const run = { parent: 'p', total: open.length, open, startedPoints: [], slots: [], results: [], parallel: 9, retry };
  const h = { runs: new Map([['p', run]]), keepRun: () => {}, sendState: () => {}, end: () => {} };
  const { distribute } = createSchedule(h, { supervise: () => {}, unattended: () => false, failedNumbers: () => [], skippedNumbers: () => [], retryAtEnd: () => false,
    retryOptions: () => ({}), mayBundle: () => false, bundle: () => {}, newPoint: (r, p) => { started.push(p.number); r.slots.push({ current: p.number }); }, sessionWait: (_r, p, sw) => waits.push([p.number, sw]) });
  distribute('p');
  return { started: started.join(','), waits };
};
const item = (number, text, force) => ({ number, text, force, deps: [], title: `item ${number}` });
const plan = start([item(1, 'x', { model: 'claude-fable-5-2', effort: 'high' }), item(2, 'x'), item(3, 'Model: fable (approved)'), item(4, 'Model: opus (approved)')]);
ok(plan.started === '2,4' && plan.waits[0]?.[0] === 1 && plan.waits[0][1].family === 'fable', 'forced Fable items wait, the rest starts', `${plan.started}`);
const retried = start([item(1, 'x'), item(2, 'x')], { 2: { model: 'claude-fable-5-2', effort: 'medium' } });
ok(retried.started === '1' && retried.waits[0]?.[0] === 2, 'a retry step on Fable waits', retried.started);
const said = limitText(1, plan.waits[0]?.[1] || {});
ok(/weekly Fable limit is at 100%/.test(JSON.stringify(said)) || /Fable/.test(JSON.stringify(said)), 'the notice names the model', JSON.stringify(said).slice(0, 160));

console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
