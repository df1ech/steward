// Local backup pruning: the newest backup.keep rows stay (sent or not); older ones go with their row; ENOENT = row only; unknown files stay.
// Usage: node bin/test-backup-keep-local.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
const { db } = await import('../lib/db.js');
const { config } = await import('../lib/config.js');
const { pruneLocalBackups, MAP: dir } = await import('../lib/backup.js');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const now = Date.now();
config.backup.keep = 3;
for (let i = 0; i < 6; i++) { // i = 0 oldest; created within the last 6 hours (no queue expiry)
  const name = `b${i}.tar`;
  if (i !== 1) fs.writeFileSync(path.join(dir, name), 'x'); // b1: file already gone (ENOENT)
  db.prepare('INSERT INTO backups (name, created, size, sha256, sent) VALUES (?, ?, 1, ?, ?)').run(name, now - (6 - i) * 3600000, 'h', i === 5 ? null : now); // newest never sent
}
fs.writeFileSync(path.join(dir, 'stranger.txt'), 'y');
try { pruneLocalBackups(); } catch (e) { console.log("THROW", e.message); }
const rows = db.prepare('SELECT name FROM backups ORDER BY created').all().map((r) => r.name);
ok(rows.join() === 'b3.tar,b4.tar,b5.tar', 'newest 3 rows stay, including the unsent one', rows.join());
ok(['b3.tar', 'b4.tar', 'b5.tar'].every((n) => fs.existsSync(path.join(dir, n))), 'files of the kept rows stay');
ok(!fs.existsSync(path.join(dir, 'b0.tar')) && !fs.existsSync(path.join(dir, 'b2.tar')), 'older files removed');
ok(fs.existsSync(path.join(dir, 'stranger.txt')), 'file not in the table stays');
config.backup.keep = 1; pruneLocalBackups();
ok(db.prepare('SELECT COUNT(*) n FROM backups').get().n === 1 && fs.existsSync(path.join(dir, 'b5.tar')), 'keep=1 leaves only the newest');
console.log(`\n${good} OK, ${bad} FAIL`); process.exit(bad ? 1 : 0);
