// Daily scheduled tasks across daylight saving (Europe/Amsterdam): 02:30 runs once on both change days.
// Usage: node bin/test-planning-dst.mjs
import './fixtures/env.mjs';
process.env.STEWARD_TIME_ZONE = 'Europe/Amsterdam';
const { mustNow } = await import('../lib/planning.js');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
// Simulates the 20 s tick over a UTC range; returns the moments the task ran.
function simulate(time, fromIso, toIso, days = [0, 1, 2, 3, 4, 5, 6]) {
  const p = { active: 1, kind: 'daily', time, days: JSON.stringify(days), last: null };
  const runs = [];
  for (let t = Date.parse(fromIso); t < Date.parse(toIso); t += 20000) if (mustNow(p, t)) { p.last = t; runs.push(new Date(t).toISOString()); }
  return runs;
}
const spring = simulate('02:30', '2027-03-27T12:00:00Z', '2027-03-29T12:00:00Z');
ok(spring.length === 2, 'March change day: 02:30 on 28 and 29 March, no day skipped', spring.join(' '));
ok(spring.some((r) => r.startsWith('2027-03-28T01:')), 'the 02:30 that does not exist runs once at the first valid moment (UTC 01:xx)');
const autumn = simulate('02:30', '2027-10-30T12:00:00Z', '2027-11-01T12:00:00Z');
ok(autumn.length === 2, 'October change day: 02:30 runs once on 31 October (not twice)', autumn.join(' '));
const normal = simulate('07:00', '2027-06-01T00:00:00Z', '2027-06-04T00:00:00Z');
ok(normal.length === 3, 'ordinary days: once per day', normal.join(' '));
const wrongDay = simulate('07:00', '2027-06-01T00:00:00Z', '2027-06-08T00:00:00Z', [1]);
ok(wrongDay.length === 1, 'weekday filter: one Monday in a week', wrongDay.join(' '));
const p = { active: 1, kind: 'daily', time: '07:00', days: '[0,1,2,3,4,5,6]', last: null };
ok(!mustNow(p, Date.parse('2027-06-01T09:00:00Z')), 'no catching up hours later (service was off)');
ok(mustNow(p, Date.parse('2027-06-01T05:00:30Z')), 'runs within the first minute');
console.log(`\n${good} OK, ${bad} FAIL`); process.exit(bad ? 1 : 0);
