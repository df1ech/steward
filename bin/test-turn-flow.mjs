#!/usr/bin/env node
// The course of a turn and its CLI process (audit 1.87, bundles 4a and 4c): interrupt and queue, errors that must not take
// Steward down, background tasks after a turn, early stop, rewind, model switch, checkpoints of sub-agents, work plan and
// context question, terminal import, fork tree, sub-agent transcripts and the brake/start phrases. Against a fake CLI
// (bin/fixtures/fake-claude-control.mjs), throwaway database and folders. Usage: node bin/test-turn-flow.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('turn-flow');
const dir = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };
const projects = dir('projects'), plans = dir('workplans'), files = dir('files');
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude-control.mjs');
const argsLog = path.join(tmp, 'args.log'), frames = path.join(tmp, 'frames.log'), socket = path.join(tmp, 'run', 'perm.sock');
Object.assign(process.env, {
  STEWARD_CLAUDE_BIN: fake, STEWARD_PERMISSION: socket, STEWARD_PROJECTS: projects, STEWARD_WORKPLANS: plans,
  STEWARD_HANDOFF: dir('handoff'), STEWARD_MEMORY: dir('memory'), FAKE_ARGS: argsLog, FAKE_LOG: frames, FAKE_INTERRUPT_DELAY: '40',
});
const { ok, done } = counter();
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const collect = async (turn) => { const rows = []; for await (const m of turn) rows.push(m); return rows; };
const fails = async (fn) => { try { await fn(); return ''; } catch (e) { return e.message; } };

const { db } = await import('../lib/db.js');
const cli = await import('../lib/cli.js');
const agent = await import('../lib/agent.js');
const { state, onTurnReady, turnListeners } = await import('../lib/agent/state.js');
const { PROJECT, copyUntil, rules } = await import('../lib/transcript.js');
const { PLANS_DIR, PROJECTS_DIR } = await import('../lib/paths.js');
if (PLANS_DIR.replace(/\/$/, '') !== plans || PROJECTS_DIR !== projects) { console.error('FAIL the test folders are not in use'); process.exit(1); }
const server = await agent.startPermission({ socket });
const asked = [];
agent.subscribe((e) => { if (e.kind === 'permission') asked.push(e.data); });
const ends = [];
onTurnReady((id, end) => ends.push({ id, ...end }));

const msgs = (id, role) => agent.retrieve(id).messages.filter((m) => !role || m.role === role);
const answered = (id, part) => msgs(id, 'assistant').some((m) => m.text.includes(part));
const idle = (id) => agent.statusOf(id) === 'done';
const run = async (id, text, ms) => { agent.send(id, text); return until(() => idle(id) && !state(id).turn, ms); };
const chat = () => agent.fresh('all', '');

// ---------- 4-2: the interrupt waits for its own turn, not for the next one on the same process ----------
{
  const p = new cli.Process({ bin: fake, env: { FAKE_SLOW_MS: '1200' } });
  const first = collect(p.turn('HANG', { uuid: 'u1' }));
  await until(() => p.init);
  const interrupted = p.interrupt(4000, 500);
  await first;
  const second = collect(p.turn('SLOW next', { uuid: 'u2' }));
  ok(await interrupted === 'soft', '4-2 the interrupt ends soft while the next turn already runs');
  const rows = await second.catch(() => []);
  ok(rows.find((m) => m.type === 'result')?.result === 'ANSWER:SLOW next' && p.alive && !p.stopped, '4-2 the next turn is not aborted');
  await p.close();
}

// ---------- 4-5: one error does not stop the process of Steward ----------
{
  const logged = [];
  const p = new cli.Process({ bin: fake, loose: () => { throw new Error('database is locked'); }, event: (_kind, t) => logged.push(t) });
  await collect(p.turn('LOOSE', { uuid: 'u1' }));
  ok(await until(() => logged.some((t) => t.includes('database is locked'))) && p.alive, '4-5 a failing loose message is logged, nothing crashes');
  await p.close();

  const locked = dir('locked');
  fs.writeFileSync(path.join(locked, 'sess.jsonl'), `${JSON.stringify({ sessionId: 'sess', uuid: 'x' })}\n`);
  fs.chmodSync(locked, 0o500);
  const why = await fails(() => copyUntil('sess', null, locked));
  fs.chmodSync(locked, 0o700);
  if (process.getuid?.() !== 0) ok(/EACCES|permission/i.test(why), '4-5 a transcript copy that cannot be written is an ordinary error', why);
}

