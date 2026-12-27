// Proof script for #243 (dayOf in ui.time_zone) and #244 (streamed backup checksum). Usage: node bin/test-usage-day-backup-hash.mjs
import './fixtures/env.mjs';
import { tempData, counter } from './fixtures/harness.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
tempData('usage-day-hash');
const { ok, done } = counter();
const { TIME_ZONE } = await import('../lib/time.js');
const { dayOf } = await import('../lib/usage-report.js');
const { sha256File } = await import('../lib/backup.js');
const t = Date.UTC(2026, 5, 15, 22, 30); // 22:30 UTC = 00:30 on 16 June in Amsterdam
const expect = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(t);
ok(dayOf(t) === expect, `dayOf uses the configured zone (${TIME_ZONE}): ${dayOf(t)}`);
if (TIME_ZONE === 'Europe/Amsterdam') ok(dayOf(t) === '2026-06-16', 'around midnight lands on the local day');
const f = path.join(os.tmpdir(), `sha-${process.pid}.bin`);
const buf = crypto.randomBytes(3_000_000); fs.writeFileSync(f, buf);
ok(await sha256File(f) === crypto.createHash('sha256').update(buf).digest('hex'), 'streamed sha256 equals the buffered one');
fs.rmSync(f);
done();
