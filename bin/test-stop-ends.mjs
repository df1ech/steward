#!/usr/bin/env node
// A stop is the end (audit 1.95, #660 #661): after Stop or the emergency brake the CLI starts nothing that still waited, and
// an item of a work plan that ends without ✓ leaves no background task, no process and no sub-chat working.
// The real chat engine and runner against bin/fixtures/fake-claude-control.mjs.
// Usage: node bin/test-stop-ends.mjs   (throwaway database and folders)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planData, counter, until } from './fixtures/harness.mjs';

const { tmp, plans } = planData('stop-ends', { parallel: 12 });
Object.assign(process.env, { STEWARD_CLAUDE_BIN: path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude-control.mjs'),
  FAKE_LATE_GAP_MS: '2500', FAKE_LOOSE_MS: '20000', FAKE_BG_MS: '2000' });
for (const name of ['projects', 'handoff', 'memory']) { const d = path.join(tmp, name); fs.mkdirSync(d); process.env[`STEWARD_${name.toUpperCase()}`] = d; }
const { ok, done } = counter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { db } = await import('../lib/db.js');
const cli = await import('../lib/cli.js');
const agent = await import('../lib/agent.js');
const W = await import('../lib/workplan.js');
const Sup = await import('../lib/workplan/supervise-sub.js');
const { config } = await import('../lib/config.js');
const { state } = await import('../lib/agent/state.js');
W.inject({ notifyHA: () => {} });
W.init(); W.recover();
const server = await agent.startPermission({ socket: process.env.STEWARD_PERMISSION });

const msgs = (id, role) => agent.retrieve(id).messages.filter((m) => !role || m.role === role);
const has = (id, re) => msgs(id).some((m) => re.test(m.text));
const actions = (id) => msgs(id, 'action').length;
const idle = (id) => agent.statusOf(id) === 'done' && !state(id).turn && !state(id).loose;
const row = (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);

// ---------- #660: what waits in the CLI when the stop comes ----------
const hanging = (id) => until(() => state(id).p?.busy && state(id).tasks?.get('task1')?.status === 'busy');
const WAITING = {
  'a steered message': { text: 'HANG KEEPSTEER', ready: async (id) => { await hanging(id); agent.steerText(id, 'also restart it'); await sleep(200); }, dropped: /also restart it/ },
  'a finished task': { text: 'HANG TASKDONE', ready: hanging, unseen: true },
  'a steered message after the turn': { text: 'STEERLATE', dropped: /also restart it/,
    ready: async (id) => { await until(() => state(id).p?.init); agent.steerText(id, 'also restart it'); await until(() => state(id).loose?.owns); } },
  'a message behind a turn of the CLI': { text: 'BEHIND it', ready: (id) => until(() => actions(id) === 1), dropped: /BEHIND it/ },
  'nothing': { text: 'HANG', ready: hanging, quiet: true },
  'nothing, a turn of the CLI': { text: 'LOOSE', ready: (id) => until(() => state(id).loose?.owns && actions(id) === 1), quiet: true },
};
const STOPS = { Stop: (id) => agent.stop(id), 'emergency brake': (id) => agent.send(id, 'stop') };
async function stopCase(kind, c, how, name) {
  const label = `#660 ${name}, ${how} with ${kind}`;
  const id = agent.fresh('all', '');
  agent.send(id, c.text);
  await c.ready(id);
  const p = cli.processOf(id), before = actions(id);
  await STOPS[how](id);
  const ended = await until(() => idle(id) && (how === 'Stop' || has(id, /ANSWER:.*stop/s)), 15_000);
  await sleep(900); // longer than the CLI needs to start what still waits
  ok(ended && actions(id) === before && idle(id), `${label}: nothing starts any more`, `${agent.statusOf(id)}, ${actions(id) - before} new action(s)`);
  const soft = name === 'current CLI' || Boolean(c.quiet);
  ok(p.alive === soft && !msgs(id, 'error').length, `${label}: ${soft ? 'the process stays' : 'the process is stopped'}, no error line`, `${p.alive} ${msgs(id, 'error').map((m) => m.text)}`);
  const lines = msgs(id, 'system').filter((m) => /^Not handled because of the stop/.test(m.text));
  ok(c.dropped ? lines.length === 1 && c.dropped.test(lines[0].text) : lines.length === 0, `${label}: the chat ${c.dropped ? 'says what was dropped' : 'mentions no dropped message'}`, JSON.stringify(lines.map((l) => l.text)));
}
// An older CLI cannot be asked about a waiting task notification (unseen).
for (const [name, old] of [['current CLI', ''], ['CLI without cancel_queued', '1'], ['CLI without a receipt', '2']]) {
  if (old) process.env.FAKE_OLD_INTERRUPT = old;
  const cases = Object.entries(WAITING).filter(([, c]) => !old || !(c.unseen || (old === '2' && c.text === 'BEHIND it')));
  await Promise.all(cases.flatMap(([kind, c]) => Object.keys(STOPS).map((how) => stopCase(kind, c, how, name))));
}
delete process.env.FAKE_OLD_INTERRUPT;