// ---------- 4-20: U+2028 is part of a line, not the end of it ----------
{
  const p = new cli.Process({ bin: fake });
  const rows = await collect(p.turn('UNI', { uuid: 'u1' }));
  ok(rows.find((m) => m.type === 'result')?.result === 'one\u2028two\u2029three', '4-20 the answer with U+2028 arrives');
  await p.close();
  const map = dir('uni');
  fs.writeFileSync(path.join(map, 's1.jsonl'), `${JSON.stringify({ sessionId: 's1', uuid: 'u', t: 'a\u2028b' })}\n`);
  const copy = await copyUntil(await copyUntil('s1', null, map), 'u', map);
  let seen = 0;
  await rules(path.join(map, `${copy}.jsonl`), (r) => { if (JSON.parse(r).t === 'a\u2028b') seen++; });
  ok(seen === 1, '4-20 a copy of a copy keeps the line with U+2028');
}

// ---------- 4-4: an error while handling a message also stops the CLI ----------
{
  const id = chat();
  agent.send(id, 'BROKEN');
  ok(await until(() => agent.statusOf(id) === 'error'), '4-4 the turn ends with an error');
  ok(cli.processOf(id)?.busy === false, '4-4 and the CLI is no longer working on it');
  ok(await run(id, 'after broken') && answered(id, 'after broken'), '4-4 the chat goes on');
}

// ---------- 4-11: stop before the process exists starts no process ----------
{
  const id = chat();
  const before = fs.existsSync(argsLog) ? fs.readFileSync(argsLog, 'utf8').length : 0;
  agent.send(id, 'never sent');
  await agent.stop(id);
  await until(() => idle(id) && !state(id).turn);
  await sleep(300);
  ok(!cli.processOf(id) && fs.readFileSync(argsLog, 'utf8').length === before, '4-11 no CLI process after an early stop');
}

// ---------- 4-7, 4-8: a soft stop leaves the background task, and it can be stopped afterwards ----------
{
  const id = chat();
  agent.send(id, 'HANG');
  await until(() => state(id).tasks?.get('task1'));
  await agent.stop(id);
  await until(() => idle(id) && !state(id).turn);
  ok(state(id).tasks.get('task1')?.status === 'busy', '4-7 the task still shows as running after the stop', state(id).tasks.get('task1')?.status);
  ok(msgs(id, 'system').some((m) => m.text.includes('still running')), '4-7 and the chat says so');
  await run(id, 'next one');
  ok(state(id).tasks.get('task1')?.status === 'busy', '4-7 it stays in the panel during the next turn');
  const why = await fails(() => agent.stopTask(id, 'task1'));
  ok(!why && state(id).tasks.get('task1')?.status === 'stopped', '4-8 the task is stopped after the turn', why);
}

// ---------- 4-1: a question in a turn that the CLI started itself ----------
{
  const id = agent.fresh('ask', '');
  agent.send(id, 'LOOSE');
  await until(() => msgs(id, 'action').length);
  const before = asked.length;
  const c = net.connect(socket);
  c.write(`${JSON.stringify({ id: 1, conversation: id, tool_name: 'Bash', input: { command: 'touch /tmp/x' } })}\n`);
  await until(() => asked.length > before);
  ok(agent.statusOf(id) === 'waiting', '4-1 the question shows');
  ok(agent.send(id, 'queued meanwhile').inQueue, '4-1 a message waits behind the question');
  agent.decision(asked.at(-1).id, false, null, 'test');
  ok(await until(() => answered(id, 'queued meanwhile') && idle(id)), '4-1 after the answer the chat is free and the queue runs', agent.statusOf(id));
  c.destroy();
}

// ---------- 4-13, 5-7: rewind and model switch ----------
{
  const id = chat();
  await run(id, 'first');
  await run(id, 'second');
  const rows = msgs(id, 'user');
  const uuid = rows[1].details.uuid;
  const session = db.prepare('SELECT sdk_session FROM conversations WHERE id = ?').get(id).sdk_session;
  const parent = rows[0].details.uuid;
  fs.writeFileSync(path.join(PROJECT, `${session}.jsonl`), [{ sessionId: session, uuid: parent, parentUuid: null }, { sessionId: session, uuid, parentUuid: parent }].map((x) => `${JSON.stringify(x)}\n`).join(''));
  // #710: the line about a file that was put back for this rewind is written after the chosen message and must stay.
  db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, 'system', 'put back', ?)").run(id, Date.now(), JSON.stringify({ checkpoint: { path: '/x', copy: '/y' } }));
  const rewinding = agent.rewind(id, rows[1].id);
  const sent = agent.send(id, 'stop, sent during the rewind');
  ok(sent.inQueue && !sent.braked, '4-13 a message during a rewind waits', JSON.stringify(sent));
  ok(/still working/.test(await fails(() => agent.rewind(id, rows[1].id))), '4-13 a second rewind is refused');
  ok(/still working/.test(await fails(() => agent.setModel(id, 'lokaal-qwen4'))), '5-7 no model switch during a rewind');
  await rewinding;
  ok(msgs(id, 'system').some((m) => m.text === 'put back' && m.details.checkpoint.copy === '/y'), '#710 the restore line survives the rewind');
  ok(await until(() => answered(id, 'during the rewind') && idle(id)) && !msgs(id, 'user').some((m) => m.text === 'second'), '4-13 it runs after the rewind');

  agent.send(id, 'HANG');
  await until(() => state(id).p);
  ok(/still working/.test(await fails(() => agent.setModel(id, 'lokaal-qwen4'))), '5-7 no switch to the local model during a turn');
  ok(!await fails(() => agent.setModel(id, undefined, 'high')), '5-7 the effort can still change');
  await agent.stop(id);
  await until(() => idle(id) && !state(id).turn);
}

