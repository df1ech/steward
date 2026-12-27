#!/usr/bin/env node
// Stopping and background tasks (audit 1.95): a restart of the Claude process or of Steward never ends a task silently
// (#670 #688), a turn of the CLI's own is not cut off and always ends (#671 #672), Stop also reaches a question asked
// between turns (#673), a braking message that is taken back takes its lead-in along (#772), and a work plan waits for
// what it can wait for (#683 #684 #791). The real chat engine against bin/fixtures/fake-claude-control.mjs.
// Usage: node bin/test-stop-tasks.mjs   (throwaway database and folders)
import './fixtures/env.mjs';
import network from 'node:net';
import { planData, counter, until } from './fixtures/harness.mjs';
import { chatEngine } from './fixtures/chat-engine.mjs';

const { tmp } = planData('stop-tasks');
const { ok, done } = counter();
const { db, cli, agent, state, offQueue, msgs, has, idle, row, sleep, server } = await chatEngine(tmp, { FAKE_BG_MS: '60000', FAKE_LOOSE_MS: '1500' });
const restart = await import('../lib/restart.js');
const { keepOpen } = await import('../lib/agent/loose.js');
const { disallowedFor } = await import('../lib/agent/ask-user.js');
const { createBackgroundWait, BACKGROUND_MAX_MS } = await import('../lib/workplan/background.js');
const { createPause } = await import('../lib/workplan/pause.js');

const ENDED = /^The background task "long build" was ended: /;
const chat = (level = 'all') => agent.fresh(level, '');
async function withTask(level) {
  const id = chat(level);
  agent.send(id, 'BGSTAY');
  await until(() => idle(id) && agent.taskRunning(id));
  return id;
}

// ---------- #670: every way Steward restarts the process of a chat with a running task ----------
const CHANGES = {
  'another model': (id) => agent.setModel(id, 'claude-opus-5-6', ''),
  'another effort': (id) => agent.setModel(id, '', 'low'),
  'MCP servers reconnected while resting': () => agent.reconnectMcp(),
};
for (const [name, change] of Object.entries(CHANGES)) {
  const id = await withTask();
  const old = cli.processOf(id), from = Date.now();
  await change(id);
  agent.send(id, 'hello again');
  await until(() => has(id, /ANSWER:hello again/) && idle(id), 20_000);
  ok(msgs(id, 'system').filter((m) => ENDED.test(m.text)).length === 1, `#670 ${name}: one line says the task was ended`, msgs(id, 'system').map((m) => m.text).join('|'));
  ok(!old.alive && Date.now() - from < 8000 && !msgs(id, 'error').length, `#670 ${name}: the new message does not wait for the old process`, `${Date.now() - from} ms`);
  ok(row(id).bg_tasks === 0, `#670 ${name}: no task is counted any more`);
}
{ // during a turn: the process closes after it
  const id = await withTask();
  process.env.FAKE_SLOW_MS = '700';
  agent.send(id, 'SLOW one');
  await until(() => state(id).p?.busy);
  await agent.reconnectMcp();
  await until(() => idle(id) && !cli.processOf(id), 20_000);
  ok(msgs(id, 'system').filter((m) => ENDED.test(m.text)).length === 1, '#670 MCP servers reconnected during a turn: one line', msgs(id, 'system').map((m) => m.text).join('|'));
}
{ // Auto keeps its model while a task runs
  const id = chat();
  agent.setModel(id, 'auto', '');
  agent.send(id, 'BGSTAY');
  await until(() => idle(id) && agent.taskRunning(id));
  const p = cli.processOf(id);
  agent.send(id, 'build and change the whole program, then test it');
  await until(() => idle(id) && has(id, /ANSWER:build and change/));
  ok(cli.processOf(id) === p && agent.taskRunning(id) && !msgs(id, 'system').some((m) => ENDED.test(m.text)), '#670 Auto: the same process and the task goes on', row(id).auto_reason);
  await agent.stop(id); await p.stop();
}

