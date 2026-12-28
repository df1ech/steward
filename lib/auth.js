// Login: password as first factor, passkey (WebAuthn) as second; sessions, window lock and failed-login throttling.
import crypto from 'node:crypto';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { db, setting, setSetting, event } from './db.js';
import { matches } from './pwhash.js';
import * as users from './users.js';
import { origin, pure, NETWORKNAME } from './network.js';
import { MINUTE, HOUR } from './time.js';
import { config } from './config.js';
import { siteOrigin } from './site-origin.js';
import { touch } from './login-sessions.js';
import { routePattern } from './roles.js';
import { fill, tk } from './text.js';

export const RP_ID = config.auth.rp_id;
export const ORIGIN = siteOrigin();
// Without a certificate (http://localhost) not every browser takes a Secure cookie, and the __Host- prefix needs one.
const PLAIN_HTTP = config.server.tls.mode === 'none';
const COOKIE = PLAIN_HTTP ? 'steward' : '__Host-steward';
const COOKIE_FLAGS = `Path=/; ${PLAIN_HTTP ? '' : 'Secure; '}HttpOnly; SameSite=Strict`;
const HALF_OPEN_MS = config.auth.passkey_step_minutes * MINUTE; // time to give the passkey after the password
// The database decides the expiry (sliding); the cookie stays at least this long so that an extended session does
// not disappear from the browser beforehand.
// However much a session is used: this long after the login it ends and the user logs in again (#503).
export const SESSION_MAX_MS = config.auth.session_max_days * 24 * HOUR;
const COOKIE_MIN_S = SESSION_MAX_MS / 1000;
// Requests a page sends by itself while it is only open. They do not extend a session and are no activity.
const BACKGROUND_ROUTES = new Set(['/api/present', '/api/window-ticket', '/api/stream', '/api/status', '/api/local']);
const SLIDE_STEP_MS = HOUR; // a full session is made full again once it is this much shorter than the configured duration
export const ATTEMPT_WINDOW_MS = config.auth.login_block_minutes * MINUTE; // too many failed logins from one address: wait this long
const ATTEMPTS_BEFORE_BLOCK = config.auth.login_attempts;
// Password checks running at the same moment, for all addresses together: each one costs 32 MB and a thread of the
// pool that file and DNS work needs too.
const CHECKS_MAX = 8;
export const ATTEMPTS_MAX = 10000; // addresses kept in the attempts map
const CLEANUP_MS = 10 * MINUTE;
const USER_AGENT_MAX = 200;
const PASSKEY_NAME_MAX = 60;
const LOGIN_NAME_MAX = 40;
const MOBILE = /Android|iPhone|iPad|Mobile/i;
// The window key only ever travels in a header. EventSource and WebSocket cannot send one: they get a ticket in the
// URL instead (?t=), single use, bound to the session and valid for TICKET_MS, so a URL that ends up in a log or the
// history is worthless and never shows the key. Files and images are fetched with the header (object URLs).
const TICKET_PATHS = new Set(['/api/stream', '/terminal/ws']);
const TICKET_MS = 30_000;
const TICKETS_PER_USER = 100; // more than all windows of one user ask for at the same moment; a flood only pushes out its own (#765)
const tickets = new Map(); // sha(ticket) → { user, session, path, expires }, oldest first

// Failed logins per address: { count, since, users: account id (0 = no such account) → its part of count }, ordered by 'since'
// (oldest first). Pruned by pruneAttempts().
export const attempts = new Map();

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sessionMs = (network) => (network === 'wg' ? setting('session_hours_wg') : setting('session_hours_lan')) * HOUR;
const transportsOf = (p) => JSON.parse(p.transports || '[]');
const credentialsOf = (user) => passkeysOf(user).map((p) => ({ id: p.id, transports: transportsOf(p) }));
const setChallenge = (s, challenge) => db.prepare('UPDATE sessions SET challenge = ? WHERE token_hash = ?').run(challenge, s.token_hash);
const deny = (reply, code, text) => reply.code(code).send({ error: text });

