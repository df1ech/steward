// Small hardening: the window key never travels in a URL (EventSource/WebSocket get a one-time ticket), a push
// subscription must point at a known push service, and the configured llama-server user is quoted in the remote shell.
// Usage: node bin/test-small-hardening.mjs   (throwaway database and config, a fake ssh on PATH, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter, sha256, makeUser } from './fixtures/harness.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = tempData('small-hardening');
const { ok, done } = counter();
const sha = sha256;

const { db, setSetting } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const notifications = await import('../lib/notifications.js');

// A user whose windows need the window key (MFA on, a passkey, lock everywhere).
setSetting('mfa_on', true);
setSetting('passkey_per_window', 'everywhere');
const mkSession = (name) => {
  const { id, token } = makeUser(db, name, 'admin', { browser: 'desktop' });
  db.prepare('INSERT INTO passkeys (id, user, public_key, counter, created) VALUES (?, ?, ?, ?, ?)').run(`pk-${name}`, id, Buffer.from('p'), 0, Date.now());
  const s = auth.session({ headers: { cookie: `__Host-steward=${token}`, 'user-agent': 'desktop' }, socket: { remoteAddress: '127.0.0.1' } });
  const key = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO windows (token_hash, session, created) VALUES (?, ?, ?)').run(sha(key), s.token_hash, Date.now());
  return { s, key };
};
const a = mkSession('anna');
const b = mkSession('bert');
const req = (url, headers = {}, method = 'GET') => ({ method, url, headers });

ok(auth.full(a.s), 'test session is full');
ok(auth.windowOk(req('/api/conversations', { 'x-steward-window': a.key }), a.s), 'the window key in the header opens the window');
ok(auth.windowOk(req('/api/conversations', { 'x-claude-venster': a.key }), a.s), 'the old header name still opens the window (tabs opened before the update)');
ok(!auth.windowOk(req('/api/conversations'), a.s), 'no key, no ticket: locked');
for (const url of [`/api/stream?v=${a.key}`, `/api/conversations/x/export?v=${a.key}`, `/api/attachments/x/1-1-a.png?v=${a.key}`, `/api/file?filePath=/x&raw=1&v=${a.key}`, `/terminal/ws?v=${a.key}`]) {
  ok(!auth.windowOk(req(url), a.s), `the window key in the URL is refused: ${url.split('?')[0]}`);
}
const t1 = auth.issueTicket(a.s, '/api/stream');
ok(t1 !== a.key && auth.windowOk(req(`/api/stream?t=${t1}`), a.s), 'a ticket opens the stream');
ok(!auth.windowOk(req(`/api/stream?t=${t1}`), a.s), 'a ticket works only once');
const t2 = auth.issueTicket(a.s, '/api/stream');
ok(!auth.windowOk(req(`/api/stream?t=${t2}`), b.s) && !auth.windowOk(req(`/api/stream?t=${t2}`), a.s), 'a ticket of another session is refused and then spent');
const t3 = auth.issueTicket(a.s, '/api/stream');
ok(!auth.windowOk(req(`/terminal/ws?t=${t3}`), a.s), 'a stream ticket does not open the terminal');
const t4 = auth.issueTicket(a.s, '/terminal/ws');
ok(auth.windowOk(req(`/terminal/ws?t=${t4}`), a.s), 'a terminal ticket opens the terminal socket');
const t5 = auth.issueTicket(a.s, '/api/stream');
ok(!auth.windowOk(req(`/api/conversations?t=${t5}`), a.s) && !auth.windowOk(req(`/api/stream?t=${t5}`, {}, 'POST'), a.s), 'a ticket only works for GET on its own path');
let threw = false;
try { auth.issueTicket(a.s, '/api/conversations/x/export'); } catch { threw = true; }
ok(threw, 'no tickets for other paths (files are fetched with the header)');
const realNow = Date.now;
const t6 = auth.issueTicket(a.s, '/api/stream');
Date.now = () => realNow() + 31_000;
const late = auth.windowOk(req(`/api/stream?t=${t6}`), a.s);
Date.now = realNow;
ok(!late, 'an expired ticket is refused');
for (let i = 0; i < 1100; i++) auth.issueTicket(a.s, '/api/stream');
const t7 = auth.issueTicket(a.s, '/api/stream');
ok(auth.windowOk(req(`/api/stream?t=${t7}`), a.s), 'the ticket store stays bounded and the newest ticket works');

