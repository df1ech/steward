#!/usr/bin/env node
// One user by default (auth.multi_user = false): a second account can be neither added nor enabled while another one is
// active, the first account and the recovery route always work, and the page hears about the setting. Also: the API key of
// the admin reaches the CLI, but never the local model.
// Usage: node bin/test-one-user.mjs   (throwaway database, a fake CLI)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';

const tmp = tempData('one-user');
delete process.env.STEWARD_MULTI_USER;
process.env.STEWARD_CLAUDE_JSON = path.join(tmp, 'claude.json');
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const users = await import('../lib/users.js');
const { routes } = await import('../lib/users-routes.js');
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

ok(throws(() => users.add(db, 'first', 'h', 'admin')) === '', 'the first account can be made');
ok(/set to one user/.test(throws(() => users.add(db, 'second', 'h'))) && !users.byName(db, 'second'), 'a second account is refused');

const app = Fastify();
routes(app);
await app.ready();
const boss = makeUser(db, 'boss', 'admin'); // straight into the database: an account from before the setting
const call = (method, url, payload) => app.inject({ method, url, payload, headers: { cookie: boss.cookie }, remoteAddress: '127.0.0.1' });
ok((await call('GET', '/api/users')).json().multiUser === false, 'the users page hears that there is one user');
let r = await call('POST', '/api/users', { name: 'third', password: 'a-long-password', role: 'user' });
ok(r.statusCode === 400 && /API key/.test(r.json().error), 'the route refuses a new account and names the API key', r.body);
r = await call('PATCH', '/api/users/first', { disabled: true });
ok(r.statusCode === 200, 'disabling still works', r.body);
r = await call('PATCH', '/api/users/first', { disabled: false });
ok(r.statusCode === 400 && users.byName(db, 'first').disabled === 1, 'enabling a second account is refused', r.body);
ok((await call('PATCH', '/api/users/boss', { disabled: false })).statusCode === 200, 'an account that is already active stays');
users.recoverAdmin(db, 'first', 'h2');
ok(users.byName(db, 'first').disabled === 0, 'the recovery route always works');
await app.close();

const fake = path.join(tmp, 'claude');
fs.writeFileSync(fake, `#!${process.execPath}
process.stdin.once('data', () => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: String(process.env.ANTHROPIC_API_KEY) }));
});
process.stdin.on('end', () => process.exit(0));
`, { mode: 0o755 });
process.env.ANTHROPIC_API_KEY = 'made-up';
const { once } = await import('../lib/cli.js');
const answer = async (env) => { let a = ''; for await (const m of once('hi', { bin: fake, cwd: tmp, env })) if (m.type === 'result') a = m.result; return a; };
const kept = await answer({});
ok(kept.includes('made-up'), 'the API key of the admin reaches the CLI', kept);
const local = await answer({ ANTHROPIC_API_KEY: null });
ok(!local.includes('made-up'), 'null takes it away', local);
ok(/ANTHROPIC_API_KEY: null/.test(fs.readFileSync(new URL('../lib/agent/local.js', import.meta.url), 'utf8')), 'the local model takes it away');
done();
