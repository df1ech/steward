// Scheduled tasks and messages for later at a full usage limit (#689), and tasks that do not start (#690).
// No model call: the CLI is a fake. Usage: node bin/test-scheduled-limit.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFakeClaude, useFakeClaude, until } from './fixtures/fake-claude.mjs';
import { counter, makeUser } from './fixtures/harness.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-limit-'));
const answerFile = path.join(tmp, 'answer.txt');
fs.writeFileSync(answerFile, 'ok');
useFakeClaude(writeFakeClaude(tmp, { answerFile, turnsLog: path.join(tmp, 'turns.log') }), tmp);
process.env.STEWARD_TIME_ZONE = 'Europe/Brussels';
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const P = await import('../lib/planning.js');
const later = await import('../lib/send-later.js');
const { zonedToMs, msToZoned } = await import('../lib/planning-extras.js');
const H = 3_600_000, MIN = 60_000, Z = 'Europe/Brussels';
const notes = [];
if (P.hooks) P.hooks.notify = (_kind, n) => notes.push(n.text);
const NOW = zonedToMs(msToZoned(Date.now() + 24 * H, Z).slice(0, 10) + 'T12:00', Z);
function limit(util, reset, at = NOW - 1000) {
  db.exec('DELETE FROM limit_measurements');
  if (util != null) db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,0,?)').run(at, 'five_hour', util, reset, 'usage');
}
const chats = () => db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n;
const settle = () => until(() => !db.prepare('SELECT id FROM conversations').all().some((c) => agent.isBusy(c.id)), 8000);
const day = (ms) => new Date(msToZoned(ms, Z).slice(0, 10)).getUTCDay();
function task(o) {
  db.exec('DELETE FROM plannings');
  const id = P.make({ name: 'T', assignment: 'look', level: 'read', ...(o.kind === 'once' ? { at: msToZoned(Date.now() + 2 * H, Z) } : {}), time: '12:00', days: [0, 1, 2, 3, 4, 5, 6], hours: 24, ...o });
  db.prepare('UPDATE plannings SET created = ?, since = NULL, at = CASE WHEN at IS NULL THEN NULL ELSE ? END WHERE id = ?').run(NOW - 48 * H, NOW, id);
  return id;
}

// #689: every kind of task waits for the reset and then runs once. A reminder needs no model.
for (const [name, o, waits] of [
  ['daily', { kind: 'daily' }, true], ['interval', { kind: 'interval', hours: 40 }, true], ['once', { kind: 'once' }, true], ['reminder', { kind: 'once', notify_only: true }, false],
]) {
  const id = task(o), before = chats(), reset = NOW + 3 * H;
  notes.length = 0;
  limit(1, reset);
  P.tick(NOW); P.tick(NOW + 30_000);
  if (!waits) { ok(P.get(id).last > 0 && !P.get(id).held_until, `#689 ${name}: not held`); continue; }
  ok(chats() === before && !P.get(id).last && P.get(id).active === 1 && P.get(id).held_until > reset && notes.length === 1, `#689 ${name}: waits, one notification`, JSON.stringify([P.get(id), notes]));
  P.reportMissed(NOW + H);
  ok(notes.length === 1, `#689 ${name}: waiting is not reported as missed`, JSON.stringify(notes));
  limit(null);
  P.tick(reset + 2 * MIN); P.tick(reset + 3 * MIN);
  ok(chats() === before + 1 && !P.get(id).held_until, `#689 ${name}: runs once after the reset`, `${chats() - before}`);
  await settle();
}
{ // still full after the wait (week): held again, said once
  const id = task({ kind: 'daily' }), before = chats();
  notes.length = 0;
  limit(1, NOW + H); P.tick(NOW);
  limit(1, NOW + 5 * H, NOW + 2 * H - 1000); P.tick(NOW + 2 * H);
  ok(chats() === before && P.get(id).held_until > NOW + 5 * H && notes.length === 1, '#689 still full: held again without a second notification');
  P.change(id, { active: false });
  ok(!P.get(id).held_until, '#689 a change drops the wait');
}
{ // held into the next day before that day's own moment: one run that day
  task({ kind: 'daily', days: [day(NOW), day(NOW + 24 * H)] });
  const before = chats();
  limit(1, NOW + 20 * H); P.tick(NOW);
  limit(null); P.tick(NOW + 21 * H);
  ok(chats() === before, '#689 daily: no catch-up when its own run still comes that day');
  P.tick(NOW + 24 * H + 1000);
  ok(chats() === before + 1, '#689 daily: the own run of that day starts');
  await settle();
}

