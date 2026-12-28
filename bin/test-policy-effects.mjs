#!/usr/bin/env node
// What the code does when the policy values of the configuration (#927) are changed: sign-in, users, kept copies, fallbacks,
// notifications, the automatic model choice, attachments and what the browser is told. bin/test-policy-settings.mjs has every
// key with its default and range. Usage: node bin/test-policy-effects.mjs   (temporary folders and database only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { counter, makeUser, tempData } from './fixtures/harness.mjs';

const { ok, done } = counter();
const tmp = tempData('steward-policy-effects');
const DAY = 86_400_000, MB = 1024 * 1024;
const dir = path.join(tmp, 'config'), certs = path.join(tmp, 'certs');
fs.mkdirSync(dir); fs.mkdirSync(certs);
fs.writeFileSync(path.join(dir, 'steward.toml'), `schema = 1
server.tls.cert_dir = "${certs}"
[auth]
rp_id = "steward.example.lan"
session_max_days = 7
login_attempts = 3
login_block_minutes = 60
password_min_length = 14
passkey_step_minutes = 3
multi_user = true
[paths]
home = "${tmp}"
memory = "${path.join(tmp, 'notes')}"
[retention]
checkpoint_days = 10
fallback_days = 12
db_copies = 1
db_copy_days = 5
claude_json_copies = 4
claude_json_days = 6
memory_versions = 6
file_versions = 5
[fallback]
snapshots_keep = 5
storage_max_percent = 70
max_copy_mb = 300
[status]
certificate_warn_days = 21
certificate_error_days = 3
cleanup_min_days = 60
cleanup_fix_days = 400
[backup]
queue_days = 20
[notify]
hold_seconds = 0
max_hold_seconds = 0
[notify.push]
extra_hosts = ["push.example.com"]
[limits]
max_message_mb = 3
max_attachment_mb = 2
max_attachments = 4
restart_wait_minutes = 45
[voice]
max_seconds = 90
[models.auto]
light = "haiku/low"
medium = "sonnet/high"
heavy = "fable/high"
item_small = "haiku/medium"
item_medium = "fable/medium"
item_large = "opus/max"
estimator = "haiku/low"
estimator_context = "looks after a web shop"
[local_llm]
host = "192.0.2.9"
compact_window = 20000
unreachable_hint = "off at night"
[local_llm.model.first-model]
label = "First"
script = "a.sh"
log = "a.log"
[local_llm.model.second]
label = "Second"
script = "b.sh"
log = "b.log"
[target.pve]
name = "hypervisor"
kind = "host"
addresses = ["192.0.2.240"]
ssh_user = "root"
fallback.kind = "proxmox-snapshot"
`);
process.env.STEWARD_CONFIG_DIR = dir;
const { configErrors } = await import('../lib/config.js');
ok(!configErrors.length, 'the test configuration is valid', JSON.stringify(configErrors));

