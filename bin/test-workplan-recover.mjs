// Recovery of work plans after a restart (lib/workplan/recover.js): a restart is played by rows that an earlier process left behind, then
// one recover(). Resume counting, an assignment that was never sent, a broken row, no session yet, the announced restart,
// the stored wait for the reset, and a start before the recovery. No CLI. Usage: node bin/test-workplan-recover.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { planData, counter, makeUser } from './fixtures/harness.mjs';
const { tmp, plans } = planData('wp-recover');
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { keep } = await import('../lib/agent/messages.js');
const { parsePlan } = await import('../lib/workplan/plan.js');
const { call, turnListeners } = await import('../lib/agent/state.js');

const sent = [];
const send = (sub, text) => { sent.push({ sub, text }); };
W.inject({ send, stop: async () => true, notifyHA: () => {} });
W.init();

const HOUR = 3_600_000, now = Date.now();
const item = (t, na = 'geen') => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n`;
const fileOf = (name) => path.join(plans, `${name}.md`);
// What a stopped process left: the plan, the main chat, the sub-chat of item 1 and the row of the run.
function left(name, { slot = {}, items = ['one', 'two'], session = 'sess', extra = {}, status = 'running', answer = null, assignment = 'ASSIGNMENT of item 1', attended = false, owner = null } = {}) {
  fs.writeFileSync(fileOf(name), `# Werkplan: ${name}\n\nOnbewaakt: ${attended ? 'nee' : 'ja'}\n\n${items.map((t, i) => item(t, i ? '1' : 'geen')).join('')}`);
  const parent = agent.fresh('all', 'auto', '', { owner });
  const sub = agent.newSub(parent, 1, 'one', name, { last: 'small', text: 'one' });
  db.prepare('UPDATE conversations SET sdk_session = ? WHERE id = ?').run(session, sub);
  const pointStart = Date.now() - 1000;
  if (assignment) keep(sub, 'user', assignment);
  if (answer) keep(sub, 'assistant', answer);
  const open = parsePlan(fs.readFileSync(fileOf(name), 'utf8')).points.map((p, i) => ({ ...p, number: i + 1, deps: p.after }));
  const slots = slot ? [{ current: 1, sub, wait: null, pointStart, tokensStart: 0, ...slot }] : [];
  db.prepare('INSERT INTO workplan_runs (parent, name, file, status, open, results, extra, started, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(parent, name, fileOf(name), status, JSON.stringify(open), '[]', JSON.stringify({ context: '', total: items.length, startedPoints: slots.length ? [1] : [], slots, reported: {}, ...extra }), now, now);
  return { parent, sub };
}
const sentTo = (x) => sent.filter((s) => s.sub === x.sub).map((s) => s.text);
const rowOf = (x) => db.prepare('SELECT * FROM workplan_runs WHERE parent = ?').get(x.parent);
const slotOf = (x) => JSON.parse(rowOf(x).extra).slots?.[0];
const messagesOf = (x) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(x.parent).map((r) => r.text).join('\n');

const broken = left('r-broken'); // the first row: everything after it must still come back
db.prepare("UPDATE workplan_runs SET extra = '{broken' WHERE parent = ?").run(broken.parent);
const old = left('r-old', { slot: { resume: 2 } }); // the state of a version without the time of the last resume
const slow = left('r-slow', { slot: { resume: 5, resumedAfterRestart: now - 2 * HOUR } });
const loop = left('r-loop', { slot: { resume: 5, resumedAfterRestart: now - 60_000 } });
const again = left('r-quick', { slot: { resume: 4, resumedAfterRestart: now - 60_000 } });
const pending = left('r-pending', { slot: { pendingText: 'Next item: DO THE SECOND THING', bundled: true }, answer: 'RESULT: done, but of the item before', assignment: null });
const noSession = left('r-nosession', { session: null });
const nothing = left('r-nothing', { session: null, assignment: null });
const waiting = left('r-wait', { slot: { wait: 'restart', restartSince: now - 60_000, restartWaits: 1 }, answer: 'Delivered.\nWAIT: restart' });
const fullRestart = left('r-full-restart', { slot: { wait: 'full', waitAnswer: 'Delivered.\nWAIT: restart' }, answer: 'Delivered.\nWAIT: restart', attended: true });
const fullChoice = left('r-full-choice', { slot: { wait: 'full', waitAnswer: 'RESULT: done' }, answer: 'RESULT: done', attended: true });
const question = left('r-question', { answer: 'RESULT: done, 5 tests' });
keep(question.sub, 'user', 'which?'); keep(question.sub, 'assistant', 'lib/x.js');
const reset = left('r-reset', { slot: null, extra: { sessionWait: { number: 1, reset: now + HOUR } }, status: 'waiting' });
db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?, ?, ?, ?, ?, ?)').run(now, 'five_hour', 0.99, now + HOUR, 1e6, 'usage');

// #767: the account of the user was disabled while Steward did not run
const gone = makeUser(db, 'gone', 'user'), stays = makeUser(db, 'stays', 'user');
db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(gone.id);
const disabled = {
  'an item was running': left('r-gone', { owner: gone.id }), 'nothing was running yet': left('r-gone-empty', { owner: gone.id, slot: null }),
  'an item waits for the usage limit': left('r-gone-limit', { owner: gone.id, slot: { limitUntil: now + HOUR } }), 'an item is paused': left('r-gone-paused', { owner: gone.id, slot: { paused: 'paused' } }),
  'the plan waits for the reset': left('r-gone-reset', { owner: gone.id, slot: null, extra: { sessionWait: { number: 1, reset: now + HOUR } }, status: 'waiting' }),
};
const active = left('r-stays', { owner: stays.id });