// #690: a task that does not start is said, and a one-time task stays due.
{
  const id = task({ kind: 'once' }), before = chats();
  notes.length = 0;
  db.exec("CREATE TRIGGER no_chat BEFORE INSERT ON conversations BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
  P.tick(NOW); P.tick(NOW + 20_000);
  ok(P.get(id).active === 1 && !P.get(id).last && notes.length === 1 && /disk is full/.test(notes[0]), '#690 once: stays due, one notification', JSON.stringify(notes));
  db.exec('DROP TRIGGER no_chat');
  P.tick(NOW + 40_000); P.tick(NOW + 60_000);
  ok(chats() === before + 1 && P.get(id).active === 0, '#690 once: exactly one run when it works again');
  await settle();
  for (const kind of ['daily', 'interval']) {
    const other = task({ kind });
    notes.length = 0;
    db.exec("CREATE TRIGGER no_chat BEFORE INSERT ON conversations BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
    P.tick(NOW); P.tick(NOW + 20_000);
    db.exec('DROP TRIGGER no_chat');
    ok(notes.length === 1 && P.get(other).last > 0, `#690 ${kind}: a failed start is said`, JSON.stringify(notes));
  }
}
for (const kind of ['daily', 'interval', 'once']) { // the previous run is still busy
  process.env.FAKE_DELAY_MS = '1500';
  const id = task({ kind });
  const chat = P.run(id);
  await until(() => agent.isBusy(chat));
  db.prepare('UPDATE plannings SET last = NULL, active = 1 WHERE id = ?').run(id);
  notes.length = 0;
  P.tick(NOW); if (kind === 'once') P.tick(NOW + 20_000);
  ok(notes.length === 1 && /still busy/.test(notes[0]), `#690 ${kind}: skipped or waiting is said once`, JSON.stringify(notes));
  await settle();
  delete process.env.FAKE_DELAY_MS;
}

// #689, messages for later. [kind of message, model of the chat, sent at a full limit]
const user = makeUser(db, 'boss', 'admin');
for (const [name, model, goes] of [['a Claude chat', '', false], ['a local model chat', 'local', true]]) {
  const { LOCAL } = await import('../lib/agent/models.js');
  const chat = agent.fresh('ask', '', '', { owner: user.id });
  if (model) db.prepare('UPDATE conversations SET model = ?, model_choice = ? WHERE id = ?').run(LOCAL, LOCAL, chat);
  const t0 = Date.now(), reset = t0 + 3 * H, sent = [];
  limit(null);
  later.schedule(chat, 'boss', 'hello', { at: t0 + MIN }, t0);
  limit(1, reset, t0);
  const sender = (/** @type {any[]} */ ...a) => { sent.push(a); return { inQueue: false }; };
  later.tick(t0 + 2 * MIN, sender);
  later.tick(t0 + 3 * MIN, sender);
  const said = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation = ? AND text LIKE '%scheduled message waits%'").get(chat).n;
  ok(sent.length === (goes ? 1 : 0) && said === (goes ? 0 : 1), `#689 message for later, ${name}: ${goes ? 'sent' : 'waits and the chat says so'}`, `${sent.length} ${said}`);
  if (goes) continue;
  limit(null);
  later.tick(reset + 2 * MIN, sender);
  ok(sent.length === 1, '#689 message for later: sent once after the reset', String(sent.length));
}
done();
