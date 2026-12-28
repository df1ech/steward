// Verdict on the backup, shared by the status page and the Checkmk check.
// Imports the configuration only, never lib/db.js: the Checkmk check loads this with its own read-only database connection.
// Agreement with the user: waiting for the backup target (off) is normal and gives no notification; only when an archive
// drops out of the queue after QUEUE_DAYS is something probably wrong and a notification follows.
import { config } from './config.js';

export const QUEUE_DAYS = config.backup.queue_days;
const HOUR = 3600e3, DAY = 24 * HOUR;

// The note of archives that dropped out of the queue: { time, count }, or null when there is none or it cannot be read (a
// damaged row must not take the status page and the Checkmk check down with it).
function lapsedNote(row) {
  let note = null;
  try { note = row ? JSON.parse(row.value) : null; } catch { /* unreadable: as if it is not there */ }
  return Number.isFinite(note?.time) ? note : null;
}

// Returns { state: 'ok' | 'warn' | 'error', text (template with {x}), w }. target = name of the backup target ({t}).
export function verdict(db, now = Date.now(), target = 'the backup target') {
  const r = db.prepare('SELECT MAX(created) created, MAX(sent) ok FROM backups').get();
  const wait = db.prepare('SELECT COUNT(*) n, MIN(created) old FROM backups WHERE sent IS NULL').get();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'backup_lapsed'").get();
  const lapsed = lapsedNote(row);
  const u = r.ok ? Math.round((now - r.ok) / HOUR * 10) / 10 : null;
  if (lapsed && lapsed.time > (r.ok || 0)) {
    return { state: 'error', text: '{a} backup(s) expired without reaching {t} (queue max. {d} days); last success: {l}',
      w: { t: target, a: lapsed.count, d: QUEUE_DAYS, l: r.ok ? new Date(r.ok).toISOString().slice(0, 10) : '-' } };
  }
  if (!r.created || now - r.created > 26 * HOUR) {
    return { state: 'error', text: 'no new backups are being made (last: {l})', w: { l: r.created ? new Date(r.created).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '-' } };
  }
  if (wait.n && now - wait.old > (QUEUE_DAYS - 2) * DAY) {
    return { state: 'warn', text: '{n} waiting for {t}; the oldest expires in {d} day(s)',
      w: { t: target, n: wait.n, d: Math.max(0, Math.ceil((wait.old + QUEUE_DAYS * DAY - now) / DAY)) } };
  }
  if (wait.n) return { state: 'ok', text: '{n} waiting for {t} (switched off?); last success {u} hours ago', w: { t: target, n: wait.n, u: u ?? '-' } };
  return { state: 'ok', text: 'last backup on {t} {u} hours ago', w: { t: target, u: u ?? '-' } };
}