// ---------- sign-in and users ----------
const { db, setting, setSetting } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const users = await import('../lib/users.js');
const { makeHash } = await import('../lib/pwhash.js');
const { routes: userRoutes } = await import('../lib/users-routes.js');
const { default: Fastify } = await import('fastify');
const app = Fastify();
auth.routes(app); userRoutes(app);
await app.ready();
const post = (url, payload, headers = {}) => app.inject({ method: 'POST', url, payload, headers, remoteAddress: '127.0.0.1' });
users.add(db, 'tester', await makeHash('right-password-123'), 'user');
const { id } = db.prepare("SELECT id FROM users WHERE name = 'tester'").get();
users.openEnroll(setting, setSetting, id, 5);
let r = await post('/api/login', { user: 'tester', password: 'right-password-123' });
const half = db.prepare('SELECT expires - created AS ms, mfa FROM sessions WHERE user = ?').get(id);
ok(r.statusCode === 200 && half.mfa === 0 && Math.abs(half.ms - 3 * 60_000) < 5000, 'the passkey step takes 3 minutes', JSON.stringify(half));
ok(/Max-Age=604800\b/.test(String(r.headers['set-cookie'])), 'the cookie lives as long as the longest session', String(r.headers['set-cookie']).replace(/=[^;]*;/, '=…;'));
const admin = makeUser(db, 'boss', 'admin');
db.prepare('UPDATE sessions SET created = ? WHERE user = ?').run(Date.now() - 7 * DAY + 60_000, admin.id);
const list = () => app.inject({ method: 'GET', url: '/api/users', headers: { cookie: admin.cookie }, remoteAddress: '127.0.0.1' });
r = await list();
ok(r.statusCode === 200 && r.json().passwordMin === 14, 'just inside 7 days the session holds, and the page learns the password length', `${r.statusCode}`);
r = await post('/api/users', { name: 'short', password: 'x'.repeat(13), role: 'user' }, { cookie: admin.cookie });
ok(r.statusCode === 400 && r.json().error === 'The password needs at least 14 characters.', 'a password of 13 characters is refused', r.body);
ok((await post('/api/users', { name: 'long', password: 'x'.repeat(14), role: 'user' }, { cookie: admin.cookie })).statusCode === 200, 'one of 14 is accepted');
db.prepare('UPDATE sessions SET created = ? WHERE user = ?').run(Date.now() - 7 * DAY - 60_000, admin.id);
ok((await list()).statusCode === 401, 'past 7 days the session is over');
const answers = [];
for (let i = 0; i < 4; i++) answers.push((await post('/api/login', { user: 'tester', password: 'wrong' })).json().error);
ok(!/Too many/.test(answers[2]) && answers[3] === 'Too many failed attempts. Try again in 60 minutes.', 'after 3 wrong passwords the address waits 60 minutes', answers.join(' | '));
ok((await post('/api/login', { user: 'tester', password: 'right-password-123' })).statusCode === 429, 'also with the right password');

// ---------- kept copies ----------
const { pruneCopies } = await import('../lib/migrations.js');
const copies = path.join(tmp, 'copies');
fs.mkdirSync(copies);
const age = (file, days) => { fs.writeFileSync(file, 'x'); const s = (Date.now() - days * DAY) / 1000; fs.utimesSync(file, s, s); return file; };
age(path.join(copies, 'steward.db.before-1'), 2); age(path.join(copies, 'steward.db.before-2'), 1);
ok(pruneCopies(copies).join() === 'steward.db.before-1', 'one copy of the database stays');
age(path.join(copies, 'steward.db.before-2'), 6);
ok(pruneCopies(copies).join() === 'steward.db.before-2', 'and not longer than 5 days');
const snapshots = await import('../lib/claude-json-snapshot.js');
const store = path.join(tmp, 'claude-json'), source = path.join(tmp, 'source.json');
for (let i = 0; i < 9; i++) {
  fs.writeFileSync(source, JSON.stringify({ projects: { n: i } }));
  snapshots.snapshot({ src: source, dir: store, now: Date.UTC(2026, 0, 1) + (i < 3 ? i * DAY : 12 * DAY + i * 60_000) });
}
ok(snapshots.list(store).length === 4, 'of ~/.claude.json the 4 newest copies stay, older than 6 days none', snapshots.list(store).map((x) => x.name).join());
const { listVersions, readVersioned, writeVersioned } = await import('../lib/versioned-file.js');
const root = path.join(tmp, 'versioned'), file = path.join(root, 'a.md'), backupDir = path.join(tmp, 'versions');
fs.mkdirSync(root);
for (let i = 0; i < 9; i++) {
  writeVersioned(file, `text ${i}`, { root, expected: readVersioned(file, root).version, backupDir });
  await new Promise((go) => setTimeout(go, 3)); // the name of a version is its time in ms
}
ok(listVersions(file, { root, backupDir }).length === 5, '5 old versions of an edited file stay', String(listVersions(file, { root, backupDir }).length));
const checkpoints = await import('../lib/checkpoints.js');
const point = db.prepare('INSERT INTO ckpt_files (conversation, turn, time, machine, path, hash) VALUES (?, 1, ?, ?, ?, ?)');
for (const [chat, days] of [['new', 9], ['old', 11]]) {
  db.prepare("INSERT INTO conversations (id, title, created, updated) VALUES (?, 't', 1, 1)").run(chat);
  db.prepare('INSERT INTO ckpt_blobs (hash, content) VALUES (?, ?)').run(chat, 'content');
  point.run(chat, Date.now() - Number(days) * DAY, 'local', '/tmp/x', chat);
}
checkpoints.gc();
ok(checkpoints.blob('new') === 'content' && checkpoints.blob('old') === null, 'file contents for putting back go after 10 days');

