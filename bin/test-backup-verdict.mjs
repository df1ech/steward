// Test for lib/backup-verdict.js: the verdict the status page and the Checkmk check share, also with a damaged setting.
// Usage: node bin/test-backup-verdict.mjs   (in-memory database)
import './fixtures/env.mjs';
import Database from 'better-sqlite3';
import { counter } from './fixtures/harness.mjs';
import { verdict, QUEUE_DAYS } from '../lib/backup-verdict.js';

const { ok, done } = counter();
const NOW = Date.UTC(2026, 0, 20, 12), HOUR = 3600e3, DAY = 24 * HOUR;
const db = new Database(':memory:');
db.exec('CREATE TABLE backups (created INTEGER, sent INTEGER); CREATE TABLE settings (key TEXT, value TEXT)');
const state = (rows, lapsed) => {
  db.exec('DELETE FROM backups; DELETE FROM settings');
  for (const [created, sent] of rows) db.prepare('INSERT INTO backups VALUES (?, ?)').run(created, sent);
  if (lapsed !== undefined) db.prepare("INSERT INTO settings VALUES ('backup_lapsed', ?)").run(lapsed);
  return verdict(db, NOW, 'nas');
};
const sentNow = [[NOW - 2 * HOUR, NOW - HOUR]];
ok(state(sentNow).state === 'ok' && state(sentNow).w.t === 'nas', 'a backup that arrived is fine');
ok(state([]).state === 'error' && state([[NOW - 30 * HOUR, NOW - 29 * HOUR]]).state === 'error', 'no new backup in 26 hours is an error');
ok(state([...sentNow, [NOW - DAY, null]]).state === 'ok', 'waiting for the target is normal');
ok(state([...sentNow, [NOW - (QUEUE_DAYS - 1) * DAY, null]]).state === 'warn', 'almost expired gives a warning');
const lapsed = state(sentNow, JSON.stringify({ time: NOW, count: 2 }));
ok(lapsed.state === 'error' && lapsed.w.a === 2, 'an expired archive after the last success is an error');
ok(state(sentNow, JSON.stringify({ time: NOW - 3 * HOUR, count: 2 })).state === 'ok', 'an expired archive before the last success is over');
// A damaged setting counts as absent: the check keeps giving a verdict (steward #501).
for (const value of ['{', '', 'null', '5', '"x"', '[]', '{"time":"soon"}']) {
  let v; try { v = state(sentNow, value); } catch (e) { v = { state: `throws ${e.message}` }; }
  ok(v.state === 'ok', `damaged setting ${JSON.stringify(value)}: still a verdict`, v.state);
}
done();
