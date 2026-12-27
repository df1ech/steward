#!/usr/bin/env node
// A turn that the CLI starts itself is a real turn (audit 1.87, bundle 4b): busy and stoppable, its usage counted, what
// runs on the process ends with it, the idle clock leaves a process with a background task alone, and a work plan item
// whose turn ends with such a task is judged after the CLI's own turn. Against bin/fixtures/fake-claude-control.mjs.
// Covers lib/agent/loose.js and lib/workplan/background.js.
// Usage: node bin/test-loose-turn.mjs   (throwaway database and folders)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('loose-turn');
const dir = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };
const plans = dir('workplans');
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude-control.mjs');
Object.assign(process.env, {
  STEWARD_CLAUDE_BIN: fake, STEWARD_PERMISSION: path.join(tmp, 'run', 'perm.sock'), STEWARD_PROJECTS: dir('projects'), STEWARD_WORKPLANS: plans,
  STEWARD_HANDOFF: dir('handoff'), STEWARD_MEMORY: dir('memory'), STEWARD_MEASUREMENTS: path.join(tmp, 'metingen.csv'), STEWARD_REPORTS: dir('reports'),
});
delete process.env.STEWARD_SESSION_STOP; delete process.env.STEWARD_SESSION_SERIAL; delete process.env.STEWARD_LIMIT_SINCE;
const { ok, done } = counter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(25); } return false; };

const { db } = await import('../lib/db.js');
const cli = await import('../lib/cli.js');
const agent = await import('../lib/agent.js');
const W = await import('../lib/workplan.js');
const { looseMessage } = await import('../lib/agent/loose.js');
const { state, onTurnReady } = await import('../lib/agent/state.js');
W.inject({ notifyHA: () => {} });
W.init();
const server = await agent.startPermission({ socket: process.env.STEWARD_PERMISSION });
const ends = [];
onTurnReady((id, end) => ends.push({ id, ...end }));

