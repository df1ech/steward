#!/usr/bin/env node
// The terminal websocket (lib/terminal.js) is a shell as the service user, so the upgrade must pass every lock before a byte reaches
// ttyd: the exact path, an allowed network, the exact Origin, a full session of an enabled user that has not expired,
// the window lock and the admin role. Only then the request goes to ttyd, rewritten (no cookie passes on).
// Usage: node bin/test-terminal.mjs   (throwaway database, fake ttyd on a temporary Unix socket, loopback only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tempData, counter, makeUser, sha256 } from './fixtures/harness.mjs';

const tmp = tempData('terminal');
const TTYD = path.join(tmp, 'ttyd.sock');
process.env.STEWARD_TTYD = TTYD;
const { ok, done } = counter();

const { db, setSetting } = await import('../lib/db.js');
const { ORIGIN } = await import('../lib/auth.js');
const terminal = await import('../lib/terminal.js');

// Fake ttyd: records what arrives, answers the upgrade and then echoes.
let ttydSaw = '';
const ttyd = net.createServer((c) => {
  let first = true;
  c.on('data', (d) => {
    if (first) { first = false; ttydSaw = String(d); c.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); return; }
    c.write(d);
  });
  c.on('error', () => {});
});
await new Promise((r) => ttyd.listen(TTYD, () => r(null)));

const server = http.createServer((_req, res) => { res.statusCode = 404; res.end(); });
terminal.link(server);
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
const PORT = /** @type {import('node:net').AddressInfo} */ (server.address()).port;