function readCookie(req) {
  const c = req.headers.cookie || '';
  const m = c.split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
  return m ? m.slice(COOKIE.length + 1) : null;
}
const cookieMaxAge = (expires, now = Date.now()) => Math.max(COOKIE_MIN_S, Math.floor((expires - now) / 1000));
function setCookie(reply, token, expires) {
  reply.header('Set-Cookie', `${COOKIE}=${token}; ${COOKIE_FLAGS}; Max-Age=${cookieMaxAge(expires)}`);
}
function clearCookie(reply) {
  reply.header('Set-Cookie', `${COOKIE}=; ${COOKIE_FLAGS}; Max-Age=0`);
}

const ended = (s, now = Date.now()) => s.expires < now || now - s.created > SESSION_MAX_MS;
// slide: false = only look (the checks of an open live stream or terminal): nothing is extended.
export function session(req, { slide = !BACKGROUND_ROUTES.has(routePattern(req)) } = {}) {
  const t = readCookie(req);
  if (!t) return null;
  const s = db.prepare('SELECT s.*, g.name, g.role, g.disabled FROM sessions s JOIN users g ON g.id = s.user WHERE token_hash = ?').get(sha(t));
  if (!s || ended(s) || s.disabled) return null; // a disabled user has no valid session
  // A session belongs to the network on which it began: switching from WireGuard to the management network = log in again.
  if (s.network !== origin(req.socket.remoteAddress)) return null;
  if (!slide) return s;
  // A full session (password + passkey) on LAN or WireGuard slides, up to SESSION_MAX_MS after the login.
  if (s.mfa && (s.network === 'lan' || s.network === 'wg')) {
    const fresh = Math.min(Date.now() + sessionMs(s.network), s.created + SESSION_MAX_MS);
    if (fresh - s.expires > SLIDE_STEP_MS) { db.prepare('UPDATE sessions SET expires = ? WHERE token_hash = ?').run(fresh, s.token_hash); s.expires = fresh; }
  }
  touch(s); // last activity for the session list (lib/login-sessions.js)
  return s;
}
export function full(s) {
  return Boolean(s && (s.mfa || !setting('mfa_on')));
}
// The full session of a request, or null after answering 401.
export function required(req, reply) {
  const s = session(req);
  if (!full(s)) { reply.code(401).send({ error: 'Not logged in.' }); return null; }
  return s;
}

// Window lock: with a full session every new window (closing and reopening the app) asks for the passkey again.
// The page keeps a window key in sessionStorage (disappears when the window closes) and sends it along.
function windowNeeded(s) {
  const state = setting('passkey_per_window');
  if (!s || !setting('mfa_on') || state === 'off' || !passkeysOf(s.user).length) return false;
  return state === 'everywhere' || !MOBILE.test(s.browser || '');
}
// #84: may the service worker of a device bound to this session (token hash) answer a question from a notification?
// Its fetch carries the cookie but never a window key, so not when the window lock applies: then no buttons at all
// (the lock is never bypassed). Also not for an expired, half or disabled session. The route still does every check.
export function serviceWorkerMayPost(tokenHash) {
  if (!tokenHash) return false;
  const s = db.prepare('SELECT s.*, g.name, g.role, g.disabled FROM sessions s JOIN users g ON g.id = s.user WHERE token_hash = ?').get(String(tokenHash));
  if (!s || ended(s) || s.disabled || !full(s)) return false;
  return !windowNeeded(s);
}
export function issueTicket(s, filePath) {
  if (!TICKET_PATHS.has(filePath)) throw new Error('No ticket for this path.');
  const now = Date.now();
  for (const [h, x] of tickets) { if (x.expires > now) break; tickets.delete(h); }
  const own = [...tickets].filter(([, x]) => x.user === s.user);
  for (const [h] of own.slice(0, Math.max(0, own.length - TICKETS_PER_USER + 1))) tickets.delete(h);
  const ticket = crypto.randomBytes(32).toString('base64url');
  tickets.set(sha(ticket), { user: s.user, session: s.token_hash, path: filePath, expires: now + TICKET_MS });
  return ticket;
}
// Spends the ticket of this request (a ticket works once, also when it does not fit).
function ticketOk(req, s) {
  if (req.method !== 'GET') return false;
  const u = new URL(req.url, ORIGIN);
  const t = TICKET_PATHS.has(u.pathname) ? u.searchParams.get('t') : null;
  if (!t) return false;
  const h = sha(t);
  const x = tickets.get(h);
  tickets.delete(h);
  return Boolean(x && x.session === s.token_hash && x.path === u.pathname && x.expires > Date.now());
}
export function windowOk(req, s) {
  if (!windowNeeded(s)) return true;
  const k = String(req.headers['x-steward-window'] || req.headers['x-claude-venster'] || ''); // the old header name still comes from tabs opened before the update
  if (!k) return ticketOk(req, s);
  return Boolean(db.prepare('SELECT 1 FROM windows WHERE token_hash = ? AND session = ?').get(sha(k), s.token_hash));
}
function newWindow(s) {
  const k = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO windows (token_hash, session, created) VALUES (?, ?, ?)').run(sha(k), s.token_hash, Date.now());
  return k;
}

