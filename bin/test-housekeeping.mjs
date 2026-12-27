// Backup schedule and restore text, fallback names, atomic plan writes.
// Usage: node bin/test-housekeeping.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { OLD_DB_COPY } from '../lib/paths.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'housekeeping-test-'));
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

// --- backup: the configured time decides, in the configured zone ---
const { lastDue, restoreInstructions } = await import('../lib/backup.js');
const iso = (ms) => new Date(ms).toISOString();
const Z = 'Europe/Brussels';
ok(iso(lastDue(Date.parse('2026-12-22T10:00:00Z'), '03:30', Z)) === '2026-12-22T02:30:00.000Z', 'winter: 03:30 local is 02:30 UTC, today');
ok(iso(lastDue(Date.parse('2026-12-22T01:00:00Z'), '03:30', Z)) === '2026-12-21T02:30:00.000Z', 'before the time: yesterday\'s moment');
ok(iso(lastDue(Date.parse('2026-07-01T10:00:00Z'), '03:30', Z)) === '2026-07-01T01:30:00.000Z', 'summer: 03:30 local is 01:30 UTC');
ok(iso(lastDue(Date.parse('2026-12-22T10:00:00Z'), '06:15', Z)) === '2026-12-22T05:15:00.000Z', 'another configured time is honoured');
ok(iso(lastDue(Date.parse('2026-03-29T12:00:00Z'), '03:30', Z)) === '2026-03-29T01:30:00.000Z', 'on the day the clocks change');
ok(lastDue(Date.parse('2026-12-22T10:00:00Z'), '03:30', 'UTC') === Date.parse('2026-12-22T03:30:00Z'), 'UTC zone');

// --- restore text: mkdir, configured data folder, no hardcoded one ---
const text = restoreInstructions('/srv/other-data');
ok(/mktemp -d/.test(text) && !text.replaceAll(OLD_DB_COPY, '').includes('/tmp/'), 'the restore text unpacks in a fresh private folder');
ok(text.includes('/srv/other-data/steward.db') && !text.includes('/var/lib/steward'), 'the restore text uses the configured data folder only');
ok(/steward.db-wal/.test(text) && text.includes('/srv/other-data/steward.db-wal'), 'wal/shm cleanup uses the configured folder');

// --- the target script: prune [n] ---
{
  const dir = path.join(tmp, 'target'); fs.mkdirSync(dir);
  for (let i = 1; i <= 6; i++) { const f = path.join(dir, `steward-2026010${i}-010101.tar.gz`); fs.writeFileSync(f, ''); fs.utimesSync(f, i * 1000, i * 1000); }
  const script = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'deploy/remote/steward-backup-root'), 'utf8')
    .replace('CONF=/etc/default/steward-target', `CONF=${tmp}/conf`);
  fs.writeFileSync(`${tmp}/conf`, `BACKUP_DIR=${dir}\nBACKUP_OWNER=${os.userInfo().username}\nBACKUP_KEEP=5\nBACKUP_KEEP_MIN=1\n`);
  fs.writeFileSync(`${tmp}/script.sh`, script, { mode: 0o755 });
  const run = (...a) => { try { execFileSync('bash', [`${tmp}/script.sh`, ...a], { stdio: 'pipe' }); return 0; } catch (e) { return e.status; } };
  const left = () => fs.readdirSync(dir).length;
  ok(run('prune') === 0 && left() === 5, 'prune without a count uses BACKUP_KEEP', `${left()} left`);
  ok(run('prune', '3') === 0 && left() === 3, 'prune <n> keeps the newest n', `${left()} left`);
  ok(run('prune', '0') === 2 && run('prune', 'x') === 2 && run('prune', '2', '3') === 2 && left() === 3, 'a bad count is refused and removes nothing');
}

// --- fallback names: seconds and a unique suffix ---
const { stamp } = await import('../lib/fallback.js');
const at = new Date('2026-12-22T12:34:56Z');
const [a, b] = [stamp(at), stamp(at)];
ok(/^\d{8}-\d{6}-[0-9a-f]{4}$/.test(a.full) && a.full.slice(0, 15).endsWith('56'), 'the name has seconds and a suffix', a.full);
ok(a.full !== b.full && a.uniq !== b.uniq, 'two fallbacks in the same second get different names');
ok(/^steward-\d{6}-[0-9a-f]{4}$/.test(`steward-${a.time}-${a.uniq}`) && /^[A-Za-z0-9._-]+$/.test(`steward-${a.time}-${a.uniq}`), 'the local label stays within what terugval accepts');
ok(/^[A-Za-z][A-Za-z0-9_-]*$/.test(`steward-${a.full}`) && `steward-${a.full}`.length <= 40, 'the snapshot name is valid for Proxmox');
for (const sh of ['snapshots-clean-up.sh', 'fallback-snapshot.sh']) {
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), sh), 'utf8');
  const re = src.match(/grep -o '(steward-[^']+)'/)[1];
  const list = execFileSync('sh', ['-c', `printf '%s\\n' steward-20261222-1234 steward-20261222-123456-ab12 | grep -o '${re}'`]).toString().trim().split('\n');
  ok(list.join(' ') === 'steward-20261222-1234 steward-20261222-123456-ab12', `${sh} matches old and new snapshot names whole`, list.join(' '));
}

// --- plan.js: an atomic write ---
const { tickOff } = await import('../lib/workplan/plan.js');
const plan = path.join(tmp, 'plan.md');
fs.writeFileSync(plan, '# Plan\n\n- [ ] first\n- [ ] second\n', { mode: 0o640 });
fs.chmodSync(plan, 0o640);
const inode = fs.statSync(plan).ino;
tickOff(plan, 2);
ok(fs.readFileSync(plan, 'utf8').includes('- [x] second') && fs.readFileSync(plan, 'utf8').includes('- [ ] first'), 'tickOff ticks the right item');
ok(fs.statSync(plan).ino !== inode, 'tickOff replaces the file in one rename (a reader never sees a half-written plan)');
ok((fs.statSync(plan).mode & 0o777) === 0o640, 'the file mode is kept');
ok(fs.readdirSync(tmp).filter((f) => f.endsWith('.tmp')).length === 0, 'no temp file is left behind');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
