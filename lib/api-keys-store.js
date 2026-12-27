// API keys for external triggers (Checkmk, Home Assistant, the `steward ask` CLI): made by an admin, shown once,
// stored only as a SHA-256 hash, compared in constant time, revocable, rate limited, each with a scope and an owner.
// Everything a key starts runs as its owner (owner_user_id): the chat belongs to that user, and the key can only read
// the chats it opened itself (conversations.via_key), not the other chats of that user. A key never gets more than
// Strict or Reading free: no Everything free, no Plan first, no way to approve a permission or to change machine rules
// (no such route exists for keys). Off unless api_keys.enabled.
import crypto from 'node:crypto';
import { db, event } from './db.js';
import { config } from './config.js';

// Strict and Reading free only: a key acts without anybody watching, so the level must stop every write for approval.
export const KEY_LEVELS = ['ask', 'read'];
const NAME_MAX = 60, MAX_KEYS = 50, MAX_TASKS = 20;
// The key text: prefix, public id (to find the row without a scan) and 32 random bytes. The secret part has 256 bits
// of entropy, so a plain SHA-256 is enough (a slow password hash only helps against guessable secrets).
const PREFIX = 'stw';
const KEY_RE = /^stw_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;
const WINDOW_MS = 60000;
// Wrong keys per client address per minute before the address gets 429 (slows down guessing the public id).
const FAILURES_PER_MINUTE = 20;

db.exec(`CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL, owner_user_id INTEGER NOT NULL,
  scope TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL, created_by INTEGER, last_used INTEGER, uses INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER)`);

export const enabled = () => Boolean(config.api_keys?.enabled);
const ratePerMinute = () => Math.max(1, Number(config.api_keys?.rate_per_minute) || 30);
const keyDigest = (s) => crypto.createHash('sha256').update(s).digest();

// A clean scope from posted fields, or an Error. tasks = ids of scheduled tasks the key may start; chat = may open a
// chat with a prompt; level = the highest level such a chat gets.
/** @param {any} b @param {(id: string) => boolean} [taskExists] */
export function checkScope(b, taskExists = (_id) => true) {
  const tasks = [...new Set((Array.isArray(b?.tasks) ? b.tasks : []).map(String))].slice(0, MAX_TASKS);
  for (const t of tasks) if (!taskExists(t)) throw new Error(`Unknown scheduled task: ${t}`);
  const chat = b?.chat === true;
  const level = b?.level ?? 'read';
  if (!KEY_LEVELS.includes(level)) throw new Error('An API key can only get Strict or Reading free.');
  if (!chat && !tasks.length) throw new Error('Give the key at least one scheduled task or the right to open a chat.');
  return { tasks, chat, level };
}

