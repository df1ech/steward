// Migration copy: VACUUM INTO <target>.tmp-<pid> in the same directory, then rename; start removes only <target>.tmp-*.
// Usage: node bin/test-migration-copy.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
const { migrateNames } = await import('../lib/migrations.js');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migcopy-'));
const target = path.join(dir, 'steward.db.before-english-names');
const db = new Database(path.join(dir, 'steward.db'));
db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO settings VALUES ('default_level', '"lezen"'), ('language', '"nl"')`);
fs.writeFileSync(`${target}.tmp-99999`, 'half'); fs.writeFileSync(path.join(dir, 'other.tmp-1'), 'keep'); fs.writeFileSync(path.join(dir, 'steward.db.before-english-names-x.tmp-1'), 'keep');
const done = migrateNames(db, ['settings'], { backupTo: target });
ok(fs.existsSync(target) && (fs.statSync(target).mode & 0o777) === 0o600, 'copy exists with mode 600');
ok(fs.readdirSync(dir).filter((f) => f.startsWith(`${path.basename(target)}.tmp-`)).length === 0, 'no .tmp- file of the target left (also the old leftover)');
ok(fs.existsSync(path.join(dir, 'other.tmp-1')) && fs.existsSync(path.join(dir, 'steward.db.before-english-names-x.tmp-1')), 'other files stay', JSON.stringify(done));
const c = new Database(target, { readonly: true });
ok(c.prepare("SELECT value FROM settings WHERE key = 'default_level'").get().value === '"lezen"', 'copy holds the data from before the conversion');
c.close();
// existing target is never overwritten
fs.writeFileSync(target, 'precious');
migrateNames(db, ['settings'], { backupTo: target });
ok(fs.readFileSync(target, 'utf8') === 'precious', 'existing copy untouched');
// a failing copy leaves no tmp file and rethrows
const bad2 = path.join(dir, 'nodir', 'x');
db.prepare("UPDATE settings SET value = '\"lezen\"' WHERE key = 'default_level'").run(); // something to convert again
let threw = false; try { migrateNames(db, ['settings'], { backupTo: bad2 }); } catch { threw = true; }
ok(!fs.existsSync(path.join(dir, 'nodir')) && threw, 'missing directory: nothing created and the failure is rethrown');
// pruneCopies: the newest two, at most 30 days old; cut-off copies of dead processes; nothing else
{
  const { pruneCopies } = await import('../lib/migrations.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'migprune-')), now = Date.now(), day = 86_400_000;
  const put = (name, age) => { fs.writeFileSync(path.join(d, name), 'x'); fs.utimesSync(path.join(d, name), new Date(now - age * day), new Date(now - age * day)); };
  put('steward.db', 90); put('steward.db.voor-1.23', 90); put('steward.db.before-english-names', 20); put('steward.db.before-1.92-a', 10); put('steward.db.before-1.93-b', 1);
  put('steward.db.before-1.93-c.tmp-999999999', 0); put(`steward.db.before-1.93-d.tmp-${process.ppid}`, 0);
  pruneCopies(d, { now });
  ok(fs.readdirSync(d).sort().join() === ['steward.db', 'steward.db.before-1.92-a', 'steward.db.before-1.93-b', `steward.db.before-1.93-d.tmp-${process.ppid}`, 'steward.db.voor-1.23'].sort().join(), 'the newest two copies stay, other files are left alone', fs.readdirSync(d).join());
  pruneCopies(d, { now: now + 25 * day });
  ok(!fs.existsSync(path.join(d, 'steward.db.before-1.92-a')) && fs.existsSync(path.join(d, 'steward.db.before-1.93-b')), 'a copy goes after 30 days');
}
// lib/db.js: every start that converts something makes its own copy, one per process
{
  const live = await import('../lib/db.js');
  const copies = () => fs.readdirSync(live.DATA).filter((f) => f.startsWith('steward.db.before-'));
  fs.writeFileSync(path.join(live.DATA, 'steward.db.before-english-names'), 'old copy');
  live.db.prepare("INSERT OR REPLACE INTO settings VALUES ('default_level', '\"lezen\"')").run();
  live.migrateStoredNames(['settings']);
  ok(copies().length === 2, 'a later conversion makes a new copy, also when an older one exists', copies().join());
  live.db.prepare("INSERT OR REPLACE INTO settings VALUES ('default_level', '\"alles\"')").run();
  live.migrateStoredNames(['settings']);
  const own = copies().find((f) => f !== 'steward.db.before-english-names');
  const first = new Database(path.join(live.DATA, own), { readonly: true });
  ok(copies().length === 2 && first.prepare("SELECT value FROM settings WHERE key = 'default_level'").get().value === '"lezen"', 'one copy per process: the state before the first conversion');
  first.close();
}
console.log(`\n${good} OK, ${bad} FAIL`); process.exit(bad ? 1 : 0);