const newToken = () => crypto.randomBytes(32).toString('base64url');
// fullNow: no second factor needed, the session is full right away; otherwise it is half open until the passkey.
function newSession(reply, user, req, { fullNow }) {
  const network = origin(req.socket.remoteAddress);
  const token = newToken();
  const expires = Date.now() + (fullNow ? sessionMs(network) : HALF_OPEN_MS);
  db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sha(token), user.id, Date.now(), expires, pure(req.socket.remoteAddress), network, fullNow ? 1 : 0,
      String(req.headers['user-agent'] || '').slice(0, USER_AGENT_MAX));
  setCookie(reply, token, expires);
}
// The passkey step turns a half-open session into a full one under a new token, so whoever saw the cookie of the
// password step has nothing (#505). A half-open session has no windows or push devices bound to it yet.
// → { session, token }, or null when the half-open session was ended while the passkey was being checked.
const makeFull = db.transaction((s) => {
  if (!db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash).changes) return null;
  const token = newToken();
  const now = Date.now();
  const fresh = { ...s, token_hash: sha(token), created: now, expires: now + sessionMs(s.network), mfa: 1, challenge: null };
  db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser, last_seen) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
    .run(fresh.token_hash, s.user, now, fresh.expires, s.ip, s.network, s.browser, now);
  return { session: fresh, token };
});

function passkeysOf(id) {
  return db.prepare('SELECT * FROM passkeys WHERE user = ? ORDER BY created').all(id);
}
// The enrolment window is per user (steward user passkey-enroll <name>).
function enrollOpen(id) {
  return users.enrollUntil(setting, id) > Date.now();
}