// ---------- fallbacks, status, notifications ----------
const fallback = await import('../lib/fallback.js');
const dry = await fallback.make({ share: [{ kind: 'guest', machine: 'hypervisor', id: 100 }] }, { dry: true, changeLog: null });
ok(/ sh -s 100 steward-[\w-]+ 5 70 </.test(dry.share[0].command), 'the snapshot script gets both limits', dry.share[0].command);
const script = fallback.filesScript('/var/backups/x', '/var/backups/x/y.tar', ['/etc/x']);
ok(script.includes(`-le ${300 * 1024} ]`) && script.includes('-mtime +12 '), 'the archive script has the size and the period');
age(path.join(tmp, 'pfsense-config-20260101-100000-before-steward.xml'), 13);
age(path.join(tmp, 'pfsense-config-20260102-100000-before-steward.xml'), 11);
ok(fallback.dropOldConfigs(tmp) === 1, 'a firewall copy goes after 12 days');
const { certificateCheck } = await import('../lib/status.js');
for (const [days, want] of /** @type {[number, string][]} */ ([[30, 'ok'], [15, 'warn'], [2, 'error']])) {
  spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', '/CN=t', '-days', String(days), '-keyout', path.join(certs, 'privkey.pem'), '-out', path.join(certs, 'fullchain.pem')], { stdio: 'ignore' });
  const c = await certificateCheck();
  ok(c.state === want, `a certificate with ${days} days left: ${want}`, `${c.state} ${JSON.stringify(c.w ?? {})}`);
}
const { checkClaudeConfig } = await import('../lib/claude-config-check.js');
const cleanup = (days) => checkClaudeConfig(JSON.stringify({ cleanupPeriodDays: days }), 'settings').map((f) => f.message).join();
ok(!cleanup(60) && /before 60 days \(advice: 400\)/.test(cleanup(59)), 'transcripts: warning below 60 days, advice 400', cleanup(59));
const { verdict } = await import('../lib/backup-verdict.js');
db.prepare('DELETE FROM backups').run();
db.prepare("INSERT INTO backups (name, created, size, sha256, sent) VALUES ('a', ?, 1, 'x', NULL), ('b', ?, 1, 'x', NULL)").run(Date.now() - 10 * DAY, Date.now());
ok(verdict(db).state === 'ok', 'an archive of 10 days old may still wait');
db.prepare("UPDATE backups SET created = ? WHERE name = 'a'").run(Date.now() - 19 * DAY);
ok(verdict(db).state === 'warn' && verdict(db).w.d === 1, 'one day before the 20 days are over: warning', JSON.stringify(verdict(db)));
const presence = await import('../lib/push-presence.js');
presence.setPresent('page', { visible: true, idleMs: 0, conversation: 'c1' });
let sent = 0;
ok(presence.hold(() => { sent++; }, { conversation: 'c1' }) === 'sent' && sent === 1, 'hold_seconds = 0: sent at once, also while somebody looks');
const { subscribe } = await import('../lib/notifications.js');
const accepts = (host) => { try { subscribe({ endpoint: `https://${host}/x`, keys: { p256dh: 'a', auth: 'b' } }, 'test'); return true; } catch { return false; } };
ok(accepts('push.example.com') && accepts('fcm.googleapis.com') && !accepts('sub.push.example.com') && !accepts('push.example.com:8443') && !accepts('example.com'), 'an extra push service: that host only, next to the built-in ones');

// ---------- the model choice ----------
const auto = await import('../lib/auto.js');
const { currentOf } = await import('../lib/model-catalog.js');
const is = (k, family, effort) => k.model === currentOf(family) && k.effort === effort;
const chat = { id: 'x', auto_model: null, auto_effort: null, auto_candidate: null, effort: '' };
const light = await auto.choose(chat, 'status'), medium = await auto.choose(chat, 'waarom is dat zo?'), heavy = await auto.choose(chat, 'installeer nginx');
ok(is(light, 'haiku', 'low') && is(medium, 'sonnet', 'high') && is(heavy, 'fable', 'high'), 'a message gets the configured model', [light, medium, heavy].map((k) => `${k.model}/${k.effort}`).join());
const free = await auto.choose({ ...chat, level: 'all' }, 'status');
ok(is(free, 'sonnet', 'high') && free.reason.endsWith('at least Sonnet high (everything free)'), 'the floor of Everything free names the configured model', free.reason);
ok(auto.estimatorPrompt('x', '').includes('an AI assistant that looks after a web shop? Answer') && auto.ESTIMATOR_NAME === 'Haiku', 'the estimator is asked about the configured assistant');
const item = (kind) => auto.pointChoice({ text: 'x', kind });
ok(is(item('small'), 'haiku', 'medium') && is(item('medium'), 'fable', 'medium') && is(item('large'), 'opus', 'max'), 'a work plan item gets the model of its size', ['small', 'medium', 'large'].map((k) => item(k).model).join());
ok(is(auto.withoutOpus(item('medium')), 'sonnet', 'medium') && auto.withoutOpus({ ...item('medium'), forced: true }).model === currentOf('fable'), 'ahead of the week: a configured Fable becomes Sonnet too, a forced one stays');

