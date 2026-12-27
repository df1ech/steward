// #693: packing and sending a backup get a time limit that grows with the size, so a growing database never runs into a
// fixed limit. The timers run 50 times faster here: the old fixed limits (60 s for tar, 120 s for ssh) would cut off the
// slow stand-ins below.
// Usage: node bin/test-backup-time-limit.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const fake = fs.mkdtempSync(path.join(process.env.STEWARD_DATA, 'fake-bin-'));
const script = (name, body) => fs.writeFileSync(path.join(fake, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
script('tar', 'sleep 1.6; exec /usr/bin/tar "$@"'); // 80 s at full speed
script('ssh', `for a; do last=$a; done
case "$last" in
  init) echo put-sha256 ;;
  put\\ *) cat >/dev/null; sleep 2.6; set -- $last; echo "$3 $2" ;;
esac`); // put: at least 130 s at full speed
process.env.PATH = `${fake}:${process.env.PATH}`;

const { db } = await import('../lib/db.js');
await import('../lib/agent/schema.js');
await import('../lib/notifications.js');
const backup = await import('../lib/backup.js');

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

for (const [mb, least] of [[0, 120], [245, 365], [1400, 1520], [20_000, 20_000]]) {
  const s = backup.timeLimit(mb * 1e6) / 1000;
  ok(s >= least, `limit for ${mb} MB`, `${s} s`);
}

const real = globalThis.setTimeout;
globalThis.setTimeout = /** @type {typeof setTimeout} */ (/** @type {unknown} */ ((fn, ms, ...a) => real(fn, ms >= 1000 ? ms / 50 : ms, ...a)));
let name = null;
try { name = await backup.make('test'); } catch (e) { console.log(e.message); }
ok(name && fs.existsSync(path.join(backup.MAP, name)), 'an archive is made although tar takes longer than 60 s');

// 100 MB to send: the limit is 220 s, the stand-in takes 130 s plus the reading.
const big = 'steward-20260101-000000.tar.gz';
const content = Buffer.alloc(100e6);
fs.writeFileSync(path.join(backup.MAP, big), content);
db.prepare('DELETE FROM backups').run();
db.prepare('INSERT INTO backups (name, created, size, sha256) VALUES (?, ?, ?, ?)').run(big, Date.now(), content.length, crypto.createHash('sha256').update(content).digest('hex'));
Object.assign(backup.TARGET, { active: true, host: 'backup@target.invalid' });
try { await backup.send(); } catch (e) { console.log(e.message); }
const row = db.prepare('SELECT sent, error FROM backups WHERE name = ?').get(big);
ok(row?.sent, 'a large archive is sent although ssh takes longer than 120 s', row?.error || '');
globalThis.setTimeout = real;

console.log(`\n${good} OK, ${bad} FAIL`); process.exit(bad ? 1 : 0);