// ---------- #661: an item that ends without ✓ ----------
const subsOf = (parent) => db.prepare('SELECT id FROM conversations WHERE parent = ? ORDER BY rowid').all(parent).map((r) => r.id);
const taskBusy = (id) => [...(state(id).tasks?.values() || [])].some((t) => t.status === 'busy');
const REASON = /^The background task ".+" was ended: work plan item 1 ended without ✓$/;
function startPlan(name, title, extra = '') {
  fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n- [ ] ${title}\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: ${config.self.name}\n${extra}`);
  const parent = agent.fresh('all', 'auto', '');
  W.start(parent, name);
  return parent;
}
const waits = (sub) => until(() => W.planOf(sub)?.wait === 'background' && idle(sub));
const works = (sub) => until(() => state(sub).p?.busy && taskBusy(sub));
const stopPlan = (parent) => W.stop(parent);
const stopItem = (parent, sub) => Sup.toolSubControl(parent, { sub, action: 'stop' });
/** @type {[string, string, ((sub: string) => Promise<boolean>) | null, ((parent: string, sub: string) => Promise<any>) | null, string, string?][]} */
const ENDS = [
  ['the plan is stopped, the item waits for its task', 'BG build', waits, stopPlan, 'stopped'],
  ['the item is stopped, it waits for its task', 'BG build', waits, stopItem, 'stopped'],
  ['the plan is stopped during a turn', 'HANG on', works, stopPlan, 'stopped'],
  ['the item is stopped during a turn', 'HANG on', works, stopItem, 'stopped'],
  ['Stop in the sub-chat itself', 'HANG on', works, (_parent, sub) => agent.stop(sub), 'stopped'],
  ['RESULT: FAILED while a task runs', 'BGFAIL build', null, null, 'failed'],
  ['a red check while a task runs', 'BGDONE build', null, null, 'failed', '  Check: test -f /nonexistent-stop-ends\n'],
];
await Promise.all(ENDS.map(async ([label, title, ready, end, outcome, extra], i) => {
  const parent = startPlan(`ends-${i}`, title, extra);
  await until(() => subsOf(parent).length && cli.processOf(subsOf(parent)[0]));
  const [sub] = subsOf(parent), p = cli.processOf(sub);
  let beside = false;
  if (end) { await ready(sub); await end(parent, sub); } else {
    await until(() => subsOf(parent).length > 1);
    beside = p.alive;
  }
  ok(await until(() => !W.state(parent), 15_000) && !beside, `#661 ${label}: the plan ends${end ? '' : ', the next attempt did not start beside it'}`, JSON.stringify(W.state(parent)));
  ok(JSON.parse(db.prepare('SELECT results FROM workplan_runs WHERE parent = ?').get(parent).results)[0].outcome === outcome, `#661 ${label}: ${outcome}`);
  const count = actions(sub);
  ok(await until(() => subsOf(parent).every((id) => !cli.processOf(id)?.alive && !taskBusy(id)), 3000), `#661 ${label}: process and task are gone`);
  await sleep(2300); // longer than the task would have needed (FAKE_BG_MS)
  ok(subsOf(parent).every(idle) && actions(sub) === count && !has(sub, /Built\./), `#661 ${label}: the sub-chat does not go on`, `${agent.statusOf(sub)}, ${actions(sub) - count} new`);
  ok(msgs(sub, 'system').filter((m) => REASON.test(m.text)).length === 1 && !msgs(sub, 'error').length, `#661 ${label}: the sub-chat says why its task ended`, msgs(sub, 'system').map((m) => m.text).join(' | '));
}));
{ // the session stays, and what is done or not ours is left alone
  const parent = startPlan('ends-later', 'BG build');
  await until(() => subsOf(parent).length); const [sub] = subsOf(parent);
  await waits(sub); await W.stop(parent);
  const session = row(sub).sdk_session;
  agent.send(sub, 'hello again');
  ok(await until(() => has(sub, /ANSWER:hello again/) && idle(sub)) && Boolean(session), '#661 a message to the stopped sub-chat still works, in its own session');
  const good = startPlan('ends-done', 'BGDONE build');
  await until(() => !W.state(good));
  const [ready] = subsOf(good);
  ok(cli.processOf(ready)?.alive && taskBusy(ready), '#661 an item with ✓ keeps its process and its task');
  const own = agent.fresh('all', '');
  agent.send(own, 'HANG');
  await works(own);
  ok(agent.endProcess(own, 'x') === null && cli.processOf(own).alive && agent.statusOf(own) === 'busy', '#661 a turn of the user is not ended');
  ok(agent.endProcess(agent.fresh('all', ''), 'x') === null, '#661 a chat without a process: nothing to end');
}

server.close();
await Promise.all(db.prepare('SELECT id FROM conversations').all().map((g) => cli.processOf(g.id)?.stop()));
done();
