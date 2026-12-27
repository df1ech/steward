// lib/search-chat.js — GET /api/search?conversation=: search inside one chat. Ownership is checked in the route itself: a user cannot search
// an admin's chat or another user's chat, a missing id is 404 (also for admins, and the same answer as "not yours"),
// an empty or malformed id is 400 and never falls back to the broad search. Max 200 hits, paging with offset.
import './fixtures/env.mjs';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';
tempData('searchchat');
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { roleHook } = await import('../lib/roles.js');
const agent = await import('../lib/agent.js');
const { routes: settingsRoutes } = await import('../lib/settings.js');
const { default: Fastify } = await import('fastify');
const app = Fastify();
app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
settingsRoutes(app);
await app.ready();
const admin = makeUser(db, 'boss', 'admin'), alice = makeUser(db, 'alice', 'user'), bob = makeUser(db, 'bob', 'user');
const call = (who, url) => app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
const adminChat = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
const aliceChat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const add = db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, ?, ?, NULL)");
for (let i = 0; i < 230; i++) add.run(adminChat, Date.now(), 'user', `quokka note ${i}`);
add.run(aliceChat, Date.now(), 'user', 'quokka in alice chat'); add.run(aliceChat, Date.now(), 'result', 'quokka tool output'); add.run(aliceChat, Date.now(), 'thinking', 'quokka secret thought');
const url = (c, extra = '') => `/api/search?q=quokka&conversation=${encodeURIComponent(c)}${extra}`;

const own = (await call(alice, url(aliceChat))).json();
ok(own.messages.length === 2 && own.total === 2 && own.messages[0].id < own.messages[1].id, 'a user finds hits in their own chat, in document order, tool output included, thinking excluded', JSON.stringify(own).slice(0, 160));
const denied = await call(alice, url(adminChat));
ok(denied.statusCode === 404 && !denied.body.includes('quokka'), 'a user cannot search an admin chat (404)', String(denied.statusCode));
const other = await call(bob, url(aliceChat));
ok(other.statusCode === 404 && !other.body.includes('quokka'), 'user B cannot search the chat of user A (404)', String(other.statusCode));
ok((await call(alice, url('no-such-chat'))).statusCode === 404 && (await call(admin, url('no-such-chat'))).statusCode === 404, 'an unknown chat id is 404, also for an admin');
ok((await call(alice, url('no-such-chat'))).body === (await call(alice, url(adminChat))).body, 'unknown and not-yours give the same answer');
for (const c of ['', ' ', 'a b', '../x', 'x'.repeat(200)]) ok((await call(admin, url(c))).statusCode === 400, `conversation "${c.slice(0, 10)}" is 400`);
const dup = await call(admin, `/api/search?q=quokka&conversation=${adminChat}&conversation=${aliceChat}`);
ok(dup.statusCode === 400, 'two conversation parameters are 400');
const page1 = (await call(admin, url(adminChat))).json(), page2 = (await call(admin, url(adminChat, '&offset=200'))).json();
ok(page1.messages.length === 200 && page1.total === 230 && page2.messages.length === 30 && page2.offset === 200 && page2.messages[0].id > page1.messages[199].id, 'at most 200 hits, the next page via offset', `${page1.messages.length}/${page2.messages.length}`);
ok((await call(admin, url(adminChat, '&offset=-5'))).json().offset === 0, 'a negative offset is 0');
ok((await call(admin, `/api/search?q=q&conversation=${aliceChat}`)).json().messages.length === 0, 'a query below 2 characters finds nothing');
ok((await call(alice, '/api/search?q=quokka')).json().messages.length === 1, 'the broad search is unchanged (own chat, no tool output)');
await app.close();
done();
