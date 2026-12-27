// Audit 16 group 5: fork keeps the chat's settings (#375), a deleted chat leaves no text behind (#380), a PATCH is all or
// nothing (#526), the newest draft wins (#382).
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';

const tmp = tempData('auditchat');
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_ATTACHMENTS = path.join(tmp, 'attachments');
const { ok, done } = counter();
const { app, db, agent } = await chatApp();
const drafts = await import('../lib/chat-drafts.js');
const { PER_CHAT, removeOrphans } = await import('../lib/agent/chat-data.js');
const { branch } = await import('../lib/agent/history.js');
const { state } = await import('../lib/agent/state.js');
// Every module with a table of its own, so the list below sees them all.
for (const f of fs.readdirSync(new URL('../lib', import.meta.url))) {
  if (/^(send-|fork-|chat-|task-proposals|checkpoints|usage-report|planning)/.test(f) && f.endsWith('.js')) await import(`../lib/${f}`);
}
(await import('../lib/agent/profile-prompt.js')).profilePromptOf(agent.fresh('read'));
const user = makeUser(db, 'alice', 'user');
const req = (method, url, payload) => app.inject({ method, url, payload, headers: { cookie: user.cookie } });
const row = (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
const mine = () => agent.fresh('read', '', '', { owner: user.id, noOpen: true });

// fork
const a = mine();
const sw = { atFull: 'compact', mcpOff: ['proxmox', 'unifi'], workplan: true, compacts: 3, workplanChoice: { model: 'x' } };
db.prepare("UPDATE conversations SET switches = ?, profile_prompt = 'always answer in haiku', model_choice = '' WHERE id = ?").run(JSON.stringify(sw), a);
db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('default_model', ?)").run(JSON.stringify('claude-sonnet-5-6'));
const forked = row((await branch(a)).id);
const got = JSON.parse(forked.switches);
ok(got.atFull === 'compact' && got.mcpOff?.length === 2 && got.workplan === true && !got.compacts && !got.workplanChoice, 'a fork keeps the switches of the chat, not those of its sessions', forked.switches);
ok(forked.profile_prompt === 'always answer in haiku', 'and the profile');
ok(forked.model_choice === '', 'and the choice "default of Claude Code"', forked.model_choice);

// #769: the card of an offered file in a fork points at the fork, whatever chat the line was copied from.
{
  const first = mine();
  const folder = (id) => path.join(process.env.STEWARD_ATTACHMENTS, id);
  fs.mkdirSync(folder(first), { recursive: true });
  fs.writeFileSync(path.join(folder(first), '1-0-a.txt'), 'content');
  const add = (id, details) => db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES (?, 1, 'system', 'x', ?)").run(id, details);
  add(first, JSON.stringify({ offeredFile: { name: 'a.txt', file: '1-0-a.txt', size: 7, conversation: first } }));
  add(first, JSON.stringify({ other: 1 })); add(first, null); add(first, '{broken');
  const second = (await branch(first)).id, third = (await branch(second)).id;
  // A fork from before this version, whose line still names the original.
  const older = mine();
  fs.cpSync(folder(first), folder(older), { recursive: true });
  add(older, JSON.stringify({ offeredFile: { name: 'a.txt', file: '1-0-a.txt', size: 7, conversation: first } }));
  db.prepare('UPDATE conversations SET owner_user_id = ? WHERE id IN (?, ?)').run(user.id, second, third);
  await agent.remove(first);
  for (const [name, id] of [['a fork', second], ['a fork of a fork', third], ['a fork made earlier', older]]) {
    const shown = JSON.parse((await req('GET', `/api/conversations/${id}`)).body).messages;
    const card = shown.find((m) => m.details?.offeredFile)?.details.offeredFile;
    const file = await req('GET', `/api/attachments/${card?.conversation}/${card?.file}`);
    ok(card?.conversation === id && file.statusCode === 200 && file.body === 'content', `#769 ${name}: the download works after the original is deleted`, `${card?.conversation === id} ${file.statusCode}`);
    ok(id === older || (shown.some((m) => m.details?.other === 1) && shown.some((m) => m.details === null)), `#769 ${name}: other lines are as they were`);
  }
}

// delete
const b = mine();
drafts.put(b, user.id, 'private draft');
db.prepare("INSERT INTO sendlater_items (id, conversation, text, at, kind, status, snap, created) VALUES ('s1', ?, 'private', 1, 'at', 'pending', '{}', 1)").run(b);
db.prepare("INSERT INTO sendq_items (id, conversation, pos, entry) VALUES ('q1', ?, 0, '{}')").run(b);
db.prepare("INSERT INTO fork_rewinds (conversation, message, removed, text, time) VALUES (?, 1, 1, 'private', 1)").run(b);
db.prepare("INSERT INTO fork_origin (child, parent, message, time) VALUES (?, ?, NULL, 1)").run(b, a);
db.prepare("INSERT INTO chat_seen (user_id, conversation, seen) VALUES ('1', ?, 1)").run(b);
db.prepare("INSERT INTO send_receipts (conversation, client_id, at) VALUES (?, 'c', 1)").run(b);
db.prepare("INSERT INTO task_proposals (id, conversation, data, created) VALUES ('t1', ?, 'private', 1)").run(b);
const left = (id) => PER_CHAT.filter(([t, c]) => db.prepare(`SELECT 1 FROM ${t} WHERE ${c} = ?`).get(id)).map(([t]) => t);
ok(left(b).length === PER_CHAT.length, 'the test fills every listed table', left(b).join());
await agent.remove(b);
ok(left(b).length === 0, 'deleting a chat removes its text everywhere', left(b).join());
db.prepare("INSERT INTO chat_drafts (conversation, user_id, text, updated) VALUES ('gone', 1, 'old', 1)").run();
drafts.put(a, user.id, 'stays');
ok(removeOrphans() >= 1 && !left('gone').length && drafts.get(a, user.id).text === 'stays', 'leftovers of earlier versions go at start, the rest stays');
// A new table with a chat column has to be listed, cascade, or be named here with a reason.
const KEPT = new Set(['usage_turns', 'cost_log', 'ckpt_files']);
const unlisted = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all().filter((t) => {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const cascades = db.prepare(`PRAGMA foreign_key_list(${t})`).all().some((f) => f.table === 'conversations' && f.on_delete === 'CASCADE');
  return (cols.includes('conversation') || cols.includes('child')) && !cascades && !KEPT.has(t) && !PER_CHAT.some(([p]) => p === t);
});
ok(!unlisted.length, 'no table with a chat column is forgotten', unlisted.join());

// PATCH
const c = mine();
const before = row(c);
for (const bad of [{ title: 'new', level: 'ask', model: 'no-such-model' }, { title: 'new', level: 'nonsense' }, { title: 'new', level: 'ask', rules: { 'x + y': 'free' } }]) {
  const r = await req('PATCH', `/api/conversations/${c}`, bad);
  const now = row(c);
  ok(r.statusCode >= 400 && now.title === before.title && now.level === before.level, `refused as a whole: ${JSON.stringify(bad)}`, `${r.statusCode} ${now.title} ${now.level}`);
}
// The switch between Claude and the local model is refused while the chat works (#381): then nothing else is applied either.
state(c).rewinding = true;
{
  const admin = makeUser(db, 'root2', 'admin'); // a plain user may not choose the local model at all
  const r = await app.inject({ method: 'PATCH', url: `/api/conversations/${c}`, payload: { title: 'new', level: 'ask', model: 'lokaal-qwen4' }, headers: { cookie: admin.cookie } });
  const now = row(c);
  ok(/still working/.test(r.body) && now.title === before.title && now.level === before.level && now.model_choice === before.model_choice, 'a model switch during a rewind refuses the whole PATCH', `${r.statusCode} ${now.title} ${now.model_choice}`);
}
state(c).rewinding = false;
ok((await req('PATCH', `/api/conversations/${c}`, { title: 'new', level: 'ask' })).statusCode === 200 && row(c).title === 'new' && row(c).level === 'ask', 'a valid PATCH still works');

// drafts
const d = mine();
const put = (text, age) => req('PUT', `/api/conversations/${d}/draft`, { text, age });
const get = async () => JSON.parse((await req('GET', `/api/conversations/${d}/draft`)).body);
await put('newer', 1000);
await put('older', 60_000);
ok((await get()).text === 'newer', 'an older draft does not replace a newer one');
await put('', 0);
await put('typed before it was emptied', 30_000);
const after = await get();
ok(after.text === '' && after.age < 5000, 'an emptied (sent) draft stays empty, with its time', JSON.stringify(after));
done();