// One raw upgrade request → { status, socket } (socket left open on 101).
/** @param {{ url?: string, origin?: string | null, cookie?: string, extra?: Record<string, string> }} [o] */
function upgrade({ url = '/terminal/ws', origin = ORIGIN, cookie, extra = {} } = {}) {
  return new Promise((resolve) => {
    const s = net.connect(PORT, '127.0.0.1');
    const headers = {
      Host: 'steward.example.lan', Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), ...extra,
    };
    s.write(`GET ${url} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    let buf = '';
    const end = (status) => { clearTimeout(timer); resolve({ status, socket: s }); };
    const timer = setTimeout(() => end(0), 3000);
    s.on('data', (d) => { buf += d; const m = buf.match(/^HTTP\/1\.1 (\d{3})/); if (m && buf.includes('\r\n\r\n')) end(Number(m[1])); });
    s.on('error', () => end(-1));
    s.on('close', () => end(Number(buf.match(/^HTTP\/1\.1 (\d{3})/)?.[1] || -1)));
  });
}
const status = async (o) => { const r = await upgrade(o); r.socket.destroy(); return r.status; };

const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
setSetting('mfa_on', true);

ok(await status({ url: '/terminal/other', cookie: admin.cookie }) === 404, 'another path: 404');
ok(await status({ url: '/terminal/ws/../ws', cookie: admin.cookie }) === 404, 'a path with .. is not the terminal path');
ok(await status({ origin: null, cookie: admin.cookie }) === 403, 'no Origin: 403');
ok(await status({ origin: 'https://evil.example', cookie: admin.cookie }) === 403, 'a foreign Origin: 403');
ok(await status({ origin: `${ORIGIN}.evil.example`, cookie: admin.cookie }) === 403, 'an Origin that only starts like ours: 403');
ok(await status({}) === 401, 'no session cookie: 401');
ok(await status({ cookie: '__Host-steward=not-a-real-token' }) === 401, 'an unknown token: 401');
ok(await status({ cookie: alice.cookie }) === 403, 'role user: 403 (admin only)');

{
  const half = makeUser(db, 'half', 'admin');
  db.prepare('UPDATE sessions SET mfa = 0 WHERE user = ?').run(half.id);
  ok(await status({ cookie: half.cookie }) === 401, 'a half session (password without passkey, MFA on): 401');
  const old = makeUser(db, 'old', 'admin');
  db.prepare('UPDATE sessions SET expires = ? WHERE user = ?').run(Date.now() - 1000, old.id);
  ok(await status({ cookie: old.cookie }) === 401, 'an expired session: 401');
  const off = makeUser(db, 'off', 'admin');
  db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(off.id);
  ok(await status({ cookie: off.cookie }) === 401, 'a disabled admin: 401');
  const lan = makeUser(db, 'lan', 'admin');
  db.prepare("UPDATE sessions SET network = 'lan' WHERE user = ?").run(lan.id);
  ok(await status({ cookie: lan.cookie }) === 401, 'a session that began on another network: 401');
}

{
  const r = await upgrade({ cookie: admin.cookie, extra: { 'X-Test': 'kept-out' } });
  ok(r.status === 101, 'admin with a full session: 101 from ttyd');
  ok(terminal.countOpen() === 1, 'the connection is counted as open');
  ok(/^GET \/ws HTTP\/1\.1\r\n/.test(ttydSaw) && ttydSaw.includes('Host: localhost'), 'ttyd gets its own request line and host');
  ok(!/cookie|__Host-steward|X-Test|steward\.example\.lan/i.test(ttydSaw), 'no cookie, other header or our host name passes on to ttyd');
  const echo = await new Promise((res) => { r.socket.once('data', (d) => res(String(d))); r.socket.write('ping'); setTimeout(() => res(''), 2000); });
  ok(echo === 'ping', 'after the upgrade bytes flow both ways');
  terminal.closeAll();
  await new Promise((res) => setTimeout(res, 100));
  ok(terminal.countOpen() === 0, 'closeAll closes every terminal');
  const events = db.prepare("SELECT text FROM events WHERE kind = 'terminal'").all().map((e) => e.text);
  ok(events.some((t) => t.includes('boss')), 'opening is recorded as an event with the user name');
}

{
  // #504: an open terminal looks at the session and the role again; the interval is run by hand here.
  const realInterval = globalThis.setInterval;
  const checks = [];
  globalThis.setInterval = /** @type {typeof setInterval} */ (/** @type {unknown} */ ((fn, ms, ...a) => { if (ms === 30_000) checks.push(fn); return realInterval(fn, ms, ...a); }));
  const boss3 = makeUser(db, 'boss3', 'admin');
  const r = await upgrade({ cookie: boss3.cookie });
  globalThis.setInterval = realInterval;
  const closed = new Promise((res) => { r.socket.once('close', () => res(true)); setTimeout(() => res(false), 2000); });
  checks[0]();
  ok(r.status === 101 && checks.length === 1 && terminal.countOpen() === 1, '#504 while the user is admin the terminal stays open');
  db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(boss3.id);
  checks[0]();
  ok(await closed && terminal.countOpen() === 0, '#504 no longer admin: the terminal closes at the next check');
  ok(db.prepare("SELECT 1 FROM events WHERE kind = 'terminal' AND text LIKE '%boss3%no longer admin%'").get(), '#504 the reason is in the history');
}

{
  // Window lock: with passkey_per_window everywhere and a passkey, the upgrade also needs a known window key.
  setSetting('passkey_per_window', 'everywhere');
  db.prepare('INSERT INTO passkeys (id, user, public_key, counter, created) VALUES (?, ?, ?, 0, ?)').run('pk1', admin.id, Buffer.from('x'), Date.now());
  ok(await status({ cookie: admin.cookie }) === 401, 'window lock on, no window key: 401');
  ok(await status({ cookie: admin.cookie, extra: { 'X-Steward-Window': 'made-up' } }) === 401, 'window lock on, unknown window key: 401');
  const key = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO windows (token_hash, session, created) VALUES (?, ?, ?)').run(sha256(key), sha256(admin.token), Date.now());
  ok(await status({ cookie: admin.cookie, extra: { 'X-Steward-Window': key } }) === 101, 'window lock on, the window key of this session: 101');
  const other = makeUser(db, 'boss2', 'admin');
  db.prepare('INSERT INTO passkeys (id, user, public_key, counter, created) VALUES (?, ?, ?, 0, ?)').run('pk2', other.id, Buffer.from('x'), Date.now());
  ok(await status({ cookie: other.cookie, extra: { 'X-Steward-Window': key } }) === 401, 'a window key of another session does not count');
  terminal.closeAll();
  setSetting('passkey_per_window', 'off');
}

{
  // An address outside lan/vpn/loopback: refused before the session is even looked at.
  let answer = '';
  const req = Object.assign(new EventEmitter(), { url: '/terminal/ws', headers: { origin: ORIGIN, cookie: admin.cookie }, socket: { remoteAddress: '203.0.113.9' } });
  const sock = Object.assign(new EventEmitter(), { end: (t) => { answer = t; }, destroy() {} });
  server.emit('upgrade', req, sock, Buffer.alloc(0));
  ok(/^HTTP\/1\.1 403 /.test(answer), 'a connection from an address outside the allowed networks: 403', answer.split('\r\n')[0]);
}

{
  await new Promise((r) => ttyd.close(r));
  fs.rmSync(TTYD, { force: true });
  ok(await status({ cookie: admin.cookie }) === 502, 'ttyd not running: 502');
  ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'error' AND text LIKE 'Terminal unreachable%'").get().n === 1, 'an unreachable ttyd is recorded as an error event');
}

server.close();
done();