const row = (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
const msgs = (id, role) => agent.retrieve(id).messages.filter((m) => !role || m.role === role);
const answered = (id, part) => msgs(id, 'assistant').some((m) => m.text.includes(part));
const idle = (id) => agent.statusOf(id) === 'done' && !state(id).turn && !state(id).loose;
const chat = () => agent.fresh('all', '');
const ownRunning = (id) => Boolean(state(id).loose) && msgs(id, 'action').length > 0;

// ---------- 4-3: busy, stoppable, messages wait; 4-10: tokens and cost ----------
{
  process.env.FAKE_LOOSE_MS = '900';
  const id = chat();
  agent.send(id, 'LOOSE');
  ok(await until(() => ownRunning(id)), '4-3 the turn of the CLI starts');
  ok(agent.statusOf(id) === 'busy' && row(id).turn === 'busy', '4-3 the chat is busy, also for a calm restart', `${agent.statusOf(id)}/${row(id).turn}`);
  const before = ends.filter((e) => e.id === id).length;
  ok(agent.send(id, 'queued meanwhile').inQueue, '4-3 a message waits for it');
  ok(await until(() => answered(id, 'loose done')) && await until(() => answered(id, 'queued meanwhile') && idle(id)), '4-3 it ends and the queue runs');
  ok(ends.filter((e) => e.id === id).length > before, '4-3 the listeners hear the end of the turn');
  const turns = db.prepare('SELECT input, output, cost FROM usage_turns WHERE conversation = ? AND cost > 0').all(id);
  ok(row(id).tokens >= 1500 && row(id).cost >= 0.25 && turns.length === 1 && turns[0].input === 1000, '4-10 tokens, cost and the usage row of the turn are counted', JSON.stringify([row(id).tokens, row(id).cost, turns]));
}
{
  process.env.FAKE_LOOSE_MS = '20000';
  const id = chat();
  agent.send(id, 'LOOSE');
  await until(() => ownRunning(id));
  const p = cli.processOf(id);
  ok(await agent.stop(id), '4-3 stop works on a turn of the CLI');
  ok(await until(() => idle(id)) && p.alive && !p.stopped, '4-3 it is interrupted softly: the process stays', agent.statusOf(id));
  ok(!msgs(id, 'error').length, '4-3 no error line after a stop');
}

// ---------- 4-3: a steered message that gets its own turn ----------
{
  const id = chat();
  agent.send(id, 'STEERLATE');
  await until(() => state(id).p?.busy);
  agent.steerText(id, 'also do this');
  const atEnd = [];
  onTurnReady((c) => { if (c === id) atEnd.push(answered(id, 'the late steer is handled')); });
  ok(await until(() => answered(id, 'ANSWER:STEERLATE')) && agent.statusOf(id) === 'busy', '4-3 the chat stays busy until the steered message is handled', agent.statusOf(id));
  ok(await until(() => idle(id)) && answered(id, 'the late steer is handled'), '4-3 the own turn of the steered message is part of the work');
  ok(atEnd.length === 1 && atEnd[0] === true, '4-3 one end report, after that answer', JSON.stringify(atEnd));
}

// ---------- a result on its own is counted, nothing more ----------
{
  const id = chat();
  agent.send(id, 'hello');
  await until(() => idle(id));
  const before = ends.length, tokens = row(id).tokens;
  looseMessage(id, { type: 'result', subtype: 'error_during_execution', usage: { input_tokens: 7, output_tokens: 0 } }, cli.processOf(id));
  ok(idle(id) && ends.length === before && row(id).tokens === tokens + 7, '4-10 a late result is counted without a new turn', `${agent.statusOf(id)} ${row(id).tokens - tokens}`);
}

// ---------- 4-9: the process disappears ----------
{
  const id = chat();
  agent.send(id, 'AGENTBG BGSTAY');
  await until(() => idle(id));
  const sub = () => db.prepare('SELECT id, switches FROM conversations WHERE parent = ?').get(id);
  ok(state(id).tasks.get('bg1')?.status === 'busy' && agent.statusOf(sub().id) === 'busy', '4-9 a task and a sub-agent run after the turn');
  cli.processOf(id).p.kill('SIGKILL');
  ok(await until(() => state(id).tasks.get('bg1')?.status !== 'busy'), '4-9 the task ends with the process');
  ok(await until(() => agent.statusOf(sub().id) === 'done') && JSON.parse(sub().switches).fork.status === 'stopped', '4-9 the sub-agent chat is not left busy', sub().switches);
}
{
  process.env.FAKE_LOOSE_MS = '20000';
  const id = chat();
  agent.send(id, 'LOOSE');
  await until(() => ownRunning(id));
  cli.processOf(id).p.kill('SIGKILL');
  ok(await until(() => agent.statusOf(id) === 'error' && !state(id).loose), '4-9 a turn of the CLI ends with its process', agent.statusOf(id));
}

// ---------- 4-6: the idle clock ----------
{
  /** @type {string | false} */
  let why = 'working';
  let cut = 0;
  const p = new cli.Process({ bin: fake, inactiveMs: 200, busyMaxMs: 900, keepOpen: () => why, cutOff: () => { cut++; } });
  for await (const _m of p.turn('hello', { uuid: 'u1' })) { /* the turn */ }
  await sleep(600);
  ok(p.alive && !p.closing, '4-6 a process with a running task stays open past the clock');
  ok(await until(() => !p.alive, 3000) && cut === 1, '4-6 after the upper bound it closes, and says so', String(cut));
  const q = new cli.Process({ bin: fake, inactiveMs: 200, keepOpen: () => why, cutOff: () => { cut++; } });
  why = 'waiting';
  for await (const _m of q.turn('hello', { uuid: 'u2' })) { /* the turn */ }
  await sleep(600);
  ok(q.alive, '4-6 an open question keeps it open');
  why = false;
  ok(await until(() => !q.alive, 3000) && cut === 1, '4-6 then it closes as usual');
}

// ---------- 6-H4: a work plan item that ends with a background task ----------
{
  process.env.FAKE_BG_MS = '900';
  fs.writeFileSync(path.join(plans, 'bgplan.md'), '# Werkplan: bgplan\n\nOnbewaakt: ja\n\n- [ ] BG build\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: lokaal\n');
  const parent = agent.fresh('all', 'main', '');
  W.start(parent, 'bgplan');
  const subs = () => db.prepare('SELECT id FROM conversations WHERE parent = ?').all(parent);
  ok(await until(() => subs().length && answered(subs()[0].id, 'still running')), '6-H4 the first turn ends with the task running');
  await sleep(150);
  ok(W.planOf(subs()[0].id)?.wait === 'background' && !msgs(parent).some((m) => /✗ item/.test(m.text)), '6-H4 the item waits', JSON.stringify(W.planOf(subs()[0].id)));
  ok(await until(() => !W.state(parent), 10000), '6-H4 the plan ends after the turn of the CLI', JSON.stringify(W.state(parent)));
  ok(subs().length === 1 && /- \[x\]/.test(fs.readFileSync(path.join(plans, 'bgplan.md'), 'utf8')), '6-H4 done in the same sub-chat, ticked off', `${subs().length}\n${msgs(parent).map((m) => m.text).join('\n')}`);
}

server.close();
for (const g of db.prepare('SELECT id FROM conversations').all()) await cli.processOf(g.id)?.close(500);
done();