// ---------- #671: a turn of the CLI's own is not cut off ----------
{
  process.env.FAKE_LATE_GAP_MS = '100';
  const id = chat();
  agent.send(id, 'STEERLATE');
  await until(() => state(id).p?.init);
  agent.steerText(id, 'also this');
  await agent.reconnectMcp();
  await until(() => idle(id) && has(id, /the late steer is handled/), 25_000);
  ok(has(id, /the late steer is handled/) && !msgs(id, 'error').length, '#671 MCP reconnect before a late steer: the own turn finishes, then the process closes', msgs(id).map((m) => m.text).join('|'));
  ok(await until(() => !cli.processOf(id)), '#671 the outdated process is closed afterwards');
}
/** @type {[string, (p: any) => unknown][]} */
const CUTS = [['closed for a restart', (p) => p.close(100)], ['closed by the idle clock', (p) => { p.cut = true; return p.close(100); }]];
for (const [name, end] of CUTS) {
  process.env.FAKE_LOOSE_MS = '20000';
  const id = chat();
  agent.send(id, 'LOOSE');
  await until(() => state(id).loose?.owns && msgs(id, 'action').length);
  ok(keepOpen(id) === 'working', `#671 ${name}: the idle clock leaves a turn of the CLI alone`);
  await end(cli.processOf(id));
  await until(() => !state(id).loose);
  ok(agent.statusOf(id) === 'error' && has(id, /closed before this turn was finished/), `#671 ${name}: a cut turn is not done`, agent.statusOf(id));
}
process.env.FAKE_LOOSE_MS = '1500';

