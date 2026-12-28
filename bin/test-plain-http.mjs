// Without a certificate (#1025, server.tls.mode = "none"): the server speaks HTTP on 127.0.0.1 and refuses to start with
// any other address, name or origin; cookie, headers, origin check and terminal websocket fit http://localhost.
// Usage: node bin/test-plain-http.mjs   (real server.js processes; listens on 127.0.0.1 only)
import './fixtures/env.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const { loadConfig } = await import('../lib/config.js');
const { siteOrigin } = await import('../lib/site-origin.js');
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { ok, done } = counter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-plain-http-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
let made = 0;
const folder = ({ bind = '127.0.0.1', port = 8420, server = '', auth = 'rp_id = "localhost"' }) => {
  const dir = path.join(tmp, `c${made++}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'steward.toml'), `schema = 1\n[server]\n${bind === null ? '' : `bind = "${bind}"\n`}port = ${port}\ntls.mode = "none"\n${server}\n[auth]\n${auth}\n`);
  return dir;
};
const errorsOf = (dir, env = {}) => loadConfig({ dir, env }).problems.filter((p) => p.level !== 'warning').map((p) => p.key);

// ---- the configuration ----
const REFUSED = ['0.0.0.0', '::', '::1', '192.0.2.10', '198.51.100.7', '127.0.0.2', '::ffff:127.0.0.1', '', 'localhost', null];
for (const bind of REFUSED) ok(errorsOf(folder({ bind })).includes('server.bind'), `HTTP on ${bind === null ? 'no address (the default)' : `"${bind}"`} is refused`);
ok(errorsOf(folder({}), { STEWARD_ADDRESS: '0.0.0.0' }).includes('server.bind'), 'HTTP on another address through STEWARD_ADDRESS is refused');
ok(errorsOf(folder({})).length === 0, 'HTTP on 127.0.0.1 is allowed and needs no cert_dir', errorsOf(folder({})).join());
ok(errorsOf(folder({ auth: 'rp_id = "steward.example.lan"' })).includes('auth.rp_id'), 'another name than localhost is refused');
for (const [origin, good] of /** @type {Array<[string, boolean]>} */ ([['http://localhost:8420', true], ['http://localhost:9000', true], ['https://localhost:8420', false], ['http://steward.example.lan', false], ['http://127.0.0.1:8420', false], ['http://localhost.example.lan', false]])) {
  ok(errorsOf(folder({ auth: `rp_id = "localhost"\norigin = "${origin}"` })).includes('auth.origin') !== good, `origin ${origin} is ${good ? 'allowed' : 'refused'}`);
  ok(errorsOf(folder({ server: `public_url = "${origin}"` })).includes('server.public_url') !== good, `public_url ${origin} is ${good ? 'allowed' : 'refused'}`);
}
const typo = folder({});
fs.writeFileSync(path.join(typo, 'steward.toml'), fs.readFileSync(path.join(typo, 'steward.toml'), 'utf8').replace('"none"', '"off"'));
ok(errorsOf(typo).includes('server.tls.mode'), 'an unknown mode is refused');
const originOf = (extra) => siteOrigin(loadConfig({ dir: folder(extra), env: {} }).config);
ok(originOf({}) === 'http://localhost:8420' && originOf({ port: 80 }) === 'http://localhost' && originOf({ server: 'public_url = "http://localhost:9000"' }) === 'http://localhost:9000', 'the address the browser uses follows the port or public_url');
const secure = loadConfig({ dir: null, env: { STEWARD_CONFIG_DIR: process.env.STEWARD_CONFIG_DIR, STEWARD_ADDRESS: '0.0.0.0' } });
ok(secure.config.server.tls.mode === 'files' && !secure.problems.some((p) => p.key === 'server.bind'), 'with a certificate every address stays allowed');

// ---- the server ----
const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = /** @type {net.AddressInfo} */ (s.address()).port; s.close(() => resolve(p)); }); });
const home = path.join(tmp, 'home'); fs.mkdirSync(home);
const envFor = (dir) => ({ ...process.env, STEWARD_CONFIG_DIR: dir, STEWARD_HOME: home, STEWARD_LOG_LEVEL: 'warn' });
for (const bind of ['0.0.0.0', '192.0.2.10', '::']) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, encoding: 'utf8', timeout: 20_000, env: envFor(folder({ bind, port })) });
  ok(r.status === 1 && /only "127\.0\.0\.1" is allowed/.test(r.stderr), `server.js does not start with HTTP on ${bind}`, `${r.status} ${r.stderr.slice(-200)}`);
}
const dir = folder({ port });
// The installer starts nothing before this command says that the configuration is right.
const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'steward.js'), ...args], { encoding: 'utf8', timeout: 20_000, env: envFor(dir) });
const checked = cli('config', 'check'), shown = cli('config', 'show');
ok(checked.status === 0 && /config OK/.test(checked.stdout), 'steward config check accepts it', `${checked.stdout}${checked.stderr}`.slice(-300));
ok(shown.status === 0 && /^server\.tls\.mode = "none" {2}\[steward\.toml\]$/m.test(shown.stdout), 'steward config show has the mode, as the installer reads it', shown.stderr.slice(-200));
const add = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'steward.js'), 'user', 'add', 'alice', '--admin'], { encoding: 'utf8', input: 'a-long-password', env: envFor(dir) });
ok(add.status === 0, 'an admin is made', add.stderr.slice(-200));
spawnSync(process.execPath, [path.join(ROOT, 'bin', 'steward.js'), 'user', 'passkey-enroll', 'alice'], { env: envFor(dir) });
const OWN = `localhost:${port}`, logFile = path.join(tmp, 'server.log'), log = fs.openSync(logFile, 'w');
const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, stdio: ['ignore', log, log], env: envFor(dir) });
/** @returns {Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }>} */
const request = (method, url, headers = {}, body = null) => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { 'content-type': 'application/json', host: OWN, ...headers } }, (res) => {
    let b = ''; res.setEncoding('utf8'); res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode || 0, body: b, headers: res.headers }));
  });
  req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: 101, body: '', headers: res.headers }); });
  req.on('error', (e) => resolve({ status: 0, body: e.message, headers: {} }));
  req.end(body == null ? undefined : JSON.stringify(body));
});
const answers = async () => (await request('GET', '/healthz')).status === 200;
let up = await answers();
for (const stop = Date.now() + 30_000; !up && Date.now() < stop; up = await answers()) await sleep(100);
ok(up, 'the server starts on HTTP', fs.readFileSync(logFile, 'utf8').slice(-300));
if (up) {
  const page = await request('GET', '/login');
  ok(page.status === 200 && !page.headers['strict-transport-security'] && page.headers['content-security-policy'], 'the login page comes without HSTS, with the CSP', String(page.status));
  for (const host of ['evil.example', `evil.example:${port}`, `192.0.2.10:${port}`, 'localhost', `localhost:${port + 1}`]) {
    const r = await request('GET', '/login', { host });
    ok(r.status === 403 && r.body.includes(`http://${OWN}`), `Host "${host}" is refused with the right address`, `${r.status} ${r.body.slice(0, 80)}`);
  }
  const ip = await request('GET', '/login?back=%2F', { host: `127.0.0.1:${port}` });
  ok(ip.status === 302 && ip.headers.location === `http://${OWN}/login?back=%2F`, '127.0.0.1 is sent to localhost', `${ip.status} ${ip.headers.location}`);
  ok((await request('GET', '/healthz', { host: `127.0.0.1:${port}` })).status === 200, 'a health check on 127.0.0.1 works');
  const who = { user: 'alice', password: 'a-long-password' };
  ok((await request('POST', '/api/login', { origin: `https://${OWN}` }, who)).status === 403 && (await request('POST', '/api/login', { origin: `http://127.0.0.1:${port}` }, who)).status === 403, 'a login from another origin is refused');
  const login = await request('POST', '/api/login', { origin: `http://${OWN}` }, who);
  const cookie = String(login.headers['set-cookie']?.[0]);
  ok(login.status === 200 && /^steward=/.test(cookie) && !/secure/i.test(cookie) && /HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie), 'the login cookie is one that a browser takes on http://localhost', `${login.status} ${cookie.replace(/=[^;]*/, '=…')}`);
  const options = await request('POST', '/api/passkey/enroll/options', { origin: `http://${OWN}`, cookie: cookie.split(';')[0] }, {});
  ok(options.status === 200 && JSON.parse(options.body).rp.id === 'localhost', 'a passkey is made for localhost', options.body.slice(0, 100));
  const upgrade = (origin) => request('GET', '/terminal/ws', { origin, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==', 'sec-websocket-version': '13' });
  ok((await upgrade('http://evil.example')).status === 403 && (await upgrade(`http://${OWN}`)).status === 401, 'the terminal takes only our own origin and a full session');
  server.kill('SIGHUP'); await sleep(300);
  ok(await answers(), 'SIGHUP (a new certificate) does nothing without a certificate');
}
server.kill('SIGTERM');
await new Promise((r) => { server.on('exit', r); setTimeout(r, 5000); });
done();
