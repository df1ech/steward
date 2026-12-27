#!/usr/bin/env node
// Outline of a long chat (lib/chat-outline.js): only the user's messages, shortened to one line, with the "changed
// something" flag from the write actions of that turn (read-only and NO_CHANGE tools do not count); the route answers
// only for the owner (another user's chat is 404 before the handler, an admin reaches every chat).
// Usage: node bin/test-chat-outline.mjs   (throwaway database, fastify.inject)
import './fixtures/env.mjs';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';
tempData('outline');
const { ok, done } = counter();
const { app, db, agent } = await chatApp();
const { outline, OUTLINE_TEXT, OUTLINE_MAX } = await import('../lib/chat-outline.js');

const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const bob = makeUser(db, 'bob', 'user');
const call = (who, url) => app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });

const chat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
let time = 1_000_000;
const put = (role, text, details = null) => db.prepare('INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, ?, ?, ?)')
  .run(chat, time++, role, text, details ? JSON.stringify(details) : null).lastInsertRowid;
const long = `first line\n\n   ${'word '.repeat(40)}`;
const u1 = put('user', long);
put('assistant', 'reading');
put('action', 'Read /etc/hosts', { tool: 'Read', input: { file_path: '/etc/hosts' } });
put('action', 'tasks', { tool: 'TaskList', input: {} });
const u2 = put('user', 'change it');
put('action', 'Edit /tmp/x', { tool: 'Edit', input: { file_path: '/tmp/x', old_string: 'a', new_string: 'b' } });
put('action', 'Edit again', { tool: 'Edit', input: { file_path: '/tmp/x', old_string: 'b', new_string: 'c' } });
const u3 = put('user', 'thanks');
put('action', 'broken details', null);

const o = outline(chat);
ok(o.items.length === 3 && o.items.map((x) => x.id).join() === [u1, u2, u3].join(), 'only the user messages, in order', JSON.stringify(o.items.map((x) => x.id)));
ok(o.items[0].text.length === OUTLINE_TEXT && o.items[0].text.startsWith('first line word') && o.items[0].text.endsWith('…') && !o.items[0].text.includes('\n'),
  'a long message becomes one shortened line', JSON.stringify(o.items[0].text));
ok(o.items[0].wrote === false, 'Read and TaskList are not a change');
ok(o.items[1].wrote === true, 'an Edit in the turn sets the flag');
ok(o.items[2].wrote === false && o.items[2].text === 'thanks', 'an action without details is not a change');
ok(o.items[1].time === Number(o.items[1].time) && o.cut === false, 'times are numbers, nothing cut');
ok(outline('nope') === null, 'an unknown chat gives null');

// The route: owner and admin get it; another user gets the hook's 404 without any of the text.
const mine = await call(alice, `/api/conversations/${chat}/outline`);
ok(mine.statusCode === 200 && mine.json().items.length === 3, 'alice gets the outline of her chat', String(mine.statusCode));
const boss = await call(admin, `/api/conversations/${chat}/outline`);
ok(boss.statusCode === 200 && boss.json().items.length === 3, 'an admin gets it too', String(boss.statusCode));
const foreign = await call(bob, `/api/conversations/${chat}/outline`);
ok(foreign.statusCode === 404 && foreign.json().error === 'Unknown chat.' && !foreign.body.includes('thanks'), 'bob gets 404 and no text', String(foreign.statusCode));
const anon = await app.inject({ method: 'GET', url: `/api/conversations/${chat}/outline` });
ok(anon.statusCode === 401, 'without a login 401', String(anon.statusCode));
const missing = await call(admin, '/api/conversations/missing/outline');
ok(missing.statusCode === 404, 'an unknown chat 404', String(missing.statusCode));

// Very long chats keep only the newest OUTLINE_MAX entries and say so.
const big = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const many = db.prepare('INSERT INTO messages (conversation, time, role, text) VALUES (?, ?, ?, ?)');
db.transaction(() => { for (let i = 0; i < OUTLINE_MAX + 5; i++) many.run(big, i, 'user', `m${i}`); })();
const b = outline(big);
ok(b.items.length === OUTLINE_MAX && b.cut === true && b.items[0].text === 'm5' && b.items.at(-1).text === `m${OUTLINE_MAX + 4}`, 'a chat with too many messages keeps the newest', `${b.items.length} ${b.items[0]?.text}`);

await app.close();
done();
