// Web users of Steward, separate from the OS account.
// Schema: users(id, name UNIQUE, password = scrypt hash from pwhash.js, role 'admin'|'user', disabled 0|1, created);
// passkeys.user and sessions.user are the user id.
import { config } from './config.js';
import { fill, tk } from './text.js';
import { addColumn, hasColumn } from './util.js';

export const FIRST_ADMIN = config.auth.first_admin;
export const ROLES = ['admin', 'user'];
const MARKER = 'migration_users_120';

// Idempotent: adds the columns once and turns the old single account into the first admin once.
// Returns a list of what it did (empty = nothing to do).
export function migrateUsers(db, { firstAdmin = FIRST_ADMIN, dryRun = false } = {}) {
  const done = [];
  const run = (text, fn) => { done.push(text); if (!dryRun) fn(); };
  const hadRole = hasColumn(db, 'users', 'role');
  if (!hadRole) run("users: add column role (default 'user')", () => addColumn(db, 'users', "role TEXT NOT NULL DEFAULT 'user'"));
  if (!hasColumn(db, 'users', 'disabled')) run('users: add column disabled (default 0)', () => addColumn(db, 'users', 'disabled INTEGER NOT NULL DEFAULT 0'));
  const marked = db.prepare('SELECT 1 FROM settings WHERE key = ?').get(MARKER);
  if (marked) return done;
  const all = db.prepare('SELECT id, name FROM users ORDER BY id').all();
  const admins = hadRole ? db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin'").get().n : 0;
  if (all.length && !admins) {
    // The old single account (normally 'root'), else the oldest one.
    const old = all.find((u) => u.name === 'root') || all[0];
    const taken = all.some((u) => u.name === firstAdmin && u.id !== old.id);
    const name = taken ? old.name : firstAdmin;
    const n = db.prepare('SELECT COUNT(*) n FROM passkeys WHERE user = ?').get(old.id).n;
    run(`users: '${old.name}' (id ${old.id}) becomes admin '${name}' with the same password hash and ${n} passkey(s)`, () =>
      db.prepare("UPDATE users SET name = ?, role = 'admin', disabled = 0 WHERE id = ?").run(name, old.id));
  }
  run(`settings: ${MARKER}`, () => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(MARKER, JSON.stringify(Date.now())));
  return done;
}

// Lower case letters, digits, dot, dash and underscore; starts with a letter or digit; at most 32.
export const validName = (name) => /^[a-z0-9][a-z0-9._-]{0,31}$/.test(String(name || ''));

export const count = (db) => db.prepare('SELECT COUNT(*) n FROM users').get().n;
export const byName = (db, name) => db.prepare('SELECT * FROM users WHERE name = ?').get(String(name || ''));
export const activeAdmins = (db) => db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND disabled = 0").get().n;

export function list(db) {
  return db.prepare(`SELECT u.id, u.name, u.role, u.disabled, u.created,
      (SELECT COUNT(*) FROM passkeys p WHERE p.user = u.id) passkeys,
      (SELECT COUNT(*) FROM sessions s WHERE s.user = u.id AND s.expires > ?) sessions
    FROM users u ORDER BY u.id`).all(Date.now());
}

// Everybody on this Steward works through the one login of the CLI, and a Claude subscription is for one person. So a second
// active account needs auth.multi_user. Accounts that are already active stay, and recoverAdmin() always works.
export function checkRoom(db) {
  if (config.auth.multi_user || !db.prepare('SELECT 1 FROM users WHERE disabled = 0').get()) return;
  throw new Error(fill(tk('This Steward is set to one user. For more users, sign in to Claude with an API key and set auth.multi_user = true.')));
}

export function add(db, name, hash, role = 'user') {
  if (!validName(name)) throw new Error('Invalid name: use a-z, 0-9, dot, dash or underscore (at most 32, starting with a letter or digit).');
  if (!ROLES.includes(role)) throw new Error(`Unknown role: ${role}`);
  if (byName(db, name)) throw new Error(`User '${name}' already exists.`);
  checkRoom(db);
  return db.prepare('INSERT INTO users (name, password, role, disabled, created) VALUES (?, ?, ?, 0, ?)').run(name, hash, role, Date.now()).lastInsertRowid;
}

