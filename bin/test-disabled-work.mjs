#!/usr/bin/env node
// #767: disabling an account ends what still runs in the chats of that user, in every way it can run, and touches nobody
// else's: a turn, its queue, a background task, a turn that has no process yet, a question that waits, a work plan with its
// items. By the page Users, by `steward user disable` over the internal socket, and at the next start of Steward when it was
// not running. The real chat engine against bin/fixtures/fake-claude-control.mjs. Usage: node bin/test-disabled-work.mjs
import './fixtures/env.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { planData, counter, makeUser, until } from './fixtures/harness.mjs';
import { chatEngine } from './fixtures/chat-engine.mjs';

const { tmp, plans } = planData('disabled-work', { parallel: 1 });
const { ok, done } = counter();
const { db, cli, agent, W, state, msgs, idle, sleep, server } = await chatEngine(tmp, { FAKE_BG_MS: '60000', FAKE_SLOW_MS: '60000' });
const { config } = await import('../lib/config.js');
const auth = await import('../lib/auth.js');
const users = await import('../lib/users.js');
const restart = await import('../lib/restart.js');
const { routes: userRoutes } = await import('../lib/users-routes.js');
const { stopWorkOf } = await import('../lib/disabled-work.js');
const { roleHook } = await import('../lib/roles.js');
const { hookOptions } = await import('./fixtures/harness.mjs');
const { default: Fastify } = await import('fastify');

const LINE = /^■ Stopped: the account of the user of this chat was disabled\.$/;
const boss = makeUser(db, 'boss', 'admin');
const app = Fastify(); app.addHook('preHandler', roleHook(hookOptions(auth, agent))); userRoutes(app); await app.ready();
const patch = (name, body) => app.inject({ method: 'PATCH', url: `/api/users/${name}`, payload: body, headers: { cookie: boss.cookie } });
const intern = await restart.startIntern({ 'user-disabled': ({ name }) => { const { plans: p, chats } = stopWorkOf(String(name || '')); return { plans: p, chats }; } }, { checkMs: 3_600_000 });
const steward = (...args) => new Promise((ready) => {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'steward.js'), ...args], { env: process.env });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => ready({ code, out }));
});

