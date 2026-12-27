// The new notification routes (#86-#88) behind the global checks of server.js: a POST without our Origin is refused
// (CSRF), and with our Origin but without a login it is 401, so no route is reachable around the login.
// Usage: node bin/test-push-origin.mjs   (real server.js process; needs openssl; listens on 127.0.0.1 only)
import './fixtures/env.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { ok, done } = counter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-push-origin-'));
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
  // The same fixture config as the server process: its Origin is the one server.js accepts.
  const { config } = await import('../lib/config.js');
  const ours = config.auth.origin || `https://${config.auth.rp_id}`;
  for (const url of ['/api/conversations/c1/seen', '/api/push/renew', '/api/push/channels/test', '/api/present']) {
    const none = await request('POST', url, {}, {});
    ok(none.status === 403 && /origin/i.test(none.body), `${url}: no Origin → 403`, `${none.status} ${none.body.slice(0, 80)}`);
    const foreign = await request('POST', url, { origin: 'https://evil.example' }, {});
    ok(foreign.status === 403, `${url}: foreign Origin → 403`, String(foreign.status));
    const anon = await request('POST', url, { origin: ours }, {});
    ok(anon.status === 401, `${url}: our Origin without a login → 401`, String(anon.status));
  }
  const get = await request('GET', '/api/chat-seen');
  ok(get.status === 401, 'GET /api/chat-seen without a login → 401', String(get.status));
}
server.kill('SIGTERM');
await new Promise((r) => { server.on('exit', r); setTimeout(r, 5000); });
fs.rmSync(tmp, { recursive: true, force: true });
done();
