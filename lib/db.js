// Storage: one SQLite database in the data directory; typed settings with defaults; the audit-event table.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrateUsers } from './users.js';
import { migrateNames, pruneCopies } from './migrations.js';
import { VERSION } from './version.js';
import { config } from './config.js';
import { logger } from './log.js';
import { mask } from './mask.js';
import { currentOf } from './model-catalog.js';

export const DATA = config.paths.data_dir;
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });

export const db = new Database(`${DATA}/steward.db`);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('journal_size_limit = 16777216'); // one large write (a conversion) must not leave a 100 MB -wal file behind
fs.chmodSync(`${DATA}/steward.db`, 0o600);

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, password TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT, name TEXT,
  synced INTEGER, created INTEGER NOT NULL, last_used INTEGER);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created INTEGER NOT NULL, expires INTEGER NOT NULL, ip TEXT, network TEXT, mfa INTEGER NOT NULL DEFAULT 0,
  challenge TEXT, browser TEXT);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, time INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, details TEXT);
CREATE INDEX IF NOT EXISTS events_time ON events(time);
CREATE TABLE IF NOT EXISTS windows (
  token_hash TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE, created INTEGER NOT NULL);
`);

const DEFAULT = {
  mfa_on: true,
  everything_free: false,      // an admin may put a chat on Everything free (Settings → Security); see the first start below
  unattended_plans: false,     // work plans with "Unattended: yes" run without anybody to answer; off = they run as a normal plan
  session_hours_lan: 168,       // 7 days sliding after password + passkey
  session_hours_wg: 168,        // likewise
  enroll_users: {},            // passkey enrolment window per user id: { "<id>": until-ms }
  compact_threshold: 120000,   // context (tokens) above which the conversation is automatically summarised after the turn
  limits: null,            // last known session and weekly limits of claude.ai
  default_level: 'read', // permission level of a new chat (only ask or read)
  language: 'nl',                // interface language (nl or en); Claude answers in the user's language
  passkey_per_window: 'computer', // passkey again for every new window: computer (not on phones), everywhere or off
  notifications: 'absent',      // push notifications off, away (only if no window is visibly open) or always
  fixed_rules: [],          // machines on which Claude may do everything without asking in ALL conversations
  mcp_off: [],               // MCP servers that Steward does not give to Claude (names from the Claude JSON config)
  mcp_status: {},            // per server the last test and the last status in a conversation
  local_model: Object.keys(config.local_llm.model)[0] ?? '', // which local model 🦙 starts (key of the local model registry)
  archive_sub_after_days: 1, // work plan subchats of a finished run go to the archive after this many days of silence (0 = never)
  archive_after_days: 14,    // main chats without 📌 go to the archive after this many days of silence (0 = never); see lib/archive.js
  default_model: currentOf('sonnet'), // model of a new chat: auto, '' (Claude Code default) or a fixed model; Sonnet (auto picked Opus/high too often)
};

export function setting(key) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? JSON.parse(r.value) : DEFAULT[key];
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

// The two wide freedoms are off on a new installation. One that already had users when it got these settings keeps them on:
// there they were always available. Written once, so the first user of a new installation does not turn them on.
for (const key of ['everything_free', 'unattended_plans']) {
  if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key)) continue;
  setSetting(key, Boolean(db.prepare('SELECT 1 FROM users').get()));
}

// Web users with roles (lib/users.js); idempotent.
for (const line of migrateUsers(db)) logger('db').info('migrate-users', { line });

// Converts stored values to their current names. The first conversion of this process keeps a copy of the database next to it;
// one name per process, so the later calls (other tables) do not replace the copy from before the first one.
const COPY = `${DATA}/steward.db.before-${VERSION.replace(/[^\w.]/g, '_')}-${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}`;
export const migrateStoredNames = (tables) => migrateNames(db, tables, {
  backupTo: COPY, log: (done) => { logger('db').info('migrate-names', { done }); pruneCopies(DATA); },
});
migrateStoredNames(['settings', 'events', 'sessions']);

// One place for all events (logins, recovery, errors): the user-visible audit trail. Masked, because an error text repeats
// the address or command that failed and the events are kept and go into every backup.
export function event(kind, text, details = null) {
  db.prepare('INSERT INTO events (time, kind, text, details) VALUES (?, ?, ?, ?)')
    .run(Date.now(), kind, mask(text), details ? JSON.stringify(details) : null);
}