const item = (t, after) => `- [ ] ${t}\n  Na: ${after}\n  Last: klein (~0,1 M) · subchat\n  Machines: ${config.self.name}\n`;
let count = 0;
const runRow = (parent) => db.prepare('SELECT status, results FROM workplan_runs WHERE parent = ?').get(parent);
const subs = (parent) => db.prepare('SELECT id FROM conversations WHERE parent = ?').all(parent).map((r) => r.id);
function planOf(owner) {
  const name = `d${++count}`;
  fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\nOnbewaakt: ja\n\n${item('SLOW one', 'geen')}${item('SLOW two', '1')}`);
  const parent = agent.fresh('all', 'claude-opus-5-6', '', { owner });
  W.start(parent, name);
  return parent;
}
// Every way work can run in a chat. → { id, runs: is it still going on? }
const WORK = {
  'a turn with a queue': async (owner) => {
    const id = agent.fresh('all', 'claude-opus-5-6', '', { owner });
    agent.send(id, 'SLOW one'); await until(() => state(id).p?.busy); agent.send(id, 'second in the queue');
    return { id, runs: () => agent.isBusy(id) || state(id).queue.length > 0 };
  },
  'a turn that has no process yet': async (owner) => { const id = agent.fresh('all', 'claude-opus-5-6', '', { owner }); agent.send(id, 'SLOW start'); return { id, runs: () => agent.isBusy(id) }; },
  'a background task without a turn': async (owner) => {
    const id = agent.fresh('all', 'claude-opus-5-6', '', { owner });
    agent.send(id, 'BGSTAY'); await until(() => idle(id) && agent.taskRunning(id));
    return { id, runs: () => agent.taskRunning(id) || Boolean(cli.processOf(id)?.alive) };
  },
  'a work plan': async (owner) => { const id = planOf(owner); await until(() => subs(id).some((s) => state(s).p?.busy)); return { id, runs: () => Boolean(W.state(id)) || subs(id).some((s) => agent.isBusy(s)) }; },
};
const WAYS = {
  'the page Users': async (name) => { const r = await patch(name, { disabled: true }); ok(r.statusCode === 200, 'the page answers', `${r.statusCode} ${r.body.slice(0, 100)}`); },
  'steward user disable': async (name) => { const r = await steward('user', 'disable', name); ok(r.code === 0 && /Stopping 1 work plan\(s\) and 3 other chat\(s\)/.test(r.out), 'the command says what it stops', r.out.trim()); },
};

const bystander = makeUser(db, 'bystander', 'user');
const others = await Promise.all(Object.values(WORK).map((start) => start(bystander.id)));
for (const [way, disable] of Object.entries(WAYS)) {
  const name = `victim${++count}`, victim = makeUser(db, name, 'user');
  const work = Object.fromEntries(await Promise.all(Object.entries(WORK).map(async ([what, start]) => [what, await start(victim.id)])));
  ok(Object.values(work).every((w) => w.runs()), `${way}: everything runs before`, Object.entries(work).filter(([, w]) => !w.runs()).map(([k]) => k).join());
  await disable(name);
  await until(() => Object.values(work).every((w) => !w.runs()), 15_000);
  for (const [what, w] of Object.entries(work)) {
    ok(!w.runs(), `${way}: ${what} is stopped`);
    ok(msgs(w.id, 'system').filter((m) => LINE.test(m.text)).length === 1, `${way}: ${what}: one line says why`, msgs(w.id, 'system').map((m) => m.text).join(' | ').slice(-300));
  }
  const parent = work['a work plan'].id;
  await sleep(300);
  ok(runRow(parent).status === 'stopped' && subs(parent).length === 1, `${way}: the plan ends as stopped and starts no other item`, `${runRow(parent).status} ${subs(parent).length}`);
  const sentAfter = msgs(work['a turn with a queue'].id, 'user').map((m) => m.text);
  ok(!sentAfter.includes('second in the queue'), `${way}: the queued message is not sent`, sentAfter.join('|'));
  ok(others.every((w) => w.runs()), `${way}: the work of another user goes on`);
}

// Nothing is stopped without a disabled account behind it.
{
  const r = stopWorkOf('bystander'), none = stopWorkOf('nobody');
  ok(r.plans + r.chats + none.plans + none.chats === 0 && others.every((w) => w.runs()), 'an active or unknown user: nothing is stopped');
  ok((await patch('bystander', { disabled: false })).statusCode === 200 && others.every((w) => w.runs()), 'enabling stops nothing');
  ok((await restart.sendIntern({ kind: 'user-disabled', name: 'bystander' })).plans === 0 && others.every((w) => w.runs()), 'the internal socket stops nothing for an active user');
}
// `steward user disable` while Steward is not running, or does not know the action yet.
{
  await intern.close();
  makeUser(db, 'later', 'user');
  const r = await steward('user', 'disable', 'later');
  ok(r.code === 0 && /not running/.test(r.out) && users.byName(db, 'later').disabled === 1, 'without a running Steward the account is disabled and the command says so', r.out.trim());
  const old = await restart.startIntern({}, { checkMs: 3_600_000 });
  makeUser(db, 'older', 'user');
  const o = await steward('user', 'disable', 'older');
  ok(o.code === 1 && /NOT stopped/.test(o.out) && users.byName(db, 'older').disabled === 1, 'a Steward that does not know the action: disabled, and the command says that the work goes on', o.out.trim());
  await old.close();
}
for (const w of others) { await W.stop(w.id); await agent.stop(w.id); agent.endProcess(w.id, 'end of the test'); }
await until(() => others.every((w) => !w.runs()), 10_000);
await app.close(); await server.close();
done();
