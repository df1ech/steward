#!/usr/bin/env node
// Turn control (#90, #91) against a fake CLI that speaks the control protocol (bin/fixtures/fake-claude-control.mjs):
// steering a message into the running turn (priority 'next'), the soft interrupt with its SIGINT fallback, stopping one
// background task, and the same through the chat engine. Usage: node bin/test-turn-control.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('turn-control');
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude-control.mjs');
process.env.STEWARD_CLAUDE_BIN = fake;
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_INACTIVE_MS = '60000';
const { ok, done } = counter();
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };
const collect = async (turn) => { const rows = []; for await (const m of turn) rows.push(m); return rows; };

const cli = await import('../lib/cli.js');

// ---------- the process level ----------
{
  const log = path.join(tmp, 'frames.log');
  const p = new cli.Process({ bin: fake, env: { FAKE_LOG: log } });
  const turn = p.turn('HANG please', { uuid: 'u1' });
  const rows = collect(turn);
  ok(await until(() => p.init), 'init arrives');
  let threw = '';
  try { new cli.Process({ bin: fake }).steer('x', 'u9'); } catch (e) { threw = e.message; }
  ok(/no running turn/.test(threw), 'steer without a running turn throws');
  p.steer('also this', 's1');
  const got = await rows;
  const result = got.find((m) => m.type === 'result');
  ok(got.filter((m) => m.type === 'result').length === 1 && result?.result === 'STEERED:also this', 'a steered message joins the running turn (one result)', result?.result);
  ok(p.steers.size === 0 && p.alive && !p.busy, 'the steer bookkeeping is cleaned up and the process stays');
  const frame = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((f) => f.uuid === 's1');
  ok(frame?.priority === 'next', "the steered message is written with priority 'next'");
  const again = await collect(p.turn('plain', { uuid: 'u2' }));
  ok(again.find((m) => m.type === 'result')?.result === 'ANSWER:plain', 'the next turn on the same process still works after a steer');
  await p.close();
}
{
  const p = new cli.Process({ bin: fake });
  const rows = collect(p.turn('HANG soft', { uuid: 'u1' }));
  await until(() => p.init);
  ok(await p.interrupt() === 'soft', 'the soft interrupt is accepted');
  const got = await rows;
  ok(got.find((m) => m.type === 'result')?.subtype === 'error_during_execution', 'the interrupted turn ends with an error result');
  ok(p.alive && !p.stopped, 'the process survives a soft interrupt (session and cache kept)');
  const again = await collect(p.turn('after', { uuid: 'u2' }));
  ok(again.find((m) => m.type === 'result')?.result === 'ANSWER:after', 'the same process runs the next turn');
  await p.close();
}
{
  const p = new cli.Process({ bin: fake, env: { FAKE_NO_CONTROL: '1' } }); // an old CLI that does not answer control requests
  const rows = collect(p.turn('HANG old', { uuid: 'u1' }));
  await until(() => p.init);
  ok(await p.interrupt(300) === 'hard', 'without an answer the interrupt falls back to SIGINT');
  await rows.catch(() => {});
  ok(await until(() => !p.alive, 3000), 'the SIGINT fallback ends the process');
}
{
  const p = new cli.Process({ bin: fake });
  const rows = collect(p.turn('HANG task', { uuid: 'u1' }));
  await until(() => p.init);
  let bad = '';
  await p.stopTask('../etc').catch((e) => { bad = e.message; });
  ok(/Invalid task id/.test(bad), 'a task id with odd characters is refused before anything is written');
  let unknown = '';
  await p.stopTask('nope').catch((e) => { unknown = e.message; });
  ok(/unknown task/.test(unknown), 'an error response of the CLI rejects stopTask');
  await p.stopTask('task1');
  ok(p.alive && p.busy, 'stopping one task leaves the turn and the process running');
  await p.interrupt();
  await rows;
  await p.close();
  let dead = '';
  await p.stopTask('task1').catch((e) => { dead = e.message; });
  ok(/not available/.test(dead), 'a control request on a stopped process rejects');
}

