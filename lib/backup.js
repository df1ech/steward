// Daily backup of the chats and settings to the backup target (config [backup]), with a queue.
// If sending fails (target off), the archive stays local in the queue and the app tries again every 15 minutes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { NO_PIPES, output as run, withoutPipes } from './exec.js';
import Database from 'better-sqlite3';
import { db, DATA, event, setting, setSetting } from './db.js';
import { QUEUE_DAYS } from './backup-verdict.js';
import { OLD_DB_COPY, OS_USER } from './paths.js';
import { ownSshArgs } from './ssh-identity.js';
import { config, configSources } from './config.js';
import { selfPlace } from './target/machines.js';
import { lastDue } from './time.js';
import { hasTable, parseOr, pidAlive } from './util.js';
import { pruneCopies } from './migrations.js';
export { lastDue };

export const MAP = `${DATA}/back-ups`;
export const TARGET = { host: config.backup.host, map: config.backup.path, name: config.backup.target_name, active: config.backup.active };
const DAY = 24 * 3600 * 1000;
const AGAIN = 15 * 60 * 1000;
const MAKE_AGAIN = 60 * 60 * 1000; // after a failed make(): a full disk must not get a new attempt every 5 minutes
// Retention on the target is deploy/remote/steward-backup-root (BACKUP_KEEP there; `prune <n>` when backup.keep is set here).
// Unsent archives stay QUEUE_DAYS days in the queue; after that they are dropped, with a notification.

db.exec(`CREATE TABLE IF NOT EXISTS backups (
  name TEXT PRIMARY KEY, created INTEGER NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
  sent INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_attempt INTEGER, error TEXT)`);
fs.mkdirSync(MAP, { recursive: true, mode: 0o700 });

let busy = false;
let lastErrorReported = false;
let makeFailed = 0; // time of the last failed make(), or of an archive that turned out damaged
let plainPut = false; // the target's sudoers rule does not know `put <name> <sha256>` yet

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

// The time limit of work on a file grows with that file, so a growing database never runs into a fixed limit (#693):
// two minutes plus one second per MB, far slower than any disk or LAN that works.
const BASE_MS = 120_000, MS_PER_MB = 1000;
export const timeLimit = (bytes) => BASE_MS + Math.ceil(bytes / 1e6) * MS_PER_MB;

// One ssh command on the backup target; with `input` that file goes to stdin.
function ssh(assignment, input = null) {
  return new Promise((ok, notOk) => {
    const p = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=10', ...ownSshArgs(TARGET.host, 'backup'), TARGET.host, assignment],
      { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (withoutPipes(p)) { notOk(new Error(NO_PIPES)); return; }
    let stdout = '', error = '';
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { error += d; });
    const clock = setTimeout(() => p.kill('SIGKILL'), timeLimit(input ? fs.statSync(input).size : 0));
    p.on('error', (e) => { clearTimeout(clock); notOk(e); });
    p.on('close', (code) => {
      clearTimeout(clock);
      code === 0 ? ok(stdout) : notOk(new Error(error.trim().split('\n').pop() || `ssh stopped with code ${code}`));
    });
    if (input) {
      // ssh can be gone while the archive is still being written (disk full, connection lost): the EPIPE on stdin
      // must not take Steward down; 'close' reports why ssh stopped.
      p.stdin.on('error', () => {});
      const file = fs.createReadStream(input).on('error', (e) => { p.kill('SIGKILL'); notOk(e); });
      p.on('close', () => file.destroy()); // an upload that stops early leaves the archive unread, and open (#814)
      file.pipe(p.stdin);
    }
  });
}