// ---------- 4-12: writes of a sub-agent and NotebookEdit get a checkpoint ----------
{
  const id = chat();
  fs.writeFileSync(path.join(files, 'sub.ipynb'), '{}');
  await run(id, `SUB ${files}`);
  const stored = db.prepare('SELECT path FROM ckpt_files WHERE conversation = ? ORDER BY path').all(id).map((r) => path.basename(r.path)).join();
  ok(stored === 'sub.ipynb,sub.txt', '4-12 both files of the sub-agent are in the checkpoints', stored);
}

// ---------- 4-16: an old WORKPLAN line is not reported again ----------
{
  fs.writeFileSync(path.join(plans, 'demo.md'), '# demo\n');
  const id = chat();
  await run(id, 'PLAN demo');
  const reports = () => msgs(id, 'system').filter((m) => m.text.includes('is ready')).length;
  ok(reports() === 1, '4-16 the plan is reported once', String(reports()));
  await sleep(5);
  await run(id, 'NOTHING');
  ok(reports() === 1, '4-16 and not again after a turn without an answer', String(reports()));
}

// ---------- 4-22: the context question waits for the queue ----------
{
  const id = chat();
  const { openFull } = await import('../lib/agent/state.js');
  db.prepare('UPDATE conversations SET switches = json_set(COALESCE(switches, \'{}\'), \'$.atFull\', \'question\') WHERE id = ?').run(id);
  const asks = () => msgs(id, 'system').filter((m) => m.details?.fullChoice).length;
  agent.send(id, 'SLOW one');
  await until(() => agent.statusOf(id) === 'busy');
  agent.send(id, 'two');
  db.prepare('UPDATE conversations SET context = 100000000 WHERE id = ?').run(id);
  await until(() => answered(id, 'two') && idle(id) && !state(id).turn);
  ok(asks() === 1 && openFull().some((f) => f.conversation === id), '4-22 the question is asked once, after the queue', String(asks()));
}