function recentFailures(ip) {
  const p = attempts.get(ip);
  return p && Date.now() - p.since < ATTEMPT_WINDOW_MS ? p.count : 0;
}
// Password checks still running, per address. They count as attempts until their outcome is known; otherwise a volley of
// parallel requests all pass the limit before the first one has failed (#359).
const checking = new Map();
let checksBusy = 0;
async function checkPassword(ip, password, account) {
  checking.set(ip, (checking.get(ip) || 0) + 1);
  checksBusy += 1;
  try {
    const ok = await matches(password, account?.password);
    if (!ok) failed(ip, Date.now(), account?.id); // before this attempt stops counting as a running one
    return ok;
  } finally {
    checksBusy -= 1;
    const left = checking.get(ip) - 1;
    if (left) checking.set(ip, left); else checking.delete(ip);
  }
}
export function failed(ip, now = Date.now(), user = 0) {
  let p = attempts.get(ip);
  if (!p || now - p.since > ATTEMPT_WINDOW_MS) {
    attempts.delete(ip); // re-insert so the map stays ordered by 'since' (oldest first)
    p = { count: 0, since: now, users: new Map() };
    attempts.set(ip, p);
    if (attempts.size > ATTEMPTS_MAX) pruneAttempts(now);
  }
  p.count += 1;
  p.users.set(user, (p.users.get(user) || 0) + 1);
}
// A good login takes back the failures of its own account (a mistyped password). Those for another account stay, or somebody
// with an account of their own could go on guessing (#760).
function forgive(ip, user) {
  const p = attempts.get(ip);
  if (!p) return;
  p.count -= p.users.get(user) || 0;
  p.users.delete(user);
  if (!p.count) attempts.delete(ip);
}
// Removes expired entries; if the map is still over the cap, drops the oldest ones.
export function pruneAttempts(now = Date.now(), max = ATTEMPTS_MAX) {
  for (const [ip, p] of attempts) if (now - p.since > ATTEMPT_WINDOW_MS) attempts.delete(ip);
  for (const ip of attempts.keys()) {
    if (attempts.size <= max) break;
    attempts.delete(ip);
  }
}

// A WebAuthn challenge is single-use: it is taken (and cleared) right after reading, before any await, whatever the
// outcome of the check. → the challenge, or null if it was already used.
function takeChallenge(s) {
  if (!s?.challenge) return null;
  const r = db.prepare('UPDATE sessions SET challenge = NULL WHERE token_hash = ? AND challenge = ?').run(s.token_hash, s.challenge);
  return r.changes === 1 ? s.challenge : null;
}

// Why no password of this address is checked now, or null.
function loginLimit(ip) {
  const failures = recentFailures(ip);
  if (failures >= ATTEMPTS_BEFORE_BLOCK) return fill(tk('Too many failed attempts. Try again in {n} minutes.', { n: config.auth.login_block_minutes }));
  if (failures + (checking.get(ip) || 0) >= ATTEMPTS_BEFORE_BLOCK || checksBusy >= CHECKS_MAX) return 'Too many logins at the same time. Try again in a moment.';
  return null;
}
// The one way to test a password outside the login: the same limit on guesses, counted per address.
// → 'ok' | 'wrong' | the reason why no attempt is allowed now.
export async function verifyPassword(ip, password, account) {
  const limited = loginLimit(ip);
  if (limited) return limited;
  return (await checkPassword(ip, password, account)) ? 'ok' : 'wrong';
}
async function login(req, reply) {
  const ip = pure(req.socket.remoteAddress);
  const limited = loginLimit(ip);
  if (limited) return deny(reply, 429, limited);
  if (!users.count(db)) return deny(reply, 503, 'There is no user yet. Create an admin in the container: steward user add <name> --admin');
  const { user: name, password } = req.body || {};
  const g = db.prepare('SELECT * FROM users WHERE name = ?').get(String(name || '').trim());
  const ok = await checkPassword(ip, String(password || ''), g);
  if (ok && g.disabled) {
    failed(ip, Date.now(), g.id);
    event('login-denied', `${g.name}: password correct but the user is disabled (${ip})`, { ip });
    return deny(reply, 401, 'User name or password is wrong.');
  }
  if (!ok) {
    event('login-failed', `Failed login as '${String(name || '').slice(0, LOGIN_NAME_MAX)}' from ${ip}`, { ip });
    return deny(reply, 401, 'User name or password is wrong.');
  }
  forgive(ip, g.id);
  const mfa = setting('mfa_on');
  // With MFA the half-open session carries the passkey or enrolment step, so it is only made when such a step exists
  // (#245): the 403 below leaves no session row and no cookie.
  const next = !mfa ? 'done' : passkeysOf(g.id).length ? 'passkey' : enrollOpen(g.id) ? 'enroll' : null;
  if (next) newSession(reply, g, req, { fullNow: !mfa });
  if (!mfa) event('login', `${g.name} logged in from ${ip} (${NETWORKNAME[origin(ip)]}), without MFA`, { ip });
  if (next) return { next };
  event('login-denied', `${g.name}: password correct but no passkey and enrolment is closed (${ip})`, { ip });
  return deny(reply, 403, `There is no passkey yet. First open enrolment in the container: steward user passkey-enroll ${g.name}`);
}

