// server.js as a real process (temporary home, data folder, sockets and a throwaway self-signed certificate): HTML under
// /static/ is not served, the terminal CSP ignores the query, a second instance on the same sockets stops before it
// touches the turn state of the running one, and a double SIGTERM stops once and does not hang on open connections.
// Usage: node bin/test-server-process.mjs   (needs openssl; listens on 127.0.0.1 only)
import './fixtures/env.mjs';
import { makeUser } from './fixtures/harness.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let failed = 0;
const ok = (c, name, extra = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${c ? '' : ` — ${extra}`}`); if (!c) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-server-'));
const cert = path.join(tmp, 'cert');
const home = path.join(tmp, 'home');
fs.mkdirSync(cert); fs.mkdirSync(home);
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-keyout', path.join(cert, 'privkey.pem'), '-out', path.join(cert, 'fullchain.pem')], { stdio: 'ignore' });

const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = /** @type {import('node:net').AddressInfo} */ (s.address()); s.close(() => done(port)); }); });
const DATA = process.env.STEWARD_DATA;
// The fixture config with an address for the link "Source code".
const CONFIG = path.join(tmp, 'config'), SOURCE = 'https://git.example.lan/homelab/steward';
fs.cpSync(process.env.STEWARD_CONFIG_DIR, CONFIG, { recursive: true });
fs.mkdirSync(path.join(CONFIG, 'conf.d'), { recursive: true });
fs.writeFileSync(path.join(CONFIG, 'conf.d', '90-source.toml'), `[ui]\nsource_url = "${SOURCE}"\n`);
const envFor = (port) => ({ ...process.env, STEWARD_CONFIG_DIR: CONFIG, STEWARD_CERT: cert, STEWARD_PORT: String(port), STEWARD_ADDRESS: '127.0.0.1', STEWARD_HOME: home, STEWARD_LOG_LEVEL: 'warn' });
function startServer(port) {
  /** @typedef {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable>} ServerProcess */
  const p = /** @type {ServerProcess & { output: string, done: Promise<{ code: number | null, signal: string | null, at: number }> }} */ (
    spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env: envFor(port), stdio: ['ignore', 'pipe', 'pipe'] }));
  p.output = '';
  p.stdout.on('data', (d) => { p.output += d; });
  p.stderr.on('data', (d) => { p.output += d; });
  p.done = new Promise((done) => p.on('exit', (code, signal) => done({ code, signal, at: Date.now() })));
  return p;
}
const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
const get = (port, url) => new Promise((done) => {
  const req = https.get({ host: '127.0.0.1', port, path: url, agent }, (res) => {
    let body = ''; res.setEncoding('utf8'); res.on('data', (d) => { body += d; }); res.on('end', () => done({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', (e) => done({ status: 0, error: e.message }));
});
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(100); } return false; };

const portA = await freePort();
const a = startServer(portA);
const up = await until(async () => (await get(portA, '/api/version')).status === 200, 30000);
ok(up, 'the first instance starts', a.output.slice(-400));
if (!up) { a.kill('SIGKILL'); process.exit(1); }
ok(JSON.parse((await get(portA, '/api/version')).body).source === SOURCE, 'the version for the menu comes with the address of the source');

// ---- audit 16 (3-6): a body is only read for a logged-in browser: broken JSON without a cookie is 401, not 400 ----
{
  const code = await new Promise((done) => {
    const req = https.request({ host: '127.0.0.1', port: portA, path: '/api/conversations/x/message', method: 'POST', agent, headers: { origin: 'https://steward.example.lan', 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => done(res.statusCode)); });
    req.on('error', () => done(0));
    req.end('{ broken');
  });
  ok(code === 401, 'a write without a login is refused before the body is parsed', String(code));
}

// ---- #508: every text file says that it is UTF-8, also in front of the login ----
{
  const wrong = [];
  for (const url of ['/login', '/sw.js', '/manifest.webmanifest', '/static/shared/shown-text.js', '/static/vendor/marked.js', '/static/style.css', '/static/js/api.js']) {
    const r = await get(portA, url);
    if (r.status !== 200 || !/; ?charset=utf-8$/i.test(String(r.headers?.['content-type']))) wrong.push(`${url} ${r.status} ${r.headers?.['content-type']}`);
  }
  ok(wrong.length === 0, 'pages, scripts and styles carry charset=utf-8', wrong.join(' | '));
}

// ---- /healthz: no login, exactly { ok, version }, no cookie; admin actions keep the origin (CSRF) check ----
{
  const h = await get(portA, '/healthz');
  let body = null;
  try { body = JSON.parse(h.body); } catch { /* reported below */ }
  ok(h.status === 200 && body && Object.keys(body).sort().join() === 'ok,version' && body.ok === true, '/healthz without a login: 200 { ok, version }', `${h.status} ${String(h.body).slice(0, 120)}`);
  ok(!h.headers['set-cookie'] && /default-src 'self'/.test(h.headers['content-security-policy'] || ''), '/healthz: no cookie, the usual security headers');
  ok(!String(h.body).includes(home) && !String(h.body).includes(os.hostname()), '/healthz: no paths or host name');
  const post = (pathName, headers) => new Promise((done) => {
    const req = https.request({ host: '127.0.0.1', port: portA, path: pathName, method: 'POST', agent, headers: { 'content-type': 'application/json', ...headers } }, (res) => { res.resume(); res.on('end', () => done(res.statusCode)); });
    req.on('error', () => done(0)); req.end('{}');
  });
  for (const u of ['/api/self-check/cleanup-period', '/api/self-check/claude-json-restore']) {
    ok(await post(u, {}) === 403, `${u} without Origin: 403 (CSRF)`);
    ok(await post(u, { origin: 'https://evil.example' }) === 403, `${u} from another origin: 403`);
    ok(await post(u, { origin: 'https://steward.example.lan' }) === 401, `${u} from the own page without a login: 401`);
  }
}

// ---- HTML under /static/: the pages have their own routes with the login and role checks ----
for (const url of ['/static/settings.html', '/static/Settings.HTML', '/static/users.html?x=1', '/static/settings%2Ehtml', '/static/terminal.htm']) {
  const r = await get(portA, url);
  ok(r.status === 404, `${url} is not served`, String(r.status));
}
ok((await get(portA, '/static/offline.html')).status === 200, 'the offline page of the service worker is still served');
for (const url of ['/help/steward-manual.pdf', '/help/search.json', '/help/img/x']) ok((await get(portA, url)).status === 401, `${url} without a login: 401`);
ok((await get(portA, '/help')).headers.location === '/login?back=%2Fhelp' && [404, 401].includes((await get(portA, '/static/help.html')).status), '/help without a login: the login page');
ok((await get(portA, '/static/js/language.js')).status === 200, 'other static files are still served');

// ---- write actions only from the own page: the chat tag route (a new write route) gets the same origin check ----
const sendTags = (port, method, url, headers) => new Promise((done) => {
  const req = https.request({ host: '127.0.0.1', port, path: url, method, agent, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
    let body = ''; res.setEncoding('utf8'); res.on('data', (d) => { body += d; }); res.on('end', () => done({ status: res.statusCode, body }));
  });
  req.on('error', (e) => done({ status: 0, error: e.message }));
  req.end('{"tags":["x"]}');
});
for (const [label, headers] of [['without an Origin', {}], ['from another site', { origin: 'https://evil.example' }]]) {
  const r = await sendTags(portA, 'PUT', '/api/conversations/some-chat/tags', headers);
  ok(r.status === 403 && /Invalid origin/.test(r.body), `PUT chat tags ${label} → 403`, `${r.status} ${r.body}`);
}

// ---- CSP: the terminal page needs inline styles, also with a query ----
const csp = async (url) => String((await get(portA, url)).headers?.['content-security-policy'] || '');
ok(/style-src 'self' 'unsafe-inline'/.test(await csp('/terminal')), '/terminal gets inline styles');
ok(/style-src 'self' 'unsafe-inline'/.test(await csp('/terminal?x=1')), '/terminal?x=1 gets the same CSP', await csp('/terminal?x=1'));
ok(!/unsafe-inline/.test(await csp('/?terminal')) && !/unsafe-inline/.test(await csp('/status?x=/terminal')), 'other pages stay strict');

// ---- CSRF: the login-session routes (#132) refuse a changing request without our Origin, before the login check ----
const send = (port, method, url, headers = {}) => new Promise((done) => {
  const req = https.request({ host: '127.0.0.1', port, path: url, method, agent, headers }, (res) => { res.resume(); res.on('end', () => done(res.statusCode)); });
  req.on('error', () => done(0));
  req.end();
});
for (const [method, url] of [['DELETE', '/api/me/sessions/abc'], ['POST', '/api/me/sessions/revoke-others'], ['DELETE', '/api/sessions/abc']]) {
  ok(await send(portA, method, url) === 403, `${method} ${url} without Origin: 403`);
  ok(await send(portA, method, url, { origin: 'https://evil.example.com' }) === 403, `${method} ${url} with a foreign Origin: 403`);
}
ok((await get(portA, '/api/me/sessions')).status === 401, 'GET /api/me/sessions without a login: 401');

// ---- a <form> in one of our own pages (#323) has our Origin and the cookie, but it cannot write: a form is a navigation
// and never sends JSON. Without Sec-Fetch-Mode (an old browser) its content type is refused. ----
{
  const own = { origin: 'https://steward.example.lan' }, url = '/api/me/sessions/revoke-others';
  const form = (type) => ({ ...own, 'content-type': type, 'content-length': '0' });
  // Without a login nothing of the body is read (401); the content type is judged for a logged-in browser.
  const sessions = new Database(path.join(DATA, 'steward.db'));
  const { cookie } = makeUser(sessions, 'former', 'admin');
  sessions.close();
  for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
    ok(await send(portA, 'POST', url, { ...form(type), 'sec-fetch-mode': 'navigate' }) === 403, `form POST (${type}) from our own page: 403`);
    ok(await send(portA, 'POST', url, { ...form(type), cookie }) === 415, `form POST (${type}) without Sec-Fetch-Mode: 415`);
    ok(await send(portA, 'POST', url, form(type)) === 401, `the same without a login: 401, body unread`);
  }
  ok(await send(portA, 'POST', url, { ...own, 'sec-fetch-mode': 'cors' }) === 401, 'a fetch from the page still reaches the route (401: no login)');
}

// ---- a second instance on the same sockets stops before touching the turn state ----
const db = new Database(path.join(DATA, 'steward.db'));
db.prepare("INSERT INTO conversations (id, title, created, updated, turn) VALUES ('busy-chat', 'Busy', 1, 1, 'busy')").run();
const portB = await freePort();
const b = startServer(portB);
const endB = await Promise.race([b.done, sleep(30000).then(() => null)]);
if (!endB) b.kill('SIGKILL');
ok(endB && endB.code !== 0, 'the second instance stops with an error', JSON.stringify(endB));
ok(/already answers/.test(b.output), 'it names the socket that is taken', b.output.slice(-300));
ok(db.prepare("SELECT turn FROM conversations WHERE id = 'busy-chat'").get().turn === 'busy', 'the busy chat of the running instance is untouched');
ok((await get(portB, '/api/version')).status === 0, 'the second instance never listened');
ok((await get(portA, '/api/version')).status === 200, 'the first instance still runs');

// ---- SIGUSR1 from another process of this user opens no debugger (it would reach the memory of the server, #302) ----
a.kill('SIGUSR1');
await sleep(500);
ok(!/Debugger listening/.test(a.output) && (await get(portA, '/api/version')).status === 200, 'SIGUSR1 is ignored', a.output.slice(-200));

// ---- the levels in the database only count when the server stored them itself (#302) ----
{
  const text = "SELECT count(*) AS n FROM events WHERE kind = 'security' AND text LIKE '%outside Steward%'";
  ok(db.prepare(text).get().n === 0, 'a normal start reports no change from outside');
}

// ---- changed in the database while it runs, and nothing asked about it yet: the stop undoes it, or the next start would
// take it over (#659) ----
db.prepare("UPDATE conversations SET level = 'all' WHERE id = 'busy-chat'").run();
db.prepare("INSERT INTO conversations (id, title, created, updated, level) VALUES ('foreign-chat', 'Foreign', 1, 1, 'all')").run();
db.prepare("INSERT INTO settings (key, value) VALUES ('fixed_rules', '[\"workstation\"]') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

// ---- stopping: a second signal does nothing, open connections do not hold the exit up ----
const held = net.connect(process.env.STEWARD_PERMISSION); // a Claude CLI that keeps its permission connection open
await new Promise((done) => { held.once('connect', done); held.once('error', done); });
held.on('error', () => {});
const stopsBefore = db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'restart' AND text LIKE 'steward stops%'").get().n;
const t0 = Date.now();
a.kill('SIGTERM');
await sleep(30);
a.kill('SIGTERM');
const endA = await Promise.race([a.done, sleep(10000).then(() => null)]);
if (!endA) a.kill('SIGKILL');
ok(endA && endA.code === 0, 'the first instance exits cleanly', JSON.stringify(endA));
ok(endA && endA.at - t0 < 4000, 'an open socket connection does not hold the stop until the fallback', endA ? `${endA.at - t0} ms` : 'hung');
const stops = db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'restart' AND text LIKE 'steward stops%'").get().n - stopsBefore;
ok(stops === 1, 'two signals stop once', String(stops));
{
  const levels = db.prepare("SELECT id, level FROM conversations WHERE id IN ('busy-chat', 'foreign-chat') ORDER BY id").all().map((r) => `${r.id}:${r.level}`).join(' ');
  const fixed = db.prepare("SELECT value FROM settings WHERE key = 'fixed_rules'").get()?.value;
  const said = db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'security' AND text LIKE '%outside Steward%'").get().n;
  ok(levels === 'busy-chat:ask foreign-chat:ask' && fixed === '[]' && said === 3, 'a level, a chat and a permanent rule written by another process do not survive the stop, each is reported', `${levels} ${fixed} ${said}`);
}
held.destroy();
agent.destroy();
db.close();

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAIL` : 'all OK');
process.exit(failed ? 1 : 0);