// The text inside every archive: how to put the database back, with the configured data folder. The steps run as root
// (systemctl), so the owner is given explicitly; the -wal file can hold the newest rows, so it goes into the safety copy.
export function restoreInstructions(data = DATA, user = OS_USER) {
  return [
    `Restoring on ${selfPlace()}, as root:`,
    '  systemctl stop steward',
    `  for x in "" -wal -shm; do [ -e ${data}/steward.db$x ] && cp -p ${data}/steward.db$x ${OLD_DB_COPY}$x; done`,
    '  d=$(mktemp -d) && tar xzf <this archive> -C "$d" \\',
    `    && rm -f ${data}/steward.db-wal ${data}/steward.db-shm \\`,
    `    && install -o ${user} -g "$(id -gn ${user})" -m 600 "$d/steward.db" ${data}/steward.db`,
    '  systemctl start steward',
    'Sessions, passwords and push subscriptions are deliberately not included: after restoring set a password with',
    '  steward recover password <name>',
    'and turn notifications on again on each device. All API keys are revoked in this copy (a key revoked after the',
    'backup would work again otherwise): make new ones on the settings page.', ''].join('\n');
}

// Settings that are secrets: never in an archive (the VAPID private key signs push messages). A name that looks like
// a secret is dropped too, so a new secret setting is safe before anyone adds it here.
const SECRET_SETTINGS = new Set(['vapid']);
const SECRET_NAME = /secret|token|private|password|credential/i;
const isSecretSetting = (key) => SECRET_SETTINGS.has(key) || SECRET_NAME.test(key);

// Takes the secrets out of the archive copy: sessions and window keys, password hashes (log in again after a restore
// with `steward recover password`), push subscriptions (their keys belong to the VAPID key, which is dropped as well;
// devices subscribe again) and secret settings. API keys go along revoked. Passkeys stay: they hold only public keys.
function scrub(copy) {
  copy.exec("DELETE FROM windows; DELETE FROM sessions; DELETE FROM push_subscriptions; UPDATE users SET password = '';");
  const del = copy.prepare('DELETE FROM settings WHERE key = ?');
  for (const { key } of copy.prepare('SELECT key FROM settings').all()) if (isSecretSetting(key)) del.run(key);
  // A key revoked after this backup would be valid again after a restore; the table exists once API keys were loaded.
  if (hasTable(copy, 'api_keys')) copy.prepare('UPDATE api_keys SET revoked = ? WHERE revoked IS NULL').run(Date.now());
  copy.exec('VACUUM;');
}

