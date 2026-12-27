#!/usr/bin/env node
// No crash on the expected failures: the backup target that stops during an upload (EPIPE on ssh's stdin), and a
// scheduled task with an unreadable days value.
// Usage: node bin/test-no-crash.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
// A fake ssh: `init` succeeds, `put` closes its input while the archive is still being written and then fails.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nocrash-'));
fs.writeFileSync(path.join(tmp, 'ssh'), `#!/bin/sh
for a in "$@"; do last="$a"; done
[ "$last" = init ] && exit 0
exec 0<&-
sleep 0.5
echo "No space left on device" >&2
exit 1
`, { mode: 0o755 });
process.env.PATH = `${tmp}:${process.env.PATH}`;

const { config } = await import('../lib/config.js');
Object.assign(config.backup, { active: true, host: 'backup.invalid', path: '/nowhere', target_name: 'test target' });
const { db } = await import('../lib/db.js');
const { send, MAP } = await import('../lib/backup.js');

const name = 'steward-20000101-000000.tar.gz';
const data = Buffer.alloc(8 * 1024 * 1024, 1);
fs.writeFileSync(path.join(MAP, name), data);
db.prepare('INSERT INTO backups (name, created, size, sha256) VALUES (?, ?, ?, ?)').run(name, Date.now(), data.length, crypto.createHash('sha256').update(data).digest('hex'));
{
  const r = await send();
  await new Promise((ready) => setTimeout(ready, 200)); // a late EPIPE would end the process here
  ok(r.sent === 0 && /No space left on device/.test(r.error || ''), 'send(): ssh stops during put → an error result, no crash', JSON.stringify(r));
  ok(db.prepare('SELECT sent FROM backups WHERE name = ?').get(name).sent === null, 'the archive stays in the queue');
}

const planning = await import('../lib/planning.js');
{
  const add = db.prepare("INSERT INTO plannings (id, name, assignment, level, kind, time, days, active, created) VALUES (?, ?, 'x', 'ask', 'daily', ?, ?, 1, ?)");
  const now = Date.parse('2027-06-01T12:00:00Z');
  const { lastDue } = await import('../lib/time.js');
  const time = '00:00';
  add.run('bad', 'broken days', time, 'not json', now - 2 * 86_400_000);
  const at = lastDue(now, time) + 1000; // inside the due window, so days is read
  let thrown = null;
  try { planning.tick(at); planning.tick(at + 20000); } catch (e) { thrown = e; }
  ok(!thrown, 'tick(): an unreadable days value does not throw', thrown?.message);
  const n = db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'error' AND text LIKE '%broken days%'").get().n;
  ok(n === 1, 'the broken task is reported once, not at every tick', String(n));
  let list = null;
  try { list = planning.list(); } catch (e) { thrown = e; }
  ok(list?.length === 1 && Array.isArray(list[0].days), 'list() still works with the broken row', thrown?.message);
}
fs.rmSync(tmp, { recursive: true, force: true });
done();