// → { id, key }; the key text is returned only here and never stored.
/** @param {{ name: any, owner: any, scope: any }} fields @param {{ by?: any, taskExists?: (id: string) => boolean, userExists?: (id: number) => boolean }} [opts] */
export function createKey({ name, owner, scope }, { by = null, taskExists, userExists } = {}) {
  if (!enabled()) throw new Error('API keys are off (api_keys.enabled in steward.toml).');
  const n = String(name || '').trim().slice(0, NAME_MAX);
  if (!n) throw new Error('An API key needs a name.');
  const ownerId = Number(owner);
  if (!Number.isInteger(ownerId) || !(userExists ? userExists(ownerId) : db.prepare('SELECT 1 FROM users WHERE id = ?').get(ownerId))) throw new Error('Unknown owner.');
  const s = checkScope(scope, taskExists);
  if (db.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE revoked IS NULL').get().n >= MAX_KEYS) throw new Error(`At most ${MAX_KEYS} active API keys.`);
  const id = crypto.randomBytes(6).toString('hex');
  const key = `${PREFIX}_${id}_${crypto.randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO api_keys (id, name, hash, owner_user_id, scope, created, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, n, keyDigest(key).toString('hex'), ownerId, JSON.stringify(s), Date.now(), by);
  event('api-key', `API key '${n}' (${id}) created for user ${ownerId}`, { key: id, owner: ownerId, scope: s });
  return { id, key };
}

export function listKeys() {
  return db.prepare(`SELECT k.id, k.name, k.owner_user_id, u.name AS owner_name, k.scope, k.created, k.last_used, k.uses, k.revoked
    FROM api_keys k LEFT JOIN users u ON u.id = k.owner_user_id ORDER BY k.created`).all().map((k) => ({ ...k, scope: JSON.parse(k.scope) }));
}

export function revokeKey(id) {
  const k = db.prepare('SELECT name FROM api_keys WHERE id = ? AND revoked IS NULL').get(String(id));
  if (!k) return false;
  db.prepare('UPDATE api_keys SET revoked = ? WHERE id = ?').run(Date.now(), String(id));
  event('api-key', `API key '${k.name}' (${id}) revoked`, { key: String(id) });
  return true;
}

// The key from an `Authorization: Bearer …` header → { id, name, owner, role (of the owner), scope } or null. Unknown,
// malformed, revoked and wrong keys all give null; the hash comparison takes the same time whatever the input.
export function verify(header) {
  if (!enabled()) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(String(header || ''));
  const parts = m && KEY_RE.exec(m[1]);
  const row = parts ? db.prepare('SELECT * FROM api_keys WHERE id = ?').get(parts[1]) : null;
  // Compare against a dummy hash when the row is missing, so a miss costs the same as a wrong secret.
  const want = row ? Buffer.from(row.hash, 'hex') : Buffer.alloc(32);
  const same = crypto.timingSafeEqual(want, keyDigest(m ? m[1] : ''));
  if (!row || !same || row.revoked) return null;
  const owner = db.prepare('SELECT role FROM users WHERE id = ? AND COALESCE(disabled, 0) = 0').get(row.owner_user_id);
  if (!owner) return null; // owner deleted or disabled = key dead
  db.prepare('UPDATE api_keys SET last_used = ?, uses = uses + 1 WHERE id = ?').run(Date.now(), row.id);
  return { id: row.id, name: row.name, owner: row.owner_user_id, role: owner.role, scope: JSON.parse(row.scope) };
}

// Fixed-window counters in memory: a restart resets them, which is fine for a limit that only stops runaway callers.
// The buckets are key:<id of a verified key row> (at most MAX_KEYS of them) and fail:<peer address of the socket>, so
// the number of buckets is bounded by the real peers, not by free text; the cap below is only the backstop. The Map
// is kept in order of window start (a new window is deleted and set again, so the key moves to the end): the oldest
// windows are first, expired ones go first, and a bucket that is at its limit is the last to be dropped.
export const WINDOWS_MAX = 10000;
const windows = new Map(); // bucket → { start, n, limit }
function trim(now, max) {
  for (const [bucket, w] of windows) if (now - w.start >= WINDOW_MS) windows.delete(bucket);
  for (const [bucket, w] of windows) {
    if (windows.size <= max) return;
    if (w.n < w.limit) windows.delete(bucket); // never reset a limit that is holding right now (a flood of new keys must not lift it)
  }
  for (const bucket of windows.keys()) { // only blocked buckets are left and the Map is still too big: the oldest go
    if (windows.size <= max) return;
    windows.delete(bucket);
  }
}
function count(bucket, limit, now) {
  const w = windows.get(bucket);
  if (!w || now - w.start >= WINDOW_MS) {
    windows.delete(bucket);
    windows.set(bucket, { start: now, n: 1, limit });
    if (windows.size > WINDOWS_MAX) trim(now, WINDOWS_MAX);
    return true;
  }
  w.n += 1;
  return w.n <= limit;
}
// → true when the key may make another call now.
export const allowCall = (keyId, now = Date.now()) => count(`key:${keyId}`, ratePerMinute(), now);
// A failed attempt from an address. → true while that address is still below the failure limit.
export const allowFailure = (address, now = Date.now()) => count(`fail:${address}`, FAILURES_PER_MINUTE, now);
export const failuresBlocked = (address, now = Date.now()) => {
  const w = windows.get(`fail:${address}`);
  return Boolean(w && now - w.start < WINDOW_MS && w.n >= FAILURES_PER_MINUTE);
};
export const resetLimits = () => windows.clear(); // tests
export const windowCount = () => windows.size; // tests
