// Session limit with a factor per plan and the weekly limit, on artificial measurements in a temporary database.
// Usage: node bin/test-session-limit.mjs
import './fixtures/env.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-limit-'));
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_MEASUREMENTS = path.join(tmp, 'metingen.csv');
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const { db } = await import('../lib/db.js');
const L = await import('../lib/limit.js');
const { withoutOpus, pointChoice } = await import('../lib/auto.js');
const H = 3_600_000, D = 24 * H, M = 1e6, NOW = Date.UTC(2026, 11, 21, 12);
const add = (win, time, util, reset, tokens) => db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,?,?)').run(time, win, util, reset, tokens, 'usage');
// 100 M tokens per unit of the session (1 M per percent): three finished windows, then the current state.
function setup(session, week = null, weekReset = NOW + 3 * D) {
  db.exec('DELETE FROM limit_measurements');
  let tokens = 0;
  for (let i = 3; i >= 1; i--) {
    const end = NOW - i * 5 * H;
    for (let j = 0; j <= 3; j++) add('five_hour', end - 5 * H + j * H, (0.6 * j) / 3, end, tokens + 20 * M * j);
    tokens += 60 * M;
  }
  add('five_hour', NOW, session, NOW + 2 * H, tokens);
  if (week != null) add('seven_day', NOW, week, weekReset, tokens);
}
const csv = (rows) => fs.writeFileSync(process.env.STEWARD_MEASUREMENTS, `datum,plan,punt,schatting,werkelijk,last,route,uitkomst,piek,compacts\n${rows.map(([plan, est, act, out = 'done'], i) => `2026-12-01 10:0${i % 10},${plan},${i + 1},${est},${act},middel,subchat,${out}`).join('\n')}\n`);
// What the distributor does: → 'start' | 'serial' | 'wait'
const decide = (estimate, plan, running = 0) => {
  const sg = L.sessionLimit(NOW);
  if (sg?.kind === 'stop') return 'wait';
  if (sg?.kind === 'serial' && running) return 'serial';
  return L.waitOnSession(estimate, plan, NOW) ? 'wait' : 'start';
};
const filler = Array.from({ length: 6 }, () => ['other', 10 * M, 10 * M]); // general factor 1.0
csv(filler);
setup(0.70); ok(Math.abs(L.tokensPerUnit('five_hour', NOW) - 100 * M) < 1, 'setup: 1 M per percent', String(L.tokensPerUnit('five_hour', NOW)));
ok(decide(10 * M, 'p') === 'start', '70% + 10% starts');
// ok(decide(10 * M, 'p') === 'start', '70% + 10% starts');
setup(0.88); ok(decide(4 * M, 'p') === 'start', '88% + 4% starts');
setup(0.88); ok(decide(10 * M, 'p') === 'wait', '88% + 10% waits');
setup(0.96); ok(decide(1 * M, 'p') === 'wait', '96% waits');
setup(0.65); ok(decide(5 * M, 'p', 1) === 'serial', '65% with one running item waits (serial)');
setup(0.65); ok(decide(5 * M, 'p', 0) === 'start', '65% with nothing running starts');
setup(0.50); ok(L.waitOnSession(120 * M, 'p', NOW) === null, 'an item that never fits in an empty session just starts');

// Factor per plan
csv([...filler, ['zero', 1 * M, 3 * M, 'failed']]);
ok(L.planFactor('zero').source === 'general' && L.planFactor('zero').factor === L.factor().factor, 'plan with 0 finished items: general factor');
csv([...filler, ['one', 1 * M, 3 * M]]);
ok(L.planFactor('one').source === 'general', 'plan with 1 finished item: general factor');
setup(0.80); ok(decide(10 * M, 'one') === 'start', 'plan with 1 overrun item (factor 3) does not block');
csv([...filler, ...Array.from({ length: 4 }, () => ['four', 1 * M, 2 * M])]);
const g = L.factor().factor, f4 = L.planFactor('four');
ok(f4.source === 'plan' && f4.n === 4 && Math.abs(f4.factor - Math.round(((4 * 2 + 2 * g) / 6) * 100) / 100) < 0.011, '4 finished items: damped plan factor', `${f4.factor} (general ${g})`);
setup(0.80); ok(decide(10 * M, 'four') === 'wait', 'with that factor (~1.7) 80% + 17% waits');
ok(L.planFactor('four').factor !== 2, 'damped, not the raw plan factor');

