// Run as its own process by the status page (lib/status.js): PRAGMA quick_check takes a second on a large database and
// would stop the server for that long. A fresh read-only connection per run.
import Database from 'better-sqlite3';

const db = new Database(process.argv[2], { readonly: true, fileMustExist: true });
db.pragma('busy_timeout = 5000');
process.stdout.write(String(db.pragma('quick_check', { simple: true })));
db.close();