async function signInOptions(req, reply) {
  const s = session(req);
  if (!s) return deny(reply, 401, 'Log in with your password first.');
  const options = await generateAuthenticationOptions({ rpID: RP_ID, userVerification: 'required', allowCredentials: credentialsOf(s.user) });
  setChallenge(s, options.challenge);
  return options;
}
async function signInCheck(req, reply) {
  const s = session(req);
  const challenge = takeChallenge(s);
  if (!s || !challenge) return deny(reply, 401, 'Log in with your password first.');
  const answer = req.body;
  const p = db.prepare('SELECT * FROM passkeys WHERE id = ? AND user = ?').get(String(answer?.id || ''), s.user);
  if (!p) return deny(reply, 400, 'This passkey is not known here.');
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response: answer, expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID,
      requireUserVerification: true,
      credential: { id: p.id, publicKey: new Uint8Array(p.public_key), counter: p.counter, transports: transportsOf(p) },
    });
  } catch (e) {
    event('login-failed', `Passkey check failed for ${s.name}: ${e.message}`, { ip: s.ip });
    return deny(reply, 400, 'The passkey could not be verified.');
  }
  if (!v.verified) return deny(reply, 400, 'The passkey is not correct.');
  db.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').run(v.authenticationInfo.newCounter, Date.now(), p.id);
  let current = s;
  if (s.mfa) {
    // Already logged in: this is unlocking a new window (the session itself does not extend).
    event('login', `${s.name} unlocked a new window with passkey '${p.name}' (${s.ip})`, { ip: s.ip, network: s.network });
  } else {
    const made = makeFull(s);
    if (!made) return deny(reply, 401, 'Log in with your password first.');
    current = made.session;
    setCookie(reply, made.token, current.expires);
    event('login', `${s.name} logged in from ${s.ip} (${NETWORKNAME[s.network]}) with passkey '${p.name}'`, { ip: s.ip, network: s.network });
  }
  return { next: 'done', win: newWindow(current) };
}

// Enrolling: with a full session, or after the password if enrolling via the container is open.
const mayEnroll = (s) => full(s) || enrollOpen(s.user);
// The first passkey of a half-open session. Together or not at all: no passkey for a session that was ended meanwhile, no
// full session without the passkey. → as makeFull()
const enrollFirst = db.transaction((s, addPasskey) => {
  if (!enrollOpen(s.user)) return null; // of two half-open sessions at the same moment only one enrols (#764)
  const made = makeFull(s);
  if (!made) return null;
  addPasskey();
  users.closeEnroll(setting, setSetting, s.user); // the window closes after the first passkey
  return made;
});
// Another passkey from a full session closes the window too: what it was opened for is done (#764).
const enrollMore = db.transaction((s, addPasskey) => {
  addPasskey();
  users.closeEnroll(setting, setSetting, s.user);
});
async function enrollOptions(req, reply) {
  const s = session(req);
  if (!s || !mayEnroll(s)) return deny(reply, 401, 'Not allowed.');
  const options = await generateRegistrationOptions({
    rpName: 'Steward', rpID: RP_ID, userName: s.name, userDisplayName: `${s.name} (Steward)`,
    userID: new TextEncoder().encode(`steward-${s.user}`),
    attestationType: 'none',
    excludeCredentials: credentialsOf(s.user),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
  });
  setChallenge(s, options.challenge);
  return options;
}
async function enrollCheck(req, reply) {
  const s = session(req);
  const challenge = takeChallenge(s);
  if (!s || !challenge || !mayEnroll(s)) return deny(reply, 401, 'Not allowed.');
  const { answer, name } = req.body || {};
  let v;
  try {
    v = await verifyRegistrationResponse({
      response: answer, expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID,
      requireUserVerification: true,
    });
  } catch (e) {
    return deny(reply, 400, `Enrolment failed: ${e.message}`);
  }
  if (!v.verified) return deny(reply, 400, 'Enrolment failed.');
  const c = v.registrationInfo.credential;
  const pkName = String(name || '').trim().slice(0, PASSKEY_NAME_MAX) || 'passkey';
  const addPasskey = () => db.prepare('INSERT INTO passkeys (id, user, public_key, counter, transports, name, synced, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(c.id, s.user, Buffer.from(c.publicKey), c.counter, JSON.stringify(c.transports || []), pkName,
      v.registrationInfo.credentialBackedUp ? 1 : 0, Date.now());
  let current = s;
  if (full(s)) enrollMore(s, addPasskey);
  else {
    const made = enrollFirst(s, addPasskey);
    if (!made) return deny(reply, 401, 'Not allowed.');
    current = made.session;
    setCookie(reply, made.token, current.expires);
  }
  event('passkey', `Passkey '${pkName}' enrolled for ${s.name} from ${s.ip}`, { ip: s.ip });
  return { next: 'done', win: newWindow(current) };
}