// Weekly limit
csv(filler);
setup(0.10, 0.95, NOW + 0.5 * D); ok(decide(5 * M, 'p') === 'start', 'week 95% starts', JSON.stringify(L.sessionLimit(NOW)));
setup(0.10, 0.96, NOW + 0.5 * D); ok(decide(5 * M, 'p') === 'wait' && L.sessionLimit(NOW).window === 'seven_day' && L.sessionLimit(NOW).reset === NOW + 0.5 * D, 'week 96% waits until the weekly reset');
/** @type {[number, number, string | null][]} */
const week = [[0.43, 4.7, null], [0.65, 3.5, null], [0.94, 6, null], [0.95, 3.5, 'serial'], [0.95, 0.5, null], [0.96, 3.5, 'stop']];
for (const [u, left, want] of week) {
  setup(0.10, u, NOW + left * D); ok((L.sessionLimit(NOW)?.kind ?? null) === want, `week ${u} with ${left} days left: ${want ?? 'no limit'}`, JSON.stringify(L.sessionLimit(NOW)));
}
setup(0.10, 0.95, NOW + 3.5 * D);
const sl = L.sessionLimit(NOW);
ok(sl?.kind === 'serial' && sl.sonnetOnly && sl.window === 'seven_day', 'week ahead of schedule (95% at half the week): serial and Sonnet only', JSON.stringify(sl));
ok(decide(5 * M, 'p', 1) === 'serial' && decide(5 * M, 'p', 0) === 'start', 'ahead of schedule: one item at a time, still starts');
setup(0.10, 0.55, NOW + 3.5 * D); ok(L.sessionLimit(NOW) === null, 'week 55% at half the week: on schedule, no limit');
setup(0.10, 0.40, NOW + 7 * D + H); ok(L.weekState(NOW) === null || L.weekState(NOW).elapsed === 0, 'elapsed week part is clamped');
setup(0.10, 0.95, NOW + 7 * D + 1); ok(L.weekState(NOW).elapsed === 0 && L.weekState(NOW).ahead, 'reset just in the future: elapsed 0, 95% is ahead', JSON.stringify(L.weekState(NOW)));
ok(L.weekState(NOW).reset === NOW + 7 * D + 1, 'the reset comes from the measurement (not Monday 00:00)');

// The margin ahead of schedule is limits.week_ahead (#926). The key is read at import: one process per setting.
{
  const probe = `const { db } = await import('./lib/db.js'); const L = await import('./lib/limit.js');
    const now = Date.now(), D = 86_400_000;
    console.log(JSON.stringify([3.5, 0.7].map((left) => { db.exec('DELETE FROM limit_measurements');
      db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,?,?)').run(now - 1000, 'seven_day', 0.95, now + left * D, 0, 'usage');
      return L.weekState(now).ahead; })));`;
  // Week at 95%: half the week left = 45 points ahead, 0.7 day left = 5 points ahead.
  for (const [value, want] of [[null, [true, false]], [0, [true, true]], [0.04, [true, true]], [0.3, [true, false]], [0.5, [false, false]], [1, [false, false]]]) {
    const cfg = fs.mkdtempSync(path.join(tmp, 'cfg-'));
    fs.cpSync(process.env.STEWARD_CONFIG_DIR, cfg, { recursive: true });
    if (value !== null) { fs.mkdirSync(path.join(cfg, 'conf.d'), { recursive: true }); fs.writeFileSync(path.join(cfg, 'conf.d/99-ahead.toml'), `[limits]\nweek_ahead = ${value}\n`); }
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: path.join(import.meta.dirname, '..'), env: { ...process.env, STEWARD_CONFIG_DIR: cfg, STEWARD_DATA: fs.mkdtempSync(path.join(tmp, 'data-')) }, encoding: 'utf8' });
    const got = out.trim().split('\n').at(-1);
    ok(got === JSON.stringify(want), `week_ahead ${value ?? 'default'}: ${JSON.stringify(want)}`, got);
  }
}

// No Opus when ahead of schedule
const opus = pointChoice({ text: 'check the authentication and passkey security', kind: 'medium' });
ok(opus.why === 'security signal', 'the Opus choice comes from the security signal', opus.why);
const sonnet = withoutOpus(opus);
ok(/opus/i.test(opus.model) && /sonnet/i.test(sonnet.model) && sonnet.effort === opus.effort, 'withoutOpus: Opus becomes Sonnet, same effort', `${opus.model} → ${sonnet.model}`);
ok(withoutOpus({ model: 'claude-opus-5-6', effort: 'xhigh', why: 'x' }).effort === 'xhigh', 'xhigh stays: Sonnet has it too');
const plain = pointChoice({ text: 'small change', kind: 'small' });
// The load line must really be read: an unknown kind would fall through to the default and still be a Sonnet choice.
ok(plain.why === 'load line: small (bounded diff)', 'the small load line decides the choice', plain.why);
ok(withoutOpus(plain) === plain, 'a Sonnet/Haiku choice stays the same');

console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
