// GET /healthz (lib/healthz.js): reachable without a login, answers exactly { ok, version } — 200 when the database
// answers, 503 when it does not — and leaks nothing else: no error text, paths, host name, user or cookie.
// Usage: node bin/test-healthz.mjs   (temporary database; bin/test-server-process.mjs checks the real server too)
import './fixtures/env.mjs';
import os from 'node:os';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('healthz');
const { ok, done } = counter();
const { routes } = await import('../lib/healthz.js');
const { VERSION } = await import('../lib/version.js');
const { default: Fastify } = await import('fastify');

async function call(opt) {
  const app = Fastify();
  routes(app, opt);
  await app.ready();
  const r = await app.inject({ method: 'GET', url: '/healthz' });
  await app.close();
  return r;
}
const keysOf = (r) => Object.keys(JSON.parse(r.body)).sort().join();
const leaks = (r) => [os.hostname(), tmp, process.env.STEWARD_DATA, 'Error', 'SQLITE', 'stack'].filter((s) => s && `${r.body}${JSON.stringify(r.headers)}`.includes(s));

const live = await call();
ok(live.statusCode === 200, 'real database: 200 without a login');
ok(keysOf(live) === 'ok,version' && live.json().ok === true && live.json().version === VERSION, 'body is exactly { ok: true, version }', live.body);
ok(!live.headers['set-cookie'] && live.headers['cache-control'] === 'no-store', 'no cookie, not cached');
ok(leaks(live).length === 0, 'no host name, paths or error words', leaks(live).join());

const broken = await call({ probe: () => { throw new Error(`SQLITE_CORRUPT at ${tmp}/steward.db`); } });
ok(broken.statusCode === 503 && keysOf(broken) === 'ok,version' && broken.json().ok === false, 'probe throws: 503 with { ok: false, version }', broken.body);
ok(leaks(broken).length === 0, 'the error text and path do not leak', leaks(broken).join());
const falsy = await call({ probe: () => 'yes' });
ok(falsy.statusCode === 503, 'only a probe that returns true counts as healthy');
ok((await call({ version: '9.9.9' })).json().version === '9.9.9', 'the version comes from lib/version.js (injectable for the test)');
const head = await (async () => { const app = Fastify(); routes(app); await app.ready(); const r = await app.inject({ method: 'HEAD', url: '/healthz' }); await app.close(); return r; })();
ok(head.statusCode === 200, 'HEAD works too (for simple probes)');

done();
