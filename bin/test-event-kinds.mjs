// Event kinds: every event('…') call in bin/ and lib/ uses a kind from lib/event-kinds.js, the conversion of the old
// Dutch kinds lands on kinds from that list, and rows an older CLI writes after the first conversion are converted too.
// Usage: node bin/test-event-kinds.mjs   (reads the source tree, writes only a temp database)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { EVENT_KINDS } from '../lib/event-kinds.js';
import { migrateNames, EVENT_KIND } from '../lib/migrations.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let failed = 0, good = 0;
const ok = (c, name, extra = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${c ? '' : ` — ${extra}`}`); if (c) good++; else failed++; };

function sources(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'fixtures' && e.name !== 'node_modules') out.push(...sources(rel)); }
    else if (/\.(m?js)$/.test(e.name) && !/^test-/.test(e.name)) out.push(rel);
  }
  return out;
}
// The first argument of every event( call: all quoted kinds in it (a ternary has two).
const calls = [];
for (const f of [...sources('bin'), ...sources('lib'), 'server.js']) {
  const code = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  for (const m of code.matchAll(/(?<![.\w])event\(\s*([^,]+),/g)) {
    const kinds = [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
    if (kinds.length) calls.push(...kinds.map((k) => [f, k]));
  }
}
ok(calls.length > 50, 'found the event() calls', String(calls.length));
const unknown = calls.filter(([, k]) => !EVENT_KINDS.includes(k));
ok(unknown.length === 0, 'every event() kind is in EVENT_KINDS', unknown.map(([f, k]) => `${f}: ${k}`).join('; '));
ok(calls.some(([f, k]) => f === 'bin/steward.js' && k === 'users') && calls.some(([f, k]) => f === 'bin/steward.js' && k === 'recover'),
  'the CLI logs user management as users and recovery as recover');
const notConverted = Object.values(EVENT_KIND).filter((k) => !EVENT_KINDS.includes(k));
ok(notConverted.length === 0, 'the conversion of old kinds lands on known kinds', notConverted.join(' '));
ok(EVENT_KIND.herstel === 'recover' && EVENT_KIND.gebruikers === 'users', 'old CLI kinds convert to the kinds the CLI writes now');

// Rows an older CLI writes after the conversion already ran are converted by the next run (every start runs it).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-kinds-'));
const db = new Database(path.join(dir, 'k.db'));
db.exec('CREATE TABLE events (id INTEGER PRIMARY KEY, time INTEGER, kind TEXT NOT NULL, text TEXT, details TEXT)');
const put = (k) => db.prepare('INSERT INTO events (kind) VALUES (?)').run(k);
put('herstel'); put('users');
migrateNames(db, ['events']);
put('gebruikers'); put('herstel');
migrateNames(db, ['events']);
const kinds = db.prepare('SELECT kind FROM events ORDER BY id').all().map((r) => r.kind).join(' ');
ok(kinds === 'recover users users recover', 'late old-CLI rows are converted on the next run', kinds);
db.close();
fs.rmSync(dir, { recursive: true, force: true });

console.log(`\n${good} OK, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