// ---------- #672: a database error in a turn of the CLI's own ----------
for (const table of ['cost_log', 'usage_turns']) {
  const id = chat();
  agent.send(id, 'LOOSE');
  await until(() => state(id).loose?.owns);
  db.exec(`CREATE TRIGGER broken BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  await until(() => idle(id), 8000);
  db.exec('DROP TRIGGER broken');
  ok(idle(id) && !row(id).turn, `#672 an insert in ${table} fails: the chat does not stay busy`, `${agent.statusOf(id)}/${row(id).turn}`);
  agent.send(id, 'next one');
  ok(await until(() => has(id, /ANSWER:next one/)), `#672 ${table}: the next message runs`);
}

// ---------- #673: only a sub-agent still asks, between turns ----------
function ask(id) {
  const c = network.createConnection(process.env.STEWARD_PERMISSION);
  let buf = '';
  const answer = new Promise((r) => c.on('data', (d) => { buf += d; if (buf.includes('\n')) { r(JSON.parse(buf.split('\n')[0]).answer); c.end(); } }));
  c.write(`${JSON.stringify({ id: 'q1', conversation: id, tool_name: 'Bash', input: { command: 'touch /srv/x' } })}\n`);
  return answer;
}
/** @type {[string, (id: string) => unknown][]} */
const HOW = [['Stop', (id) => agent.stop(id)]];
for (const w of ['stop', 'STOP', 'please stop', 'stop that', 'cancel']) HOW.push([`"${w}"`, (id) => agent.send(id, w)]);
for (const [how, act] of HOW) {
  const id = chat('ask');
  agent.send(id, 'hello');
  await until(() => idle(id));
  const answer = ask(id);
  await until(() => agent.statusOf(id) === 'waiting');
  await act(id);
  const a = await Promise.race([answer, sleep(3000)]);
  ok(a?.behavior === 'deny', `#673 ${how}: the open question is refused`, JSON.stringify(a));
  const typed = how !== 'Stop';
  ok(await until(() => idle(id) && !state(id).queue.length && (!typed || has(id, /ANSWER:The user interrupted you/))), `#673 ${how}: the chat is free${typed ? ' and the message runs as a braked turn' : ''}`, `${agent.statusOf(id)} ${state(id).queue.length}`);
}

// ---------- #772: the braking message is taken out of the queue ----------
async function braked(extra) {
  const id = chat('ask');
  agent.send(id, 'hello');
  await until(() => idle(id));
  Object.assign(state(id), { status: 'busy', intern: true }); // as while summarising: the braking message waits in the queue
  agent.send(id, 'stop');
  await extra(id);
  Object.assign(state(id), { status: 'done', intern: false });
  return id;
}
const TAKEN = {
  'removed from the queue': async (id) => { offQueue(id, state(id).queue[0].id); },
  'removed with a later message behind it': async (id) => { agent.send(id, 'and then this'); offQueue(id, state(id).queue[0].id); },
  'the queue emptied by Stop': async (id) => { state(id).p = { busy: false, stop() {} }; await agent.stop(id); state(id).p = null; },
};
for (const [name, take] of Object.entries(TAKEN)) {
  const id = await braked(take);
  agent.send(id, 'check the logs please');
  await until(() => idle(id) && has(id, /ANSWER:.*check the logs please/s));
  ok(has(id, /ANSWER:.*check the logs please/s) && !has(id, /Emergency brake: stopped/) && !has(id, /ANSWER:The user interrupted/), `#772 ${name}: the next message is an ordinary one`, msgs(id).map((m) => m.text).join('|'));
}

// ---------- #688: a calm restart and the start after it ----------
{
  const id = await withTask();
  const blocks = () => restart.busy(db).find((b) => b.id === id)?.reason;
  ok(row(id).bg_tasks === 1 && blocks() === 'background task running', '#688 a resting chat with a task holds the calm restart', `${row(id).bg_tasks} ${blocks()}`);
  ok(!restart.busy(db, id).some((b) => b.id === id), '#688 except the chat that restarts');
  agent.reportLostTasks();
  ok(has(id, /^The background task ended with the restart of Steward\.$/) && row(id).bg_tasks === 0 && !blocks(), '#688 the start after it says so, once');
  await cli.processOf(id).stop();
}
{
  const id = await withTask();
  await cli.processOf(id).stop();
  await until(() => !agent.taskRunning(id));
  ok(row(id).bg_tasks === 0, '#688 a task that ends is not counted');
}

// ---------- #684: tools the runner cannot wait for ----------
/** @type {Record<string, [object, boolean]>} */
const ROWS = { 'an item sub-chat': [{ parent: 'p', plan_point: 3 }, true], 'item 0': [{ parent: 'p', plan_point: 0 }, true], 'a main chat': [{}, false], 'another sub-chat': [{ parent: 'p' }, false], 'a scheduled task': [{ planning: 'x' }, false] };
for (const [name, [g, off]] of Object.entries(ROWS)) {
  const list = disallowedFor({ id: 'none', ...g }, ['WebSearch']);
  ok(['ScheduleWakeup', 'CronCreate'].every((t) => list.includes(t) === off) && list.includes('WebSearch'), `#684 ${name}: alarm tools ${off ? 'off' : 'on'}`, list.join(','));
}

// ---------- #683: a background task longer than the maximum ----------
for (const unattended of [false, true]) {
  const lines = [];
  const bg = createBackgroundWait({ agent: { taskRunning: () => true }, report: (_p, t) => lines.push(typeof t === 'string' ? t : t.s), keepRun() {}, sendState() {} }, () => unattended);
  const run = { parent: 'p' }, slot = { current: 1, sub: 's' }, later = BACKGROUND_MAX_MS * 3;
  ok(bg.hold(run, slot, { status: 'done' }, 'still building', 0), `#683 ${unattended ? 'unattended' : 'attended'}: the item waits`);
  const waits = [bg.watch(run, slot, 'done', later), bg.watch(run, slot, 'done', later + 1000)];
  const warned = lines.filter((l) => /⚠ item \{n\}/.test(l)).length;
  if (unattended) ok(warned === 0 && !bg.watch(run, slot, 'done', later + 3 * 60_000), '#683 unattended: judged after the maximum, as before');
  else ok(waits.every(Boolean) && warned === 1 && bg.hold(run, slot, { status: 'done' }, 'still', later), '#683 attended: keeps waiting and says so once', lines.join('|'));
}

// ---------- #791: pause while something still runs ----------
for (const [name, busy, task, expect] of [['a running turn', true, false, 'pending'], ['only a background task', false, true, 'pending'], ['both', true, true, 'pending'], ['nothing', false, false, 'paused']]) {
  const now = { busy, task };
  const run = { parent: 'p', slots: [] }, slot = { current: 1, sub: 's' };
  run.slots.push(slot);
  const pause = createPause({ report() {}, keepRun() {}, sendState() {}, agent: { isBusy: () => now.busy, taskRunning: () => now.task } }, () => ({ run, slot }));
  pause.pause('s');
  ok(slot.paused === expect, `#791 pause with ${name}: ${expect}`, slot.paused);
  if (expect !== 'pending') continue;
  now.busy = false;
  if (task) {
    ok(pause.onTurn(run, slot, {}) && slot.paused === 'pending', `#791 ${name}: a turn that leaves the task running keeps it pending`);
    ok(pause.watch(run, slot, true) && slot.paused === 'pending', `#791 ${name}: the watchdog leaves it alone`);
  }
  now.task = false;
  ok(pause.watch(run, slot, true) && slot.paused === 'paused', `#791 ${name}: paused once nothing runs`, slot.paused);
}

for (const g of db.prepare('SELECT id FROM conversations').all()) await cli.processOf(g.id)?.stop();
server.close?.();
done();