// Making an archive: copy of the database without secrets (scrub()), plus the settings as readable JSON.
// Streams the file through the hash, so a large archive never sits in memory.
export async function sha256File(file) {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

// Work folders of a make() that was cut off (process killed): they hold a database copy, possibly not scrubbed yet. The
// name carries the pid; a folder of a living other process (steward back-up next to the service) stays, for a day at most.
export function cleanLeftovers() {
  for (const n of fs.readdirSync(MAP)) {
    const m = /^\.werk-(?:(\d+)-)?/.exec(n);
    if (!m) continue;
    const dir = path.join(MAP, n), pid = Number(m[1]);
    try {
      if (pid && pid !== process.pid && pidAlive(pid) && Date.now() - fs.statSync(dir).mtimeMs < DAY) continue;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) { event('error', `Leftover backup folder ${n} not removed: ${e.message}`); }
  }
}

export async function make(reason = 'daily') {
  const name = `steward-${stamp()}.tar.gz`;
  let work = null;
  try {
    work = fs.mkdtempSync(path.join(MAP, `.werk-${process.pid}-`));
    await db.backup(path.join(work, 'steward.db'));
    const copy = new Database(path.join(work, 'steward.db'));
    let cfg, content;
    try {
      scrub(copy);
      // A damaged value goes along as its text: the database copy holds the row anyway, and no backup at all is worse (#821).
      cfg = Object.fromEntries(copy.prepare('SELECT key, value FROM settings').all().filter((r) => !isSecretSetting(r.key)).map((r) => [r.key, parseOr(r.value, r.value)]));
      const count = (t) => copy.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
      content = { created: new Date().toISOString(), reason, conversations: count('conversations'), messages: count('messages'), events: count('events') };
    } finally { copy.close(); }
    fs.writeFileSync(path.join(work, 'settings.json'), JSON.stringify(cfg, null, 2));
    fs.writeFileSync(path.join(work, 'contents.json'), JSON.stringify(content, null, 2));
    fs.writeFileSync(path.join(work, 'RESTORE.txt'), restoreInstructions());
    // Built inside the work folder: only a finished archive gets its name in MAP, and a failure leaves nothing behind.
    const archive = path.join(work, name);
    const files = ['steward.db', 'settings.json', 'contents.json', 'RESTORE.txt'];
    const bytes = files.reduce((n, f) => n + fs.statSync(path.join(work, f)).size, 0);
    await run('tar', ['czf', archive, '-C', work, ...files], { timeoutMs: timeLimit(bytes) });
    fs.chmodSync(archive, 0o600);
    const sha256 = await sha256File(archive);
    const size = fs.statSync(archive).size;
    // The row first: a file without a row would never be cleaned up, a row without a file is dropped by send().
    db.prepare('INSERT INTO backups (name, created, size, sha256) VALUES (?, ?, ?, ?)').run(name, Date.now(), size, sha256);
    try { fs.renameSync(archive, path.join(MAP, name)); } catch (e) { db.prepare('DELETE FROM backups WHERE name = ?').run(name); throw e; }
    event('backup', `Backup made: ${name} (${Math.round(size / 1024)} kB, ${reason})`);
    makeFailed = 0;
  } catch (e) { makeFailed = Date.now(); throw e; } finally {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  }
  if (!TARGET.active) pruneLocalBackups(); // with a target, send() prunes after it tried to send
  return name;
}

// Is the local archive still what was made? false = gone or damaged: taken out of the queue, with a notification.
async function stillGood(b) {
  const file = path.join(MAP, b.name);
  let why;
  try {
    if (await sha256File(file) === b.sha256) return true;
    why = 'is damaged (its checksum changed on this machine)';
  } catch (e) { if (e.code !== 'ENOENT') throw e; why = 'is gone from this machine'; }
  event('error', `Backup ${b.name} ${why}; it cannot be sent and is out of the queue`);
  fs.rmSync(file, { force: true });
  db.prepare('DELETE FROM backups WHERE name = ?').run(b.name);
  makeFailed = Date.now(); // the replacement waits an hour: a bad disk must not get a new archive every 5 minutes
  return false;
}

// Uploads one archive. withSum: the target checks the sha256 before the file gets its final name.
async function upload(b, withSum) {
  const file = path.join(MAP, b.name);
  let answer;
  try { answer = await ssh(withSum && !plainPut ? `put ${b.name} ${b.sha256}` : `put ${b.name}`, file); } catch (e) {
    if (!withSum || plainPut || !/^sudo: /.test(e.message)) throw e;
    plainPut = true;
    event('error', `${TARGET.name} refuses "put <name> <sha256>" (${e.message}); install the current deploy/remote/sudoers.steward-target there. Sending without it.`);
    answer = await ssh(`put ${b.name}`, file);
  }
  if (answer.split(' ')[0] !== b.sha256) throw new Error(`checksum of ${b.name} differs on ${TARGET.name}`);
}

// Sends the queue, oldest first. One archive that fails does not hold up the others; when the target itself is gone
// (init fails) the round stops. → { n, error } with the first error.
async function sendQueue(queue) {
  // sdb1 is in fstab with nofail: not mounted = do not send, the archive then stays in the queue.
  const init = async () => (await ssh('init')).split(/\s+/).includes('put-sha256');
  let withSum = await init(), n = 0, error = null;
  for (const b of queue) {
    if (!/^steward-\d{8}-\d{6}\.tar\.gz$/.test(b.name)) continue;
    db.prepare('UPDATE backups SET attempts = attempts + 1, last_attempt = ? WHERE name = ?').run(Date.now(), b.name);
    try {
      if (!await stillGood(b)) continue;
      await upload(b, withSum);
      db.prepare('UPDATE backups SET sent = ?, error = NULL WHERE name = ?').run(Date.now(), b.name);
      n++;
    } catch (e) {
      db.prepare('UPDATE backups SET error = ? WHERE name = ?').run(e.message.slice(0, 300), b.name);
      error ??= e;
      try { withSum = await init(); } catch { break; } // the target is gone: the rest waits for the next round
    }
  }
  return { n, error };
}

// All unsent archives to the backup target, with checksum. Not configured = nothing is sent.
export async function send() {
  if (!TARGET.active) return { sent: 0, error: 'backup target not configured' };
  const queue = db.prepare('SELECT * FROM backups WHERE sent IS NULL ORDER BY created').all();
  if (!queue.length) return { sent: 0, error: null };
  let n = 0, noted = false; // noted: the error is on the row of the archive that failed
  try {
    const r = await sendQueue(queue);
    n = r.n; noted = Boolean(r.error);
    if (n) {
      event('backup', `${n} backup${n === 1 ? '' : 's'} sent to ${TARGET.name} (checksum correct)`);
      await tidyTarget();
    }
    if (r.error) throw r.error;
    if (lastErrorReported) event('backup', `${TARGET.name} reachable again: queue sent`);
    lastErrorReported = false;
    return { sent: n, error: null };
  } catch (e) {
    const old = db.prepare('SELECT name FROM backups WHERE sent IS NULL ORDER BY created LIMIT 1').get();
    if (old && !noted) db.prepare('UPDATE backups SET error = ? WHERE name = ?').run(e.message.slice(0, 300), old.name);
    db.prepare('UPDATE backups SET last_attempt = ? WHERE sent IS NULL').run(Date.now());
    // One notification per failure, not again every 15 minutes.
    // A test with an env override of the host is recognisable in the history, so that it does not pass for a real failure.
    const test = configSources['backup.host']?.startsWith('env ') ? `TEST with target ${TARGET.host}: ` : '';
    if (!lastErrorReported) event(test ? 'trial' : 'error', `${test}Backup to ${TARGET.name} failed, stays in the queue: ${e.message}`);
    lastErrorReported = true;
    return { sent: n, error: e.message };
  } finally {
    pruneLocalBackups();
  }
}

// What arrived has arrived: a failed clean-up is not a failed backup (#813).
async function tidyTarget() {
  try { await prune(); } catch (e) { event('error', `${TARGET.name}: old backups not removed (${e.message}); the new ones did arrive`); }
}

// Retention on the target. The count only goes along when backup.keep is set explicitly, because a target that was
// installed before `prune <n>` existed refuses the argument; then it prunes with its own BACKUP_KEEP as before.
async function prune() {
  if (!configSources['backup.keep']) { await ssh('prune'); return; }
  try { await ssh(`prune ${config.backup.keep}`); } catch (e) {
    await ssh('prune');
    event('error', `${TARGET.name} did not accept "prune ${config.backup.keep}" (${e.message}); it prunes with its own BACKUP_KEEP`);
  }
}

// The note about lapsed backups so far; a damaged one is counted anew.
function lapsedBefore() {
  try { return setting('backup_lapsed'); } catch { return null; }
}

// Local: keep the newest backup.keep archives from the table, sent or not; files that are not in the table stay. With a
// target, an unsent archive older than QUEUE_DAYS goes too; every archive that goes without having been sent is reported
// and noted for the status page. Without a target nothing is ever sent, so only the count decides.
export function pruneLocalBackups() {
  const away = db.prepare('SELECT name, sent FROM backups ORDER BY created DESC, name DESC LIMIT -1 OFFSET ?').all(Math.max(1, config.backup.keep));
  if (TARGET.active) {
    const old = db.prepare('SELECT name FROM backups WHERE sent IS NULL AND created < ? ORDER BY created').all(Date.now() - QUEUE_DAYS * DAY);
    const over = away.filter((a) => !a.sent && !old.some((o) => o.name === a.name)).reverse();
    if (old.length) event('error', `Backup expired after ${QUEUE_DAYS} days in the queue without reaching ${TARGET.name}: ${old.map((o) => o.name).join(', ')}`);
    if (over.length) event('error', `More than ${config.backup.keep} backups (backup.keep): removed without having reached ${TARGET.name}: ${over.map((o) => o.name).join(', ')}`);
    const lapsed = [...old, ...over];
    if (lapsed.length) {
      const prior = lapsedBefore();
      const lastOk = db.prepare('SELECT MAX(sent) t FROM backups').get().t || 0;
      setSetting('backup_lapsed', { time: Date.now(), count: (prior && prior.time > lastOk ? prior.count : 0) + lapsed.length, last: lapsed.at(-1).name });
    }
    away.push(...old);
  }
  for (const name of new Set(away.map((a) => a.name))) {
    try { fs.unlinkSync(path.join(MAP, name)); } catch (e) { if (e.code !== 'ENOENT') { event('error', `Local backup ${name} not removed: ${e.message}`); continue; } }
    db.prepare('DELETE FROM backups WHERE name = ?').run(name);
  }
}

// Maintenance that runs along with the daily backup.
// None of it may stop the backup that follows: each step fails on its own.
function maintenance() {
  const step = (what, run) => { try { return run(); } catch (e) { event('error', `Cleaning up ${what} failed: ${e.message}`); return 0; } };
  const s = step('sessions', () => db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now() - DAY).changes);
  const g = step('events', () => db.prepare('DELETE FROM events WHERE time < ?').run(Date.now() - 400 * DAY).changes);
  step('the database', () => db.pragma('optimize'));
  step('old database copies', () => pruneCopies(DATA));
  if (s || g) event('maintenance', `Cleaned up: ${s} expired sessions, ${g} events older than 400 days`);
}