// ---- #534: a start before the recovery ----
{
  let e = null, e2 = null;
  const other = agent.fresh('all', 'auto', '');
  try { W.start(other, 'r-old'); } catch (x) { e = x; }
  fs.writeFileSync(fileOf('r-new'), `# W\n\n${item('n')}`);
  try { W.start(old.parent, 'r-new'); } catch (x) { e2 = x; }
  ok(/still has to resume work plan "r-old"/.test(e?.message), '#534 the same plan does not start elsewhere before the recovery', e?.message);
  ok(/still has to resume work plan "r-old"/.test(e2?.message) && rowOf(old).name === 'r-old', '#534 nor another plan over the row of this chat', e2?.message);
}

let thrown = null;
try { W.recover({ send }); } catch (e) { thrown = e; }
for (const [name, x] of Object.entries(disabled)) ok(rowOf(x).status === 'stopped' && !W.state(x.parent) && !sentTo(x).length, `#767 user disabled meanwhile, ${name}: the plan ends as stopped and nothing is sent`, `${rowOf(x).status} ${sentTo(x).length}`);
ok(/account of its user was disabled/.test(messagesOf(disabled['an item was running'])), '#767 the main chat says why', messagesOf(disabled['an item was running']).slice(-200));
ok(sentTo(active).length === 1 && Boolean(W.state(active.parent)), '#767 control: the plan of an active user goes on');

// ---- #662: a When-full wait that 1.95 stored over "WAIT: restart" ----
ok(sentTo(fullRestart).length === 1 && slotOf(fullRestart).wait === null, '#662 the restart it waited for resumes the item', JSON.stringify([sentTo(fullRestart), slotOf(fullRestart).wait]));
ok(sentTo(fullChoice).length === 0 && slotOf(fullChoice)?.wait === 'full', '#662 a real choice stays open', JSON.stringify(slotOf(fullChoice)));

// ---- #386 ----
ok(!thrown && !!W.state(old.parent) && !!W.state(slow.parent), '#386 a broken row does not stop the other plans', thrown?.message);
ok(rowOf(broken).status === 'error' && !W.state(broken.parent) && /could not be recovered/.test(messagesOf(broken)), '#386 the broken one is reported and closed', rowOf(broken).status);
// ---- #384 ----
ok(sentTo(old).length === 1 && slotOf(old).resume === 1, '#384 an item resumed twice by an older version goes on', JSON.stringify(slotOf(old)?.resume));
ok(sentTo(slow).length === 1 && slotOf(slow).resume === 1, '#384 hours after the last restart the count starts again');
ok(sentTo(again).length === 1 && slotOf(again).resume === 5, '#384 a quick restart counts on');
ok(sentTo(loop).length === 0 && JSON.parse(rowOf(loop).results)[0]?.outcome === 'aborted', '#384 the sixth quick one in a row ends the item (restart loop)');
// ---- #389 ----
ok(sentTo(pending).length === 1 && /DO THE SECOND THING/.test(sentTo(pending)[0]) && JSON.parse(rowOf(pending).results).length === 0, '#389 an assignment that was not sent yet is sent now', JSON.stringify(sentTo(pending)));
ok(slotOf(pending).pendingText === null, '#389 and only once');
// ---- #388 ----
ok(sentTo(noSession).length === 1 && sentTo(noSession)[0] === 'ASSIGNMENT of item 1' && !!W.state(noSession.parent), '#388 without a session the item starts again with its assignment', JSON.stringify(sentTo(noSession)));
ok(!slotOf(nothing) && JSON.parse(rowOf(nothing).extra).startedPoints.length === 0 && W.state(nothing.parent)?.status === 'waiting_limit' && !/aborted/.test(messagesOf(nothing)), '#388 without an assignment it goes back to the items that still have to start (here: after the reset)', messagesOf(nothing));
// ---- #327, #387 ----
ok(sentTo(waiting).length === 1 && /Steward was restarted/.test(sentTo(waiting)[0]) && !slotOf(waiting).restartSince && slotOf(waiting).wait === null, '#327 the announced restart resumes the item', JSON.stringify(slotOf(waiting)));
ok(JSON.parse(rowOf(question).results)[0]?.outcome === 'done', '#387 the RESULT line before a question counts after a restart too');
// ---- #394 ----
ok(W.state(reset.parent)?.status === 'waiting_limit' && /is still waiting for the usage limit/.test(messagesOf(reset)) && !/It starts by itself after the reset/.test(messagesOf(reset)), '#394 the wait for the reset goes on, without a second message', messagesOf(reset));

// ---- #389 in the runner: the assignment is stored in the second before it is sent ----
{
  db.exec('DELETE FROM limit_measurements');
  fs.writeFileSync(fileOf('r-bundle'), `# W\n\n${item('one')}${item('two', '1')}`.replaceAll('subchat', 'bundel'));
  const parent = agent.fresh('all', 'auto', ''); W.start(parent, 'r-bundle');
  const x = { parent, sub: W.state(parent).active[0].sub };
  keep(x.sub, 'assistant', 'RESULT: done'); call(turnListeners, x.sub, { status: 'done', stopped: false, intern: false, full: null });
  ok(slotOf(x)?.current === 2 && slotOf(x).sub === x.sub && /Your item: 2\./.test(slotOf(x).pendingText), '#389 bundled: the row holds the assignment');
  await new Promise((r) => setTimeout(r, 1200));
  ok(slotOf(x).pendingText === null && sentTo(x).length === 2, '#389 cleared once it is sent');
}
fs.rmSync(tmp, { recursive: true, force: true });
done();