// ---------- 4-21: an error at the start of a turn reaches the listeners ----------
{
  const id = chat();
  db.exec(`CREATE TRIGGER no_line BEFORE INSERT ON messages WHEN NEW.conversation = '${id}' AND NEW.role = 'user' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  const count = turnListeners.length && ends.filter((e) => e.id === id).length;
  agent.send(id, 'cannot be stored');
  await until(() => !state(id).turn);
  ok(ends.filter((e) => e.id === id).length === count + 1 && ends.at(-1).status === 'error', '4-21 one report with status error');
  db.exec('DROP TRIGGER no_line');
}

// ---------- 4-23: the summary of a sub-agent is saved ----------
{
  const fork = await import('../lib/fork.js');
  const id = chat();
  fork.onTask(id, { type: 'system', subtype: 'task_started', task_id: 'ag1', subagent_type: 'general-purpose', description: 'look' });
  fork.onTask(id, { type: 'system', subtype: 'task_updated', task_id: 'ag1', patch: { status: 'completed' } });
  fork.onTask(id, { type: 'system', subtype: 'task_notification', task_id: 'ag1', status: 'completed', summary: 'found it' });
  const sw = JSON.parse(db.prepare('SELECT switches FROM conversations WHERE parent = ?').get(id).switches);
  ok(sw.fork.summary === 'found it', '4-23 summary stored after task_updated ended the fork', sw.fork.summary);

  // ---------- 4-18: one line that cannot be handled ----------
  fork.onTask(id, { type: 'system', subtype: 'task_started', task_id: 'ag2', subagent_type: 'general-purpose', description: 'read' });
  const sub = db.prepare("SELECT id FROM conversations WHERE parent = ? AND title = 'read'").get(id).id;
  const session = 'sess-fork';
  db.prepare('UPDATE conversations SET sdk_session = ? WHERE id = ?').run(session, id);
  const folder = dir(`projects/${session}/subagents`);
  const line = (content) => `${JSON.stringify({ type: 'assistant', message: { content } })}\n`;
  fs.writeFileSync(path.join(folder, 'agent-ag2.jsonl'), line([{ type: 'text', text: 'good one' }]) + line([null]) + line([{ type: 'text', text: 'good two' }]));
  fork.onTask(id, { type: 'system', subtype: 'task_progress', task_id: 'ag2' });
  fork.onTask(id, { type: 'system', subtype: 'task_progress', task_id: 'ag2' });
  const texts = msgs(sub, 'assistant').map((m) => m.text).join();
  ok(texts === 'good one,good two', '4-18 the other lines are stored once', texts);
  fork.stopFollow(sub);
}

// ---------- 4-17: the fork tree survives a deleted origin ----------
{
  const tree = await import('../lib/fork-tree.js');
  const a = chat(), b = chat(), c = chat();
  tree.noteFork(b, a);
  tree.noteFork(c, b);
  tree.noteRewind(a, 1, 2, 'private text');
  ok(tree.tree(c, (x) => x !== a).nodes.length === 2, '4-17 a hidden origin: the tree starts below it');
  await agent.remove(a);
  ok(tree.tree(c).nodes.length === 2 && tree.tree(b).root === b, '4-17 a deleted origin: the rest stays');
  ok(!db.prepare('SELECT 1 FROM fork_rewinds WHERE conversation = ?').get(a), '4-17 its rewind texts are gone');
  const d = chat();
  tree.noteFork(d, c);
  await agent.remove(c);
  ok(tree.tree(d).nodes.map((n) => n.id).join() === `${b},${d}`, '4-17 a deleted middle chat: its forks move up');
}

// ---------- 4-15: one chat per terminal session ----------
{
  const sessions = await import('../lib/sessions.js');
  const sid = '11111111-2222-4333-8444-555555555555';
  const file = path.join(projects, `${sid}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, sessionId: sid, entrypoint: 'cli', cwd: tmp, timestamp: new Date(Date.now() - 3600_000).toISOString(), message: { role: 'user', content: 'from the terminal' } })}\n`);
  const old = new Date(Date.now() - 3600_000);
  fs.utimesSync(file, old, old);
  const [x, y] = await Promise.all([sessions.doImport(sid), sessions.doImport(sid)]);
  const n = db.prepare('SELECT COUNT(*) n FROM conversations WHERE sdk_session = ?').get(sid).n;
  ok(n === 1 && x.id === y.id, '4-15 two imports at once give one chat', String(n));
}

// ---------- 4-19: brake and start phrases ----------
{
  const { isInterruption } = await import('../lib/agent/interrupt.js');
  const { isStartAssignment } = await import('../lib/agent/turn-finish.js');
  for (const t of ['stop', 'halt!', 'wait', 'wait, not that one', 'wait a sec', 'halt nu', 'wacht even', 'kap ermee', 'kap', 'nee', 'nee, niet die', 'ho, wacht', 'STOP', 'STOP met alles', 'niet doen!']) ok(isInterruption(t), `4-19 brake: "${t}"`);
  for (const t of ['wait for the backup to finish, then restart', 'halt container 118 after the test', 'kap de regels af op 80 tekens', 'nee hoor, ga maar door', 'nee, ga verder', 'voeg een STOP-knop toe', 'add a STOP button']) ok(!isInterruption(t), `4-19 no brake: "${t}"`);
  // #674: the stop phrases of the audit, and ordinary sentences that look like them.
  for (const t of ['stop dat', 'stop met dat', 'stop it', 'stop that', 'stop that!', 'please stop', 'stop doing that', 'no, stop', 'no', 'No.', 'cancel', 'abort!', 'hold on', 'annuleer', 'wait, stop', 'please wait', 'halt it', 'wacht met dit', 'ok, stop that', 'kap met dat', 'stop doing this.', 'no!! stop', 'no, wait', 'please, hold on', 'Cancel!']) ok(isInterruption(t), `#674 brake: "${t}"`);
  for (const t of ['stop that container', 'no problem, continue', 'cancel the timer of job 3', 'stop it from restarting every night', 'no, continue', 'no, go ahead', 'no, the other file', 'please continue', 'please stop the container', 'abort the rebase and start again', 'cancel, the order of yesterday', 'hold on to the old backup', 'no need to ask', 'annuleer de afspraak van dinsdag', 'stop dat script en start het opnieuw', 'now stop the service']) ok(!isInterruption(t), `#674 no brake: "${t}"`);
  for (const t of ['go', 'go!', 'ok go', 'ja, go ahead', 'je hebt mijn go', 'start het plan', 'voer uit']) ok(isStartAssignment(t), `4-19 start: "${t}"`);
  for (const t of ['maak een plan, maar nog geen start', 'start pas als ik het zeg', 'pas de go.mod aan', 'draai de go tests', 'start morgen', 'start only when I say so']) ok(!isStartAssignment(t), `4-19 no start: "${t}"`);
}

await server.close?.();
done();
