#!/usr/bin/env node
// Login sessions per device (#132, lib/login-sessions.js): a user lists and ends only their own sessions, never the
// current one through this route, never another user's; the admin list and admin sign-out are admin-only behind both
// the global role hook and the handler itself; the stored token hash never reaches the browser; an ended session no
// longer counts for lib/auth.js session() (so the live stream and the terminal close at their next check).
// Usage: node bin/test-login-sessions.mjs   (throwaway database, fastify.inject)
import './fixtures/env.mjs';
import crypto from 'node:crypto';
import { tempData, counter, makeUser, sha256 } from './fixtures/harness.mjs';

tempData('login-sessions');
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const agent = await import('../lib/agent.js');
const { roleHook } = await import('../lib/roles.js');
const ls = await import('../lib/login-sessions.js');
const { hookOptions } = await import('./fixtures/harness.mjs');
const { default: Fastify } = await import('fastify');

async function appWith(hook) {
  const app = Fastify();
  if (hook) app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
  ls.routes(app, { required: auth.required });
  await app.ready();
  return app;
}
const app = await appWith(true);
const bare = await appWith(false); // without the global hook: the handler's own admin check must still hold
const call = (a, who, method, url) => a.inject({ method, url, headers: { cookie: who.cookie }, remoteAddress: '127.0.0.1' });
const json = (r) => { try { return JSON.parse(r.body); } catch { return null; } };

// A second session for an existing user (another device).
function device(user, browser) {
  const token = `${browser}-${crypto.randomBytes(16).toString('hex')}`;
  db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sha256(token), user.id, Date.now() - 1000, Date.now() + 3600e3, '127.0.0.1', 'local', 1, browser);
  return { id: user.id, token, cookie: `__Host-steward=${token}`, hash: sha256(token) };
}
const alice = makeUser(db, 'alice', 'user', { browser: 'alice-laptop' });
const alicePhone = device(alice, 'alice-phone');
const aliceTablet = device(alice, 'alice-tablet');
const bob = makeUser(db, 'bob', 'user', { browser: 'bob-laptop' });
const boss = makeUser(db, 'boss', 'admin', { browser: 'boss-laptop' });
db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  .run(sha256('expired-one'), alice.id, 1, 2, '127.0.0.1', 'local', 1, 'old');

// ---------- own list ----------
let r = await call(app, alice, 'GET', '/api/me/sessions');
const mine = json(r)?.sessions || [];
ok(r.statusCode === 200 && mine.length === 3, 'a user sees their 3 live sessions (not the expired one)', `${r.statusCode} ${mine.length}`);
ok(mine.every((x) => x.user === 'alice'), "a user's list holds no other user's session");
ok(mine.filter((x) => x.current).length === 1 && mine.find((x) => x.current).browser === 'alice-laptop', 'exactly the calling session is marked current');
const allHashes = db.prepare('SELECT token_hash FROM sessions').all().map((x) => x.token_hash);
ok(!allHashes.some((h) => r.body.includes(h)), 'no stored token hash in the answer');
ok(!r.body.includes(alice.token), 'no cookie token in the answer');
ok(mine.every((x) => /^[0-9a-f]{32}$/.test(x.id)), 'ids are opaque hashes');
const idOf = (s) => ls.publicId(sha256(s.token));

// ---------- ending ----------
r = await call(app, alice, 'DELETE', `/api/me/sessions/${idOf(bob)}`);
ok(r.statusCode === 404, "a user cannot end another user's session (404)", String(r.statusCode));
ok(!!db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha256(bob.token)), "bob's session is still there");
r = await call(app, alice, 'DELETE', `/api/me/sessions/${idOf(alice)}`);
ok(r.statusCode === 400, 'the current session is not ended through this route (use Log out)', String(r.statusCode));
r = await call(app, alice, 'DELETE', `/api/me/sessions/${ls.publicId(alicePhone.hash)}`);
ok(r.statusCode === 200, 'a user ends their own other device', String(r.statusCode));
ok(!db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(alicePhone.hash), 'that session row is gone');
ok(auth.session({ headers: { cookie: alicePhone.cookie }, socket: { remoteAddress: '127.0.0.1' } }) === null, 'the ended session no longer authenticates (stream/terminal close at their next check)');
ok((await call(app, alicePhone, 'GET', '/api/me/sessions')).statusCode === 401, 'the ended device gets 401');
ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'security' AND text LIKE '%ended by alice%'").get().n === 1, "ending is logged as event 'security'");
r = await call(app, alice, 'DELETE', '/api/me/sessions/not-a-session');
ok(r.statusCode === 404, 'an unknown id: 404');

// ---------- admin list: users never ----------
for (const [a, what] of [[app, 'global hook'], [bare, 'handler alone']]) {
  ok((await call(a, alice, 'GET', '/api/sessions')).statusCode === 403, `a user cannot list all sessions (${what}): 403`);
  ok((await call(a, alice, 'DELETE', `/api/sessions/${idOf(bob)}`)).statusCode === 403, `a user cannot end via the admin route (${what}): 403`);
}
ok(!!db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha256(bob.token)), "bob's session survived the refused admin calls");
r = await call(app, boss, 'GET', '/api/sessions');
const every = json(r)?.sessions || [];
ok(r.statusCode === 200 && ['alice', 'bob', 'boss'].every((n) => every.some((x) => x.user === n)), 'an admin sees the sessions of every user');
r = await call(app, boss, 'DELETE', `/api/sessions/${idOf(bob)}`);
ok(r.statusCode === 200 && !db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha256(bob.token)), "an admin ends bob's session");
ok((await call(app, boss, 'DELETE', `/api/sessions/${idOf(boss)}`)).statusCode === 400, 'an admin cannot end their own current session here either');

// ---------- sign out all other devices ----------
const bob2 = makeUser(db, 'bob2', 'user');
r = await call(app, alice, 'POST', '/api/me/sessions/revoke-others');
ok(r.statusCode === 200 && json(r)?.ended === 2, 'revoke-others ends the other device and the expired leftover', r.body);
ok(!db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(aliceTablet.hash) && !!db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha256(alice.token)), 'the current session stays, the tablet is gone');
ok(!!db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha256(bob2.token)), "revoke-others never touches another user's sessions");

// ---------- last activity ----------
const s = { token_hash: sha256(bob2.token), last_seen: null };
ls.touch(s, 1_000_000);
ok(db.prepare('SELECT last_seen FROM sessions WHERE token_hash = ?').get(s.token_hash).last_seen === 1_000_000, 'touch() writes the last activity');
ls.touch(s, 1_000_000 + 60_000);
ok(db.prepare('SELECT last_seen FROM sessions WHERE token_hash = ?').get(s.token_hash).last_seen === 1_000_000, 'touch() writes at most every 5 minutes');
await call(app, bob2, 'GET', '/api/me/sessions');
ok(Number(db.prepare('SELECT last_seen FROM sessions WHERE token_hash = ?').get(s.token_hash).last_seen) > 1_000_000, 'a request updates the last activity through session()');

await app.close();
await bare.close();
done();
