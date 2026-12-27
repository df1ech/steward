// Backup archives carry no secrets: no sessions or window keys, no password hashes, no push subscriptions, no VAPID
// key (neither in the database copy nor in settings.json); passkeys and normal settings stay. A database without
// the VAPID private key (a restored archive) gets a new key pair and drops the old subscriptions.
// The name avoids the word secret: a broad .gitignore line once dropped this test from a delivery (#340).
// Usage: node bin/test-backup-content.mjs   (throwaway database, local archive only, no ssh)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempData, counter } from './fixtures/harness.mjs';
const tmp = tempData('backup-content');
const { ok, done } = counter();

const { db, setting, setSetting } = await import('../lib/db.js');
await import('../lib/agent.js'); // creates the chat tables the archive counts
const notifications = await import('../lib/notifications.js');
const backup = await import('../lib/backup.js');
const { default: Database } = await import('better-sqlite3');

const HASH = 'scrypt$32768$8$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNo';
const uid = Number(db.prepare('INSERT INTO users (name, password, created, role) VALUES (?, ?, ?, ?)').run('boss', HASH, Date.now(), 'admin').lastInsertRowid);
db.prepare('INSERT INTO passkeys (id, user, public_key, counter, created) VALUES (?, ?, ?, ?, ?)').run('pk1', uid, Buffer.from('public'), 0, Date.now());
db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('t'.repeat(64), uid, Date.now(), Date.now() + 1e6, '127.0.0.1', 'local', 1, 'x');
const pub = notifications.publicKey();
const priv = setting('vapid').privateKey;
notifications.subscribe({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p256dh-marker', auth: 'auth-marker' } }, 'phone');
setSetting('api_token_test', 'tok-marker');
setSetting('default_level', 'ask');

const name = await backup.make('test');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-content-out-'));
execFileSync('tar', ['xzf', path.join(backup.MAP, name), '-C', out]);
const copy = new Database(path.join(out, 'steward.db'), { readonly: true });
const json = fs.readFileSync(path.join(out, 'settings.json'), 'utf8');
const raw = fs.readFileSync(path.join(out, 'steward.db')).toString('latin1');

ok(copy.prepare('SELECT password FROM users WHERE name = ?').get('boss').password === '', 'no password hash in the database copy');
ok(copy.prepare('SELECT COUNT(*) n FROM passkeys').get().n === 1, 'passkeys (public keys) stay');
ok(copy.prepare('SELECT COUNT(*) n FROM sessions').get().n === 0 && copy.prepare('SELECT COUNT(*) n FROM windows').get().n === 0, 'no sessions or window keys');
ok(copy.prepare('SELECT COUNT(*) n FROM push_subscriptions').get().n === 0, 'no push subscriptions');
ok(!copy.prepare("SELECT 1 FROM settings WHERE key IN ('vapid', 'api_token_test')").get(), 'no secret settings in the database copy');
ok(copy.prepare("SELECT value FROM settings WHERE key = 'default_level'").get()?.value === '"ask"', 'normal settings stay');
ok(!json.includes(priv) && !json.includes('vapid') && !json.includes('tok-marker') && json.includes('default_level'), 'settings.json: no secrets, normal settings yes');
ok(![priv, HASH, 'auth-marker', 'tok-marker'].some((x) => raw.includes(x)), 'no secret bytes left anywhere in the database file (VACUUM)');
ok(/steward recover password/.test(fs.readFileSync(path.join(out, 'RESTORE.txt'), 'utf8')), 'the restore text says how to set a password');
ok(setting('vapid').privateKey === priv && db.prepare('SELECT password FROM users WHERE id = ?').get(uid).password === HASH, 'the live database keeps its secrets');
copy.close();

// What a restored archive looks like: public key without private key, an old subscription.
setSetting('vapid', { publicKey: pub });
const fresh = notifications.publicKey();
ok(fresh !== pub && setting('vapid').privateKey && notifications.subscriptions().length === 0, 'restored database: new VAPID pair, old subscriptions dropped');

fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(tmp, { recursive: true, force: true });
done();