// #765 whoever keeps asking for tickets only pushes out their own, also with many sessions
{
  const again = () => { // another session of anna
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, 1, ?)').run(sha(token), a.s.user, Date.now(), Date.now() + 3600e3, '127.0.0.1', 'local', 'desktop');
    return auth.session({ headers: { cookie: `__Host-steward=${token}` }, socket: { remoteAddress: '127.0.0.1' } });
  };
  const many = Array.from({ length: 30 }, again);
  for (const [name, sessionAt] of /** @type {[string, (i: number) => any][]} */ ([['one session', () => a.s], ['thirty sessions', (i) => many[i % many.length]]])) {
    const stream = auth.issueTicket(b.s, '/api/stream'), terminal = auth.issueTicket(b.s, '/terminal/ws');
    let last = '';
    for (let i = 0; i < 3000; i++) last = auth.issueTicket(sessionAt(i), '/api/stream');
    ok(auth.windowOk(req(`/api/stream?t=${stream}`), b.s) && auth.windowOk(req(`/terminal/ws?t=${terminal}`), b.s), `#765 3000 tickets of ${name}: those of another user still work`);
    ok(auth.windowOk(req(`/api/stream?t=${last}`), sessionAt(2999)), `#765 ${name}: the newest own ticket works`);
  }
  const first = auth.issueTicket(a.s, '/api/stream'), tabs = Array.from({ length: 60 }, () => auth.issueTicket(a.s, '/api/stream'));
  ok([first, ...tabs].every((t) => auth.windowOk(req(`/api/stream?t=${t}`), a.s)), '#765 sixty windows of one user that reconnect at the same moment all get in');
}

// Push subscriptions only for the browsers' push services.
const keys = { p256dh: 'x', auth: 'y' };
const subscribes = (endpoint) => { try { notifications.subscribe({ endpoint, keys }, 't'); return true; } catch { return false; } };
for (const e of ['https://fcm.googleapis.com/fcm/send/a', 'https://updates.push.services.mozilla.com/wpush/v2/a', 'https://web.push.apple.com/a', 'https://wns2-db5p.notify.windows.com/w/?token=a']) {
  ok(subscribes(e), `known push service accepted: ${new URL(e).hostname}`);
}
for (const e of ['https://192.0.2.70:8123/api/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/a', 'http://fcm.googleapis.com/a', 'https://u:p@fcm.googleapis.com/a', 'https://fcm.googleapis.com:8443/a', 'not a url']) {
  ok(!subscribes(e), `push endpoint refused: ${e}`);
}

// RUN_USER is quoted in the remote shell (the config check already refuses odd user names; this is the second
// barrier, so a looser check later cannot turn the name into shell code). A fake ssh records the remote script.
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'small-hardening-cfg-'));
for (const f of fs.readdirSync(path.join(HERE, 'fixtures', 'config'))) fs.copyFileSync(path.join(HERE, 'fixtures', 'config', f), path.join(cfg, f));
const toml = path.join(cfg, 'steward.toml');
ok(fs.readFileSync(toml, 'utf8').includes('run_user = "llm"'), 'fixture has run_user = "llm"');
const fake = path.join(tmp, 'bin');
fs.mkdirSync(fake);
const seen = path.join(tmp, 'ssh-input');
fs.writeFileSync(path.join(fake, 'ssh'), `#!/bin/sh\ncat >> '${seen}'\nexit 1\n`, { mode: 0o755 });
const probe = `const l = await import(${JSON.stringify(path.join(HERE, '..', 'lib', 'local.js'))}); await l.status({ fresh: true }).catch(() => {}); process.exit(0);`;
execFileSync(process.execPath, ['--input-type=module', '-e', probe], { env: { ...process.env, PATH: `${fake}:${process.env.PATH}`, STEWARD_CONFIG_DIR: cfg, STEWARD_DATA: tmp }, encoding: 'utf8', timeout: 30000 });
const script = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : '';
ok(script.includes("pgrep -u 'llm' -x llama-server"), 'run_user is quoted in the remote script', script.split('\n').find((x) => x.includes('pgrep')) || '(no ssh call)');

fs.rmSync(cfg, { recursive: true, force: true });
fs.rmSync(tmp, { recursive: true, force: true });
done();