async function me(req, reply) {
  const s = session(req);
  if (!full(s)) return deny(reply, 401, 'Not logged in.');
  return {
    user: s.name, role: s.role, network: s.network, networkName: NETWORKNAME[s.network], ip: s.ip, expires: s.expires,
    mfa_on: setting('mfa_on'),
    passkeys: passkeysOf(s.user).map((p) => ({
      id: p.id, name: p.name, created: p.created, last_used: p.last_used, synced: !!p.synced,
    })),
  };
}
async function deletePasskey(req, reply) {
  const s = session(req);
  if (!full(s)) return deny(reply, 401, 'Not logged in.');
  const all = passkeysOf(s.user);
  if (setting('mfa_on') && all.length <= 1) {
    return deny(reply, 400, 'This is your last passkey. Enrol another one first, or turn MFA off.');
  }
  const p = all.find((x) => x.id === req.params.id);
  if (!p) return deny(reply, 404, 'Unknown passkey.');
  db.prepare('DELETE FROM passkeys WHERE id = ?').run(p.id);
  event('passkey', `Passkey '${p.name}' removed by ${s.name}`, { ip: s.ip });
  return { ok: true };
}
async function signOut(req, reply) {
  const t = readCookie(req);
  if (t) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(t));
  clearCookie(reply);
  return { ok: true };
}

export function routes(app) {
  app.post('/api/login', login);
  app.post('/api/window-ticket', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return reply;
    try { return { ticket: issueTicket(s, String(req.body?.path || '')) }; } catch (e) { return deny(reply, 400, e.message); }
  });
  // Without any user the login page explains how to create the first admin (no default password).
  app.get('/api/login-state', async () => ({ users: users.count(db) > 0 }));
  app.post('/api/passkey/sign-in/options', signInOptions);
  app.post('/api/passkey/sign-in/check', signInCheck);
  app.post('/api/passkey/enroll/options', enrollOptions);
  app.post('/api/passkey/enroll/check', enrollCheck);
  app.get('/api/me', me);
  app.delete('/api/passkeys/:id', deletePasskey);
  app.post('/api/sign-out', signOut);
}

const removeEnded = () => db.prepare('DELETE FROM sessions WHERE expires < ? OR created < ?').run(Date.now(), Date.now() - SESSION_MAX_MS);
// Called once by the server at start: prune the failed-login map and remove ended sessions (with their window keys).
export function init() {
  setInterval(() => pruneAttempts(), CLEANUP_MS).unref();
  removeEnded();
  setInterval(removeEnded, CLEANUP_MS).unref();
}
