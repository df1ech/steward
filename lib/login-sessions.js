// Web list of the login sessions with sign-out per device (#132). A user sees and ends only their own sessions; an
// admin also sees all of them. The session id the browser gets is a hash of the stored token hash: the stored hash
// never leaves the server, so a list can never be used to forge or look up a cookie.
// Ending a session deletes its row (the window keys go along by foreign key); the live stream and the terminal of
// that session notice it at their next session check (lib/chat-routes.js heartbeat, lib/terminal.js) and close.
import crypto from 'node:crypto';
import { db, event } from './db.js';
import { addColumn } from './util.js';
import { MINUTE } from './time.js';
import { isAdmin, ADMIN_REQUIRED } from './roles.js';

addColumn(db, 'sessions', 'last_seen INTEGER'); // last request of this session, at most every TOUCH_MS written
const TOUCH_MS = 5 * MINUTE;
const BROWSER_MAX = 200;

export const publicId = (tokenHash) => crypto.createHash('sha256').update(`steward-session:${tokenHash}`).digest('hex').slice(0, 32);

// Called by lib/auth.js session() for every valid session; writes only when the last write is older than TOUCH_MS.
export function touch(s, now = Date.now()) {
  if (s.last_seen && now - s.last_seen < TOUCH_MS) return;
  db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, s.token_hash);
  s.last_seen = now;
}

const ROWS = `SELECT s.token_hash, s.user, g.name AS user_name, s.created, s.expires, s.last_seen, s.ip, s.network, s.mfa, s.browser
  FROM sessions s JOIN users g ON g.id = s.user WHERE s.expires > ?`;

function shape(r, current) {
  return {
    id: publicId(r.token_hash), user: r.user_name, created: r.created, expires: r.expires, last_seen: r.last_seen ?? null,
    ip: r.ip, network: r.network, full: !!r.mfa, browser: String(r.browser ?? '').slice(0, BROWSER_MAX), current: r.token_hash === current.token_hash,
  };
}

// Own sessions (userId) or, with userId null, all sessions. Newest activity first.
export function list(current, userId, now = Date.now()) {
  const rows = userId == null ? db.prepare(`${ROWS} ORDER BY s.user`).all(now) : db.prepare(`${ROWS} AND s.user = ?`).all(now, userId);
  return rows.map((r) => shape(r, current)).sort((a, b) => (b.last_seen ?? b.created) - (a.last_seen ?? a.created));
}

// → the row of a public id within the allowed set, or null.
function find(id, userId) {
  const rows = userId == null ? db.prepare('SELECT token_hash, user FROM sessions').all() : db.prepare('SELECT token_hash, user FROM sessions WHERE user = ?').all(userId);
  return rows.find((r) => publicId(r.token_hash) === String(id ?? '')) ?? null;
}

const NOT_FOUND = 'Unknown session.';
// Ending the current session is "Log out" (that also clears the cookie); refusing it here keeps one path for that.
function revoke(s, id, userId) {
  const r = find(id, userId);
  if (!r) return { status: 404, error: NOT_FOUND };
  if (r.token_hash === s.token_hash) return { status: 400, error: 'This is the current session: use Log out.' };
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(r.token_hash);
  event('security', `Session ${id.slice(0, 8)} of user ${r.user === s.user ? s.name : `#${r.user}`} ended by ${s.name}`, { user: s.name, ip: s.ip });
  return { ok: true };
}

export function revokeOthers(s) {
  const n = db.prepare('DELETE FROM sessions WHERE user = ? AND token_hash <> ?').run(s.user, s.token_hash).changes;
  if (n) event('security', `${n} other session(s) of ${s.name} ended by ${s.name}`, { user: s.name, ip: s.ip });
  return { ok: true, ended: n };
}

const answer = (reply, r) => (r.error ? reply.code(r.status).send({ error: r.error }) : r);

// required(req, reply) = lib/auth.js required (passed in, so that lib/auth.js can import touch() without a cycle).
export function routes(app, { required }) {
  const signedIn = (fn) => async (req, reply) => { const s = required(req, reply); return s ? fn(req, s, reply) : undefined; };
  const admin = (fn) => signedIn((req, s, reply) => (isAdmin(s) ? fn(req, s, reply) : reply.code(403).send({ error: ADMIN_REQUIRED })));
  app.get('/api/me/sessions', signedIn((_req, s) => ({ sessions: list(s, s.user) })));
  app.delete('/api/me/sessions/:id', signedIn((req, s, reply) => answer(reply, revoke(s, req.params.id, s.user))));
  app.post('/api/me/sessions/revoke-others', signedIn((_req, s) => revokeOthers(s)));
  app.get('/api/sessions', admin((_req, s) => ({ sessions: list(s, null) })));
  app.delete('/api/sessions/:id', admin((req, s, reply) => answer(reply, revoke(s, req.params.id, null))));
}
