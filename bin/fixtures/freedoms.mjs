// Everything free and unattended work plans are off on a new installation. Most tests are about what they do, so their
// throwaway database starts with both on.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function allowFreedoms(dir) {
  const db = new DatabaseSync(path.join(dir, 'steward.db'));
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  for (const key of ['everything_free', 'unattended_plans']) db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, 'true')").run(key);
  db.close();
}
