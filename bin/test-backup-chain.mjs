// The backup chain end to end with a stand-in for ssh that runs the real deploy/remote/steward-backup-root in a temporary
// folder: one bad archive does not hold up the rest, a cut-off upload never gets the final name, a failed or interrupted
// make() leaves nothing behind, local cleaning without a target, revoked API keys in the copy, and the restore steps.
// Usage: node bin/test-backup-chain.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('backup-chain');
const { ok, done } = counter();
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
process.env.STEWARD_HOME = home;
const APP = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const bin = path.join(tmp, 'bin'), dest = path.join(tmp, 'dest');
fs.mkdirSync(bin);
const me = os.userInfo().username;
fs.writeFileSync(`${tmp}/conf`, `BACKUP_DIR=${dest}\nBACKUP_OWNER=${me}\nBACKUP_KEEP=50\n`);
fs.writeFileSync(`${tmp}/helper`, fs.readFileSync(path.join(APP, 'deploy/remote/steward-backup-root'), 'utf8').replace('CONF=/etc/default/steward-target', `CONF=${tmp}/conf`)
  .replaceAll('-g "$OWNER"', ''), { mode: 0o755 });
// FAKE: ok | down (init fails) | cut (the stream stops halfway) | old (helper from before put-sha256) | sudo (old sudoers rule) |
// the name of an archive that always fails.
const mode = (m) => fs.writeFileSync(`${tmp}/mode`, m);
fs.writeFileSync(`${bin}/ssh`, `#!/bin/bash
for a in "$@"; do last="$a"; done
mode=$(cat ${tmp}/mode); echo "$last" >> ${tmp}/calls
set -- $last
case "$mode" in
  down) echo "No route to host" >&2; exit 255;;
  noprune) [ "$1" = prune ] && { echo "rm: cannot remove: Permission denied" >&2; exit 1; };;
  full) [ "$1" = put ] && { echo "No space left on device" >&2; exit 1; };;
  half) [ "$1" = put ] && { head -c 1000 >/dev/null; echo "Connection reset" >&2; exit 255; };;
  refused) [ "$1" = put ] && { cat >/dev/null; echo "exists already" >&2; exit 5; };;
  cut) [ "$1" = put ] && { head -c 100 | ${tmp}/helper "$@"; exit $?; };;
  old) [ "$1" = init ] && { ${tmp}/helper init >/dev/null; exit; }; [ $# -eq 3 ] && { echo "bad name" >&2; exit 2; };;
  sudo) [ $# -eq 3 ] && { cat >/dev/null; echo "sudo: a password is required" >&2; exit 1; };;
  steward-*) [ "$2" = "$mode" ] && { cat >/dev/null; echo "No space left on device" >&2; exit 1; };;
esac
exec ${tmp}/helper "$@"
`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;

const { config } = await import('../lib/config.js');
Object.assign(config.backup, { active: true, host: 'backup.invalid', path: dest, target_name: 'test target', keep: 14 });
const { db } = await import('../lib/db.js');
for (const m of ['agent.js', 'notifications.js', 'api-keys-store.js']) await import(`../lib/${m}`); // their tables: a real copy has them all
const backup = await import('../lib/backup.js');
const { MAP, TARGET, make, send, tick } = backup;
const crypto = await import('node:crypto');

const rows = () => db.prepare('SELECT name, sent, error FROM backups ORDER BY created').all();
const local = () => fs.readdirSync(MAP).sort();
const remote = () => (fs.existsSync(dest) ? fs.readdirSync(dest).sort() : []);
const events = (like) => db.prepare('SELECT COUNT(*) n FROM events WHERE text LIKE ?').get(like).n;
const reset = () => { db.prepare('DELETE FROM backups').run(); db.prepare('DELETE FROM events').run(); db.prepare("DELETE FROM settings WHERE key = 'backup_lapsed'").run(); fs.rmSync(MAP, { recursive: true }); fs.mkdirSync(MAP); fs.rmSync(dest, { recursive: true, force: true }); fs.rmSync(`${tmp}/calls`, { force: true }); mode('ok'); };
let serial = 0;
function archive(ageH, { file = true, sum = null } = {}) {
  const name = `steward-20260101-${String(++serial).padStart(6, '0')}.tar.gz`;
  const data = crypto.randomBytes(5000);
  if (file) fs.writeFileSync(path.join(MAP, name), data);
  db.prepare('INSERT INTO backups (name, created, size, sha256) VALUES (?, ?, ?, ?)').run(name, Date.now() - ageH * 3600e3, data.length, sum ?? crypto.createHash('sha256').update(data).digest('hex'));
  return name;
}

// --- one bad archive does not block the newer ones ---
{
  reset();
  const gone = archive(5, { file: false }), damaged = archive(4, { sum: 'f'.repeat(64) }), good = archive(3);
  const r = await send();
  ok(r.sent === 1 && remote().join() === good, 'a missing and a damaged archive: the newer one still arrives', JSON.stringify([r, remote()]));
  ok(!rows().some((x) => [gone, damaged].includes(x.name)) && !local().includes(damaged), 'both bad ones are out of the queue');
  ok(events(`Backup ${gone} is gone%`) === 1 && events(`Backup ${damaged} is damaged%`) === 1, 'each with one notification');
  reset();
  const stuck = archive(5), next = archive(3);
  mode(stuck);
  const r2 = await send();
  ok(r2.sent === 1 && /No space/.test(r2.error) && remote().join() === next, 'an upload that fails does not hold up the next one', JSON.stringify(r2));
  ok(/No space/.test(rows().find((x) => x.name === stuck).error) && rows().find((x) => x.name === next).sent, 'the error is on the archive that failed');
  mode('ok');
  ok((await send()).sent === 1 && remote().length === 2 && events('%reachable again%') === 1, 'the next round sends it after all');
  reset();
  archive(5); archive(4); archive(3);
  mode('down');
  await send();
  ok(fs.readFileSync(`${tmp}/calls`, 'utf8') === 'init\n' && rows().every((x) => !x.sent) && rows().length === 3, 'target unreachable: one attempt, everything stays in the queue');
}

// --- a cut-off upload never gets the final name ---
{
  reset();
  const a = archive(2);
  mode('cut');
  const r = await send();
  ok(r.sent === 0 && /checksum differs/.test(r.error) && remote().length === 0, 'cut-off upload: nothing with the final name, no temporary file', JSON.stringify([r, remote()]));
  ok(rows()[0].name === a && !rows()[0].sent, 'the archive stays in the queue');
  mode('old');
  ok((await send()).sent === 1 && remote().join() === a, 'a target with the older helper gets `put <name>` as before');
  const helper = (args, input = 'x') => spawnSync(`${tmp}/helper`, args, { input }).status;
  ok(helper(['put', 'steward-20260101-000001.tar.gz', 'nothex']) === 2 && helper(['put', '../x', 'a'.repeat(64)]) === 2 && helper(['put', 'steward-20260101-000001.tar.gz', 'a'.repeat(64), 'y']) === 2, 'the helper refuses a bad checksum, a bad name and extra arguments');
  reset();
  archive(2); archive(1);
  mode('sudo');
  const s = await send();
  ok(s.sent === 2 && events('%refuses "put%') === 1, 'an old sudoers rule: sent without the checksum, one notification', JSON.stringify(s));
}

// --- make(): nothing left after a failure, waiting before the next attempt ---
reset();
fs.mkdirSync(path.join(MAP, '.werk-abcdef')); fs.writeFileSync(path.join(MAP, '.werk-abcdef', 'steward.db'), 'copy');
fs.mkdirSync(path.join(MAP, `.werk-${process.pid}-aaaaaa`));
fs.mkdirSync(path.join(MAP, `.werk-${process.ppid}-bbbbbb`));
backup.cleanLeftovers();
ok(local().join() === `.werk-${process.ppid}-bbbbbb`, 'leftover work folders are removed; one of a running process stays', local().join());
reset();
fs.writeFileSync(`${bin}/tar`, '#!/bin/sh\necho half > "$2"\necho "tar: No space left on device" >&2\nexit 2\n', { mode: 0o755 });
await tick(Date.now() + 2 * 3600e3); // later: the damaged archive above also made the next backup wait an hour
ok(local().length === 0 && rows().length === 0 && events('Backup failed:%') === 1, 'a failing tar leaves no archive, work folder or row', local().join());
await tick();
ok(events('Backup failed:%') === 1, 'the next tick does not try again at once');
await tick(Date.now() + 61 * 60000);
ok(events('Backup failed:%') === 2, 'after an hour it does');
fs.rmSync(`${bin}/tar`);

// --- without a target: local cleaning by count only ---
reset();
TARGET.active = false;
config.backup.keep = 3;
for (let i = 0; i < 5; i++) archive(24 * (20 - i));
await make('test');
ok(rows().length === 3 && local().length === 3, 'no target: make() keeps the newest backup.keep archives', local().join());
ok(events('%without%') === 0 && !db.prepare("SELECT 1 FROM settings WHERE key = 'backup_lapsed'").get(), 'also ones older than the queue period, without an alarm');
TARGET.active = true;
reset();
for (let i = 0; i < 5; i++) archive(5 - i);
mode('down');
await send();
ok(rows().length === 3 && events('%removed without having reached%') === 1, 'with a target: unsent archives beyond backup.keep are reported when they go');
ok(JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'backup_lapsed'").get().value).count === 2, 'and counted for the status page');
config.backup.keep = 14;

// --- the archive: API keys revoked; the steps of RESTORE.txt work, with the newest rows in the safety copy ---
{
  reset();
  db.prepare("INSERT INTO api_keys (id, name, hash, owner_user_id, created) VALUES ('k1', 'live', 'h', 1, 1)").run();
  db.prepare("INSERT INTO api_keys (id, name, hash, owner_user_id, created, revoked) VALUES ('k2', 'old', 'h', 1, 1, 42)").run();
  const name = await make('test');
  const x = path.join(tmp, 'x'); fs.mkdirSync(x);
  execFileSync('tar', ['xzf', path.join(MAP, name), '-C', x]);
  const copy = new Database(path.join(x, 'steward.db'), { readonly: true });
  const keys = copy.prepare('SELECT id, revoked FROM api_keys ORDER BY id').all();
  copy.close();
  ok(keys[0].revoked > 0 && keys[1].revoked === 42, 'API keys go along revoked', JSON.stringify(keys));
  ok(db.prepare("SELECT revoked FROM api_keys WHERE id = 'k1'").get().revoked === null, 'the live key keeps working');
  const live = path.join(tmp, 'restore-live'); fs.mkdirSync(live);
  // A database of a killed process: rows only in the -wal file.
  spawnSync(process.execPath, ['--input-type=module', '-e', `
    import Database from 'better-sqlite3';
    const d = new Database(${JSON.stringify(`${live}/steward.db`)}); d.pragma('journal_mode = WAL'); d.exec('CREATE TABLE t (n)'); d.pragma('wal_checkpoint(TRUNCATE)');
    for (let i = 0; i < 50; i++) d.prepare('INSERT INTO t VALUES (?)').run(i);
    process.kill(process.pid, 'SIGKILL');`], { cwd: APP, stdio: 'ignore' });
  ok(fs.statSync(`${live}/steward.db-wal`).size > 0, 'setup: a killed process leaves its rows in the -wal file');
  const steps = fs.readFileSync(path.join(x, 'RESTORE.txt'), 'utf8');
  ok(steps.includes(`install -o ${me} `) && !/LEESMIJ/.test(steps), 'RESTORE.txt gives the database to the service user and has no stale reference');
  const script = backup.restoreInstructions(live).split('\n').filter((l) => l.startsWith('  ') && !l.includes('recover password')).join('\n').replaceAll('systemctl', ':').replace('<this archive>', path.join(MAP, name));
  const run = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
  ok(run.status === 0 && !run.stderr, 'the steps of RESTORE.txt run without an error', run.stderr);
  const old = new Database(path.join(home, 'steward-oud.db'));
  ok(old.prepare('SELECT COUNT(*) n FROM t').get().n === 50, 'the safety copy holds the rows that were only in the -wal file');
  old.close();
  const back = new Database(`${live}/steward.db`);
  ok(back.prepare('SELECT COUNT(*) n FROM api_keys').get().n === 2 && (fs.statSync(`${live}/steward.db`).mode & 0o777) === 0o600, 'the restored database opens (0600)');
  back.close();
}

// --- the stop of the server closes the database, and the -wal file has a size limit ---
{
  ok(db.pragma('journal_size_limit', { simple: true }) === 16777216, 'the -wal file is cut back to 16 MB');
  db.exec('CREATE TABLE big (x)');
  db.transaction(() => { for (let i = 0; i < 30; i++) db.prepare('INSERT INTO big VALUES (randomblob(1000000))').run(); })();
  const wal = `${process.env.STEWARD_DATA}/steward.db-wal`;
  const before = fs.statSync(wal).size;
  db.pragma('wal_checkpoint(FULL)'); db.exec("INSERT INTO big VALUES ('x')");
  ok(before > 25e6 && fs.statSync(wal).size <= 16777216, 'a large write does not leave a large -wal file', `${before} → ${fs.statSync(wal).size}`);
  const src = fs.readFileSync(path.join(APP, 'server.js'), 'utf8');
  const stop = src.slice(src.indexOf('const stop = async'), src.indexOf("process.on('SIGTERM'"));
  ok(stop.indexOf('db.close()') > 0 && stop.indexOf('db.close()') < stop.lastIndexOf('process.exit(0)'), 'stop() closes the database before it exits');
}
// --- #813: a clean-up on the target that fails is no failed backup ---
{
  const { configSources } = await import('../lib/config.js');
  for (const keep of [undefined, 'test']) {
    reset();
    if (keep) configSources['backup.keep'] = keep; else delete configSources['backup.keep'];
    const a = archive(2), b = archive(1);
    mode('noprune');
    const r = await send();
    ok(r.sent === 2 && r.error === null && remote().join() === [a, b].join() && rows().every((x) => x.sent && !x.error), `failed prune${keep ? ' with backup.keep set' : ''}: both count as sent`, JSON.stringify(r));
    ok(events('%old backups not removed%Permission denied%') === 1 && events('%failed, stays in the queue%') === 0, 'one line about the clean-up, none about a queue');
  }
  delete configSources['backup.keep'];
}

// --- #814: an upload that fails leaves no open archive behind ---
{
  const open = () => fs.readdirSync('/proc/self/fd').filter((fd) => { try { return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(MAP); } catch { return false; } }).length;
  for (const m of ['full', 'half', 'refused', 'down-after-init']) {
    reset();
    const names = [archive(3), archive(2), archive(1)];
    for (const n of names) { const data = crypto.randomBytes(3e6); fs.writeFileSync(path.join(MAP, n), data); db.prepare('UPDATE backups SET size = ?, sha256 = ? WHERE name = ?').run(data.length, crypto.createHash('sha256').update(data).digest('hex'), n); }
    mode(m === 'down-after-init' ? names[0] : m);
    for (let i = 0; i < 3; i++) await send();
    await new Promise((r) => setTimeout(r, 200));
    ok(open() === 0, `uploads that fail (${m}): no archive stays open`, String(open()));
  }
}

// --- #821: a damaged setting does not stop the backup ---
for (const [what, key, value] of [['broken JSON', 'language', '{'], ['an empty value', 'language', ''], ['plain text', 'default_model', 'sonnet'], ['a broken note about lapsed backups', 'backup_lapsed', '{']]) {
  reset();
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  TARGET.active = false;
  let name = null, error = '';
  try { name = await make('test'); } catch (e) { error = e.message; }
  TARGET.active = true;
  const settings = name && JSON.parse(execFileSync('tar', ['xzOf', path.join(MAP, name), 'settings.json'], { encoding: 'utf8' }));
  ok(Boolean(name) && (key === 'backup_lapsed' || settings[key] === value), `${what} in the settings: the backup is made`, error || JSON.stringify(settings?.[key]));
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

done();