export async function now(reason = 'manual') {
  if (busy) throw new Error('A backup is already running.');
  busy = true;
  try {
    const name = await make(reason);
    const r = TARGET.active ? await send() : { sent: 0, error: null }; // without a target it stays on this machine
    return { name, ...r };
  } finally { busy = false; }
}

export function state() {
  const last = db.prepare('SELECT * FROM backups ORDER BY created DESC LIMIT 1').get() || null;
  const lastOk = db.prepare('SELECT * FROM backups WHERE sent IS NOT NULL ORDER BY sent DESC LIMIT 1').get() || null;
  const queue = db.prepare('SELECT name, created, size, attempts, last_attempt, error FROM backups WHERE sent IS NULL ORDER BY created').all();
  return { last, lastOk, queue, busy, active: TARGET.active, time: config.backup.time, keep: config.backup.keep, queueDays: QUEUE_DAYS, target: TARGET.active ? `${TARGET.name}:${TARGET.map}` : null };
}

// One round: a new daily backup when it is due (first tick after backup.time, local time zone), else the queue again.
export async function tick(now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    const last = db.prepare('SELECT MAX(created) t FROM backups').get().t || 0;
    const due = last < lastDue(now, config.backup.time);
    if (due && now - makeFailed >= MAKE_AGAIN) {
      maintenance();
      await make('daily');
      await send();
    } else {
      const p = db.prepare('SELECT MIN(COALESCE(last_attempt, 0)) t, COUNT(*) n FROM backups WHERE sent IS NULL').get();
      if (p.n && now - p.t >= AGAIN) await send();
    }
  } catch (e) {
    event('error', `Backup failed: ${e.message}`);
  } finally { busy = false; }
}

// Check every 5 minutes.
export function start() {
  cleanLeftovers();
  setTimeout(() => tick(), 60000).unref();
  setInterval(() => tick(), 5 * 60000).unref();
}