// ---------- attachments and the browser ----------
const { BODY_LIMIT, keepAttachments } = await import('../lib/attachments.js');
const attach = (count, bytes) => { try { return keepAttachments('00000000-0000-0000-0000-000000000001', Array.from({ length: count }, () => ({ name: 'a.bin', data: Buffer.alloc(bytes).toString('base64') }))).length; } catch (e) { return e.message; } };
ok(attach(4, 10) === 4 && attach(5, 10) === 'At most 4 attachments per message.' && /larger than 2 MB/.test(String(attach(1, 2 * MB + 1))) && /together are larger than 3 MB/.test(String(attach(2, 1.6 * MB))), 'the three limits of a message');
ok(BODY_LIMIT < 6 * MB, 'the request limit follows', String(BODY_LIMIT));
const { publicSettings } = await import('../lib/settings.js');
const { site, local_model: local } = publicSettings();
ok(JSON.stringify(site.limits) === '{"attachments":4,"attachmentMb":2,"messageMb":3,"checkpointDays":10}', 'the browser gets them', JSON.stringify(site.limits));
ok(local === 'first-model' && site.localModels['first-model'] === 'First' && site.localModels.second === 'Second', 'the first configured local model is the default, the names go to the browser', local);
ok(site.autoTiers.length === 3 && site.autoTiers[2].model === currentOf('fable'), 'so do the models of auto');
const { localOptions } = await import('../lib/agent/local.js');
ok(localOptions({}).env.CLAUDE_CODE_AUTO_COMPACT_WINDOW === '20000', 'the compact window of the local model');
const { routes: voiceRoutes } = await import('../lib/voice.js');
const voice = Fastify();
voiceRoutes(voice, () => true);
ok((await voice.inject({ method: 'GET', url: '/api/voice/status' })).json().maxSeconds === 90, 'the longest recording goes to the browser');
const { MAX_WAIT_MS } = await import('../lib/restart.js'), { RESTART_WAIT_MS } = await import('../lib/workplan/verdict.js');
ok(MAX_WAIT_MS === 45 * 60_000 && RESTART_WAIT_MS > MAX_WAIT_MS, 'a calm restart waits 45 minutes, a work plan item a little longer');

// The browser side: names and limits as the page uses them, and an error with a number in it in Dutch.
Object.assign(globalThis, { localStorage: { getItem: () => 'nl', setItem() {} } });
const { localName, setSite } = await import('../public/js/site.js');
setSite(site);
ok(localName('second') === 'Second' && localName('constructor') === undefined && localName('lokaal-qwen4') === 'Local model (test)', 'the page knows the configured local models');
const { tNumber } = await import('../public/js/language.js');
ok(tNumber('Too many failed attempts. Try again in 60 minutes.') === 'Te veel mislukte pogingen. Probeer het over 60 minuten opnieuw.' && tNumber('Unknown chat.') === 'Onbekend gesprek.' && tNumber('No 5 such text') === 'No 5 such text',
  'a server text with a number is translated');
// The fixed choices in the pages are those of the shared list.
const { EFFORTS, LOCAL } = await import('../public/js/shared-values.js');
const page = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
ok(['app.html', 'settings.html'].every((f) => EFFORTS.every((e) => page(f).includes(`<option value="${e}"`))) && page('app.html').includes(`<option value="${LOCAL}"`), 'the pages offer the shared effort levels and the local model');
fs.rmSync(tmp, { recursive: true, force: true });
done();