// ---------- the chat engine ----------
const agent = await import('../lib/agent.js');
const { state } = await import('../lib/agent/state.js');
const { cannotSteer } = await import('../lib/agent/steer.js');
ok(/not working/.test(cannotSteer({ status: 'done' })) && /waiting/.test(cannotSteer({ status: 'waiting', p: { alive: true, busy: true } })) && /cannot take/.test(cannotSteer({ status: 'busy', intern: true, p: { alive: true, busy: true } })) && cannotSteer({ status: 'busy', p: { alive: true, busy: true } }) === null, 'cannotSteer: only a working, live, non-internal turn can be steered');
const idle = (id) => agent.statusOf(id) === 'done';
const messages = (id) => agent.retrieve(id).messages;
{
  const a = agent.fresh('all', '');
  agent.send(a, 'HANG engine');
  ok(await until(() => agent.statusOf(a) === 'busy' && state(a).p?.init && state(a).tasks?.get('task1')?.status === 'busy'), 'a turn with a background task is running');
  const q = agent.send(a, 'please also check the logs');
  ok(q.inQueue === true && state(a).queue.length === 1, 'a message during the turn is queued');
  const entry = state(a).queue[0];
  const r = agent.steerQueued(a, entry.id, { by: 'tester' });
  ok(r.steered === true && state(a).queue.length === 0, 'steerQueued takes the message out of the queue');
  const user = messages(a).filter((m) => m.role === 'user').pop();
  ok(user?.text === 'please also check the logs' && user.details?.adjusted === true && user.details?.user === 'tester', 'the chat shows the steered message marked as adjusted');
  ok(await until(() => idle(a)), 'the turn ends');
  ok(messages(a).filter((m) => m.role === 'user').length === 2, 'the steered message did not start a turn of its own');
  let none = '';
  try { agent.steerQueued(a, 'gone'); } catch (e) { none = e.message; }
  ok(/no longer in the queue/.test(none), 'steering an unknown queue entry is refused');
  let refused = null;
  try { agent.steerText(a, 'from the main chat'); } catch (e) { refused = e; }
  ok(refused?.status === 409 && state(a).queue.length === 0, 'steerText without a working turn is refused (409) and queues nothing');
}
{ // #12 → #90: the main chat steers a text straight into the sub-chat's running turn
  const a = agent.fresh('all', '');
  agent.send(a, 'HANG steer-text');
  ok(await until(() => agent.statusOf(a) === 'busy' && state(a).p?.init && state(a).tasks?.get('task1')?.status === 'busy'), 'a turn for steerText is running');
  const r = agent.steerText(a, 'use plan B', { by: 'main chat' });
  const user = messages(a).filter((m) => m.role === 'user').pop();
  ok(r.steered === true && user?.text === 'use plan B' && user.details?.adjusted === true && user.details?.user === 'main chat', 'steerText puts the text into the running turn, marked as adjusted');
  ok(await until(() => idle(a)), 'the steered turn ends');
  ok(messages(a).filter((m) => m.role === 'user').length === 2, 'the steered text did not start a turn of its own');
  let empty = null;
  try { agent.steerText(a, '  '); } catch (e) { empty = e; }
  ok(empty?.status === 400, 'an empty steer text is refused');
}
{
  const a = agent.fresh('all', '');
  agent.send(a, 'HANG one');
  await until(() => state(a).tasks?.get('task1')?.status === 'busy');
  const res = await agent.stopTask(a, 'task1', { by: 'tester' });
  ok(res.stopped === true, 'stopTask asks the CLI to stop the task');
  ok(await until(() => state(a).tasks.get('task1')?.status !== 'busy'), 'the task shows as stopped');
  ok(messages(a).some((m) => m.role === 'system' && /Task stopped/.test(m.text)), 'a system line records it');
  ok(agent.statusOf(a) === 'busy', 'the turn itself goes on');
  let again = '';
  await agent.stopTask(a, 'task1').catch((e) => { again = e.message; });
  ok(/not running/.test(again), 'a task that already stopped is refused');
  // the emergency brake stops the turn softly: the CLI process stays alive
  agent.send(a, 'stop!');
  ok(await until(() => idle(a) || messages(a).some((m) => m.text === 'stop!')), 'the interruption goes through');
  await until(() => idle(a), 15000);
  ok(cli.processOf(a)?.alive === true, 'after the emergency brake the CLI process is still alive (soft interrupt)');
}
// ---------- roles: steering is working in a chat ----------
{
  const { denies } = await import('../lib/roles.js');
  const route = '/api/conversations/:id/queue/:qid/steer';
  const user = { name: 'bob', role: 'user', user: 'bob' };
  const admin = { name: 'root', role: 'admin', user: 'root' };
  ok(/Everything free/.test(denies(user, 'POST', route, {}, () => true, { id: 'c' }) || ''), 'a user cannot steer a chat that is on Everything free');
  ok(denies(user, 'POST', route, {}, () => false, { id: 'c' }) === null, 'a user can steer an ordinary chat');
  ok(denies(admin, 'POST', route, {}, () => true, { id: 'c' }) === null, 'an admin can steer any chat');
}
done();
