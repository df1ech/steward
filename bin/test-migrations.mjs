// The conversion of stored Dutch values to English names: every old value, run twice, nothing else touched.
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { migrateNames, renameOldBody, LEVEL, RULE_VALUE, RULE_KIND } from '../lib/migrations.js';

let failed = 0;
const ok = (c, name, extra = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${c ? '' : ` — ${extra}`}`); if (!c) failed++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-mig-'));
const db = new Database(path.join(dir, 'm.db'));
db.exec(`
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, network TEXT);
CREATE TABLE events (id INTEGER PRIMARY KEY, time INTEGER, kind TEXT NOT NULL, text TEXT, details TEXT);
CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation TEXT, role TEXT NOT NULL, text TEXT NOT NULL);
CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id');
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
CREATE TABLE conversations (id TEXT PRIMARY KEY, level TEXT, turn TEXT, rules TEXT, switches TEXT);
CREATE TABLE plannings (id TEXT PRIMARY KEY, kind TEXT, level TEXT);
CREATE TABLE workplan_runs (parent TEXT PRIMARY KEY, status TEXT, open TEXT, results TEXT, extra TEXT);
`);
const put = (sql, ...a) => db.prepare(sql).run(...a);
for (const [t, n] of [['a', 'lokaal'], ['b', 'lan'], ['c', 'wg']]) db.prepare('INSERT INTO sessions VALUES (?, ?)').run(t, n);
for (const [k, v] of [['default_level', '"lezen"'], ['notifications', '"afwezig"'], ['passkey_per_window', '"overal"'], ['language', '"nl"']]) put('INSERT INTO settings VALUES (?, ?)', k, v);
for (const k of ['fout', 'toestemming', 'herstart', 'back-up', 'login-mislukt', 'rol-geweigerd', 'chat', 'login']) put('INSERT INTO events (kind) VALUES (?)', k);
for (const r of ['gebruiker', 'claude', 'systeem', 'actie', 'resultaat', 'fout', 'denken', 'subagent']) put('INSERT INTO messages (role, text) VALUES (?, ?)', r, `text of ${r}`);
put('INSERT INTO conversations VALUES (?, ?, ?, ?, ?)', 'a', 'streng', 'bezig', JSON.stringify({ 'lokaal (CT 116)': 'vrij', pve: 'lezen', x: 'vragen' }), JSON.stringify({ atFull: 'vraag', workplanLast: 'groot', fork: { status: 'klaar' } }));
put('INSERT INTO conversations VALUES (?, ?, ?, ?, ?)', 'b', 'alles', 'wacht', '["pve"]', '{}');
put('INSERT INTO conversations VALUES (?, ?, ?, ?, ?)', 'c', 'lezen', null, '[]', JSON.stringify({ atFull: 'niets' }));
put('INSERT INTO conversations VALUES (?, ?, ?, ?, ?)', 'd', 'plan', null, '{}', 'not json');
put('INSERT INTO plannings VALUES (?, ?, ?)', 'p', 'dagelijks', 'lezen');
put('INSERT INTO workplan_runs VALUES (?, ?, ?, ?, ?)', 'r', 'klaar',
  JSON.stringify([{ number: 2, last: { kind: 'klein', route: 'bundel' } }]), JSON.stringify([{ number: 1, outcome: 'mislukt', last: { kind: 'middel' } }, { number: 2, outcome: 'klaar' }]),
  JSON.stringify({ end: { how: 'gestopt' }, slots: [{ wait: 'vol' }, { wait: 'toestemming' }], total: 2 }));

const backup = path.join(dir, 'before.db');
const first = migrateNames(db, ['settings', 'sessions', 'events', 'messages', 'conversations', 'plannings', 'workplan_runs'], { backupTo: backup });
const val = (sql, ...a) => db.prepare(sql).get(...a);
const col = (sql) => db.prepare(sql).all().map((r) => Object.values(r)[0]).join(',');
ok(fs.existsSync(backup) && new Database(backup, { readonly: true }).prepare("SELECT level FROM conversations WHERE id = 'a'").get().level === 'streng', 'a copy with the old values is made first');
ok(val("SELECT value FROM settings WHERE key = 'default_level'").value === '"read"' && val("SELECT value FROM settings WHERE key = 'notifications'").value === '"absent"'
  && val("SELECT value FROM settings WHERE key = 'passkey_per_window'").value === '"everywhere"' && val("SELECT value FROM settings WHERE key = 'language'").value === '"nl"', 'setting values converted, others kept');
ok(col('SELECT network FROM sessions ORDER BY token_hash') === 'local,lan,wg', 'session network lokaal → local', col('SELECT network FROM sessions ORDER BY token_hash'));
ok(col('SELECT kind FROM events ORDER BY id') === 'error,permission,restart,backup,login-failed,role-denied,chat,login', 'event kinds', col('SELECT kind FROM events ORDER BY id'));
ok(col('SELECT role FROM messages ORDER BY id') === 'user,assistant,system,action,result,error,thinking,subagent', 'message roles', col('SELECT role FROM messages ORDER BY id'));
ok(col('SELECT level FROM conversations ORDER BY id') === 'ask,all,read,plan', 'levels', col('SELECT level FROM conversations ORDER BY id'));
ok(col('SELECT turn FROM conversations ORDER BY id') === 'busy,waiting,,', 'turn');
ok(val("SELECT rules FROM conversations WHERE id = 'a'").rules === '{"lokaal (CT 116)":"free","pve":"read","x":"ask"}', 'rule values converted, machine names kept');
ok(val("SELECT rules FROM conversations WHERE id = 'b'").rules === '["pve"]', 'an old list of machines is left alone');
ok(val("SELECT switches FROM conversations WHERE id = 'a'").switches === '{"atFull":"question","workplanLast":"large","fork":{"status":"done"}}', 'switches', val("SELECT switches FROM conversations WHERE id = 'a'").switches);
ok(val("SELECT switches FROM conversations WHERE id = 'c'").switches === '{"atFull":"nothing"}' && val("SELECT switches FROM conversations WHERE id = 'd'").switches === 'not json', 'switches nothing/unreadable');
ok(val('SELECT kind, level FROM plannings').kind === 'daily' && val('SELECT level FROM plannings').level === 'read', 'plannings');
const run = val('SELECT * FROM workplan_runs');
ok(run.status === 'done' && run.open === '[{"number":2,"last":{"kind":"small","route":"bundle"}}]'
  && run.results === '[{"number":1,"outcome":"failed","last":{"kind":"medium"}},{"number":2,"outcome":"done"}]'
  && run.extra === '{"end":{"how":"stopped"},"slots":[{"wait":"full"},{"wait":"permission"}],"total":2}', 'work plan run', JSON.stringify(run));
ok(Object.keys(first).length === 7, 'seven tables reported', JSON.stringify(first));
ok(db.prepare("SELECT count(*) n FROM messages_fts WHERE messages_fts MATCH 'text'").get().n > 0, 'the full-text index survives a role update (no re-index needed)');

const snapshot = JSON.stringify([db.prepare('SELECT * FROM conversations').all(), db.prepare('SELECT * FROM messages').all(), db.prepare('SELECT * FROM workplan_runs').all()]);
const second = migrateNames(db, ['settings', 'sessions', 'events', 'messages', 'conversations', 'plannings', 'workplan_runs'], { backupTo: backup });
ok(Object.keys(second).length === 0, 'second run converts nothing', JSON.stringify(second));
ok(snapshot === JSON.stringify([db.prepare('SELECT * FROM conversations').all(), db.prepare('SELECT * FROM messages').all(), db.prepare('SELECT * FROM workplan_runs').all()]), 'second run changes no row');
ok(migrateNames(db, ['nothing_here', 'conversations']) !== null, 'unknown and missing tables are skipped');
ok(LEVEL.streng === 'ask' && RULE_VALUE.vrij === 'free' && RULE_KIND['uitvoeren-alles'] === 'run-all', 'alias tables for names that still arrive from outside');
const stale = renameOldBody({ level: 'alles', rule: 'uitvoeren-alles', rules: { pve: 'vrij', nas: 'lezen', x: 'vragen' }, workplanAccess: 'afgestemd' });
ok(stale.level === 'all' && stale.rule === 'run-all' && stale.rules.pve === 'free' && stale.rules.nas === 'read' && stale.rules.x === 'ask' && stale.workplanAccess === 'tuned', 'a body from an old tab is translated');
ok(renameOldBody({ level: 'all', rules: { a: 'free' } }).rules.a === 'free' && renameOldBody(null) === null && renameOldBody([1]).length === 1, 'new names and odd bodies pass unchanged');
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} FAIL` : 'all OK');
process.exit(failed ? 1 : 0);
