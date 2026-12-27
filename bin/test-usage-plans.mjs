// Limit meter model (#156), step bar data and board columns (#157, #158): the pure parts, plus the extra fields that
// the work plan panel and the run state carry for them. Usage: node bin/test-usage-plans.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';
const tmp = tempData('usage-plans');
process.env.STEWARD_WORKPLANS = path.join(tmp, 'plans');
fs.mkdirSync(process.env.STEWARD_WORKPLANS);
const { ok, done } = counter();

// ---- step bar: a retried item counts by its last outcome (#166)
const { lastOutcomes } = await import('../lib/workplan-outcomes.js');
const lo = lastOutcomes([{ number: 1, outcome: 'failed' }, { number: 2, outcome: 'done' }, { number: 1, outcome: 'done' }, { number: 3, outcome: 'failed' }]);
ok(lo.done.join() === '1,2' && lo.failed.join() === '3', 'a retry that succeeded leaves the failed list', JSON.stringify(lo));
ok(lastOutcomes([{ number: 1, outcome: 'done' }, { number: 1, outcome: 'failed' }]).failed.join() === '1', 'the last outcome wins both ways');

// ---- to-do ring (#159): the CLI must be told to offer the task tools, or no to-do list ever arrives
const { turnEnv } = await import('../lib/agent/turn-env.js');
ok(turnEnv('c1', null, 1).CLAUDE_CODE_ENABLE_TODO_TOOLS === '1' && turnEnv('c1', null, 1).STEWARD_CONVERSATION === 'c1' && !('CLAUDE_CODE_AUTO_COMPACT_WINDOW' in turnEnv('c1', null, 1)), 'turn env enables the to-do tools');
ok(turnEnv('c1', 'p', 155000).CLAUDE_CODE_AUTO_COMPACT_WINDOW === '155000', 'a subchat keeps its compact window');
{ const { default: fsx } = await import('node:fs'); ok(fsx.readFileSync(new URL('../lib/agent/turn.js', import.meta.url), 'utf8').includes('env: turnEnv('), 'turn.js uses turnEnv for the CLI environment'); }

// ---- meter model
const { paceModel, limitWindows, WINDOW_MS } = await import('../public/js/meter.js');
const now = 1_000_000_000_000, H = 3_600_000;
const half = paceModel(30, 5 * H, now + 2.5 * H, now);
ok(Math.abs(half.elapsed - 50) < 1e-9 && !half.ahead && !half.near, 'half of the window passed: tick at 50, 30% used is not ahead');
ok(paceModel(60, 5 * H, now + 2.5 * H, now).ahead, '60% used at 50% elapsed is ahead of pace');
ok(paceModel(95, 5 * H, now + H, now).near, '95% is near exhaustion');
ok(paceModel(10, 5 * H, null, now).elapsed === null && !paceModel(10, 5 * H, null, now).ahead, 'no reset time: no tick, never ahead');
ok(paceModel(10, 5 * H, now + 9 * H, now).elapsed === 0 && paceModel(10, 5 * H, now - H, now).elapsed === 100, 'the elapsed share is clamped to 0..100');
ok(paceModel(250, 5 * H, now + H, now).used === 100 && paceModel(-3, 5 * H, now + H, now).used === 0, 'usage is clamped to 0..100');
const lw = limitWindows({ unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 1000 }, seven_day: { utilization: 0.1, resetsAt: 2000 } } });
ok(lw.five.pct === 40 && lw.five.reset === 1_000_000 && lw.week.pct === 10 && WINDOW_MS.seven_day === 168 * H, 'limit windows from the limits object (seconds → ms)');
ok(limitWindows({ prediction: { win: 'five_hour', pct: 61.4, reset: 5 }, unifiedWindows: { five_hour: { utilization: 0.1 } } }).five.pct === 61, 'the prediction wins for the 5 hours');
ok(limitWindows(null).five === null && limitWindows(null).week === null, 'no limits: nothing');

// ---- board columns
const { groupCards } = await import('../public/js/wp-board.js');
const pts = [{ number: 1, state: 'done' }, { number: 2, state: 'busy' }, { number: 3, state: 'busy' }, { number: 4, state: 'error' }, { number: 5, state: 'open' }];
const g = groupCards(pts, [{ plan: 'plan-b', point: 3 }, { plan: 'other', point: 2 }, { title: 'no plan' }], 'plan-b.md');
ok(g.done.length === 1 && g.error.length === 1 && g.busy.map((x) => x.number).join() === '2' && g.waiting.map((x) => x.number).join() === '3', 'cards: busy, waiting (bell item of this plan), done, error; open has no card');

// ---- server fields
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const workplans = await import('../lib/workplans.js');
fs.writeFileSync(path.join(process.env.STEWARD_WORKPLANS, 'plan-b.md'), '# Work plan: B\n\n- [x] 1. first\n- [ ] 2. second\n- [ ] 3. third\n');
db.exec(`CREATE TABLE IF NOT EXISTS workplan_runs (
  parent TEXT PRIMARY KEY, name TEXT NOT NULL, file TEXT NOT NULL, status TEXT NOT NULL, current INTEGER, sub TEXT,
  open TEXT NOT NULL, results TEXT NOT NULL DEFAULT '[]', extra TEXT NOT NULL DEFAULT '{}', started INTEGER NOT NULL, updated INTEGER NOT NULL)`);
const sub = agent.fresh('ask', 'sonnet', 'low', {});
db.prepare("UPDATE conversations SET parent = ?, plan_name = 'plan-b', plan_point = 2, tokens = 5000, model = 'claude-sonnet-5-6' WHERE id = ?").run('parent-x', sub);
db.prepare("INSERT INTO workplan_runs (parent, name, file, status, open, results, extra, started, updated) VALUES ('parent-x', 'plan-b', 'plan-b.md', 'running', '[]', '[]', ?, 1, 1)")
  .run(JSON.stringify({ slots: [{ current: 2, sub, tokensStart: 1000, pointStart: 4242 }] }));
const r = workplans.read('plan-b.md');
const p2 = r.points.find((x) => x.number === 2);
ok(p2.state === 'busy' && p2.sub === sub && p2.tokens === 4000 && p2.since === 4242 && typeof p2.model === 'string', 'a busy item carries model, tokens since its start and its start time', JSON.stringify(p2).slice(0, 200));
ok(workplans.list().find((x) => x.name === 'plan-b.md').readyNumbers.join() === '1', 'the list carries the numbers of the finished items for the step bar');
ok(!r.points.find((x) => x.number === 3).sub && r.points.find((x) => x.number === 3).tokens === undefined, 'an item that has not started has no card data');
done();
