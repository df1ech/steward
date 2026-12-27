// #84: the POST of the service worker behind the global checks of server.js (real process). With the session cookie
// and our Origin (as a same-origin fetch from public/sw.js sends them; no Referer, no token) it reaches the route
// (409 for a question that is not open); without Origin or with a foreign one 403 (CSRF), without cookie 401, and with
// the window lock (passkey per window) 401 locked: the service worker has no window key, so the lock holds.
// Usage: node bin/test-push-answer-server.mjs   (real server.js process; needs openssl; listens on 127.0.0.1 only)
import './fixtures/env.mjs';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { counter, makeUser } from './fixtures/harness.mjs';

// The users and sessions go into the throwaway database before the server starts (same STEWARD_DATA).
const { db } = await import('../lib/db.js');
const free = makeUser(db, 'free', 'admin');
const lockedUser = makeUser(db, 'locked', 'admin');
db.prepare('INSERT INTO passkeys (id, user, public_key, counter, created) VALUES (?, ?, ?, 0, ?)').run(crypto.randomUUID(), lockedUser.id, Buffer.from('k'), Date.now());
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { ok, done } = counter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-push-answer-server-'));
const cert = path.join(tmp, 'cert'), home = path.join(tmp, 'home');
fs.mkdirSync(cert); fs.mkdirSync(home);
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-keyout', path.join(cert, 'privkey.pem'), '-out', path.join(cert, 'fullchain.pem')], { stdio: 'ignore' });
const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = /** @type {net.AddressInfo} */ (s.address()).port; s.close(() => resolve(p)); }); });
const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, STEWARD_CERT: cert, STEWARD_PORT: String(port), STEWARD_ADDRESS: '127.0.0.1', STEWARD_HOME: home, STEWARD_LOG_LEVEL: 'warn' },
});
let output = '';
server.stdout.on('data', (d) => { output += d; });
server.stderr.on('data', (d) => { output += d; });
// Self-signed throwaway certificate of this test only.
const agent = new https.Agent({ rejectUnauthorized: false }); // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
const request = (method, url, headers = {}, body = null) => new Promise((resolve) => {
  const req = https.request({ host: '127.0.0.1', port, path: url, method, agent, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
    let b = ''; res.setEncoding('utf8'); res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
  });
  req.on('error', (e) => resolve({ status: 0, body: e.message }));
  if (body != null) req.write(JSON.stringify(body));
  req.end();
});
let up = false;
for (let i = 0; i < 300 && !up; i++) { up = (await request('GET', '/api/version')).status === 200; if (!up) await sleep(100); }
ok(up, 'the server starts', output.slice(-300));
if (up) {
  const { config } = await import('../lib/config.js');
  const ours = config.auth.origin || `https://${config.auth.rp_id}`;
  const url = `/api/permission/${crypto.randomUUID()}`;
  const body = { allow: true, via: 'notification' };
  const sw = await request('POST', url, { origin: ours, cookie: free.cookie }, body);
  ok(sw.status === 409, 'cookie + our Origin, no Referer, no token: the POST reaches the route (409: not open)', `${sw.status} ${sw.body.slice(0, 80)}`);
  const none = await request('POST', url, { cookie: free.cookie }, body);
  ok(none.status === 403 && /origin/i.test(none.body), 'no Origin: 403 (CSRF check)', `${none.status}`);
  const foreign = await request('POST', url, { origin: 'https://evil.example', cookie: free.cookie }, body);
  ok(foreign.status === 403, 'foreign Origin: 403', String(foreign.status));
  const anon = await request('POST', url, { origin: ours }, body);
  ok(anon.status === 401, 'no cookie: 401', String(anon.status));
  const lockedPost = await request('POST', url, { origin: ours, cookie: lockedUser.cookie }, body);
  let j = {};
  try { j = JSON.parse(lockedPost.body); } catch { /* not JSON */ }
  ok(lockedPost.status === 401 && j.locked === true, 'window lock applies (no window key from a service worker): 401 locked', `${lockedPost.status} ${lockedPost.body.slice(0, 80)}`);
}
server.kill('SIGTERM');
await new Promise((r) => { server.on('exit', r); setTimeout(r, 5000); });
fs.rmSync(tmp, { recursive: true, force: true });
done();