// Clears the sessions of the user (a new password or disabling logs out everywhere).
export function setPassword(db, name, hash) {
  const u = byName(db, name);
  if (!u) throw new Error(`Unknown user: ${name}`);
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, u.id);
  return db.prepare('DELETE FROM sessions WHERE user = ?').run(u.id).changes;
}

export function setDisabled(db, name, disabled) {
  const u = byName(db, name);
  if (!u) throw new Error(`Unknown user: ${name}`);
  if (disabled && u.role === 'admin' && !u.disabled && activeAdmins(db) <= 1) {
    throw new Error(`'${name}' is the last active admin. Add or enable another admin first (or use: steward recover password <name>).`);
  }
  if (!disabled && u.disabled) checkRoom(db);
  db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, u.id);
  return disabled ? db.prepare('DELETE FROM sessions WHERE user = ?').run(u.id).changes : 0;
}

export function setRole(db, name, role) {
  const u = byName(db, name);
  if (!u) throw new Error(`Unknown user: ${name}`);
  if (!ROLES.includes(role)) throw new Error(`Unknown role: ${role}`);
  if (u.role === 'admin' && role !== 'admin' && !u.disabled && activeAdmins(db) <= 1) throw new Error(`'${name}' is the last active admin.`);
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, u.id);
}

// Passkey enrolment window per user: setting enroll_users = { "<id>": until-ms }.
export function enrollUntil(getSetting, id) {
  const m = getSetting('enroll_users') || {};
  return Number(m[id] || 0);
}
export function openEnroll(getSetting, putSetting, id, minutes) {
  const m = { ...(getSetting('enroll_users') || {}) };
  const now = Date.now();
  for (const k of Object.keys(m)) if (m[k] < now) delete m[k];
  m[id] = now + minutes * 60000;
  putSetting('enroll_users', m);
  return m[id];
}
export function closeEnroll(getSetting, putSetting, id) {
  const m = { ...(getSetting('enroll_users') || {}) };
  delete m[id];
  putSetting('enroll_users', m);
}

// Emergency route of the CLI: the user ends up as an enabled admin with this password hash; its sessions are cleared.
export function recoverAdmin(db, name, hash) {
  db.prepare("INSERT INTO users (name, password, role, disabled, created) VALUES (?, ?, 'admin', 0, ?) ON CONFLICT(name) DO UPDATE SET password = excluded.password, role = 'admin', disabled = 0")
    .run(name, hash, Date.now());
  db.prepare('DELETE FROM sessions WHERE user = (SELECT id FROM users WHERE name = ?)').run(name);
}

export const adminNames = (db) => db.prepare("SELECT name FROM users WHERE role = 'admin' ORDER BY id").all().map((u) => u.name);
export const all = (db) => db.prepare('SELECT * FROM users ORDER BY id').all();
export const passkeysOf = (db, id) => db.prepare('SELECT * FROM passkeys WHERE user = ?').all(id);
export const activeSessions = (db, now = Date.now()) => db.prepare('SELECT COUNT(*) n FROM sessions WHERE expires > ? AND mfa = 1').get(now).n;

// Removes the passkeys and sessions of one user (id) or of everyone (null); returns the number of passkeys removed.
export function clearPasskeys(db, id = null) {
  const n = (id == null ? db.prepare('DELETE FROM passkeys').run() : db.prepare('DELETE FROM passkeys WHERE user = ?').run(id)).changes;
  clearSessions(db, id);
  return n;
}

// Removes the sessions of one user (id) or of everyone (null); returns how many.
export function clearSessions(db, id = null) {
  return (id == null ? db.prepare('DELETE FROM sessions').run() : db.prepare('DELETE FROM sessions WHERE user = ?').run(id)).changes;
}
