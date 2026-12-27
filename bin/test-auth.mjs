// 1.25 proof script: WebAuthn challenges are single-use and the failed-login map is pruned. Usage: node bin/test-auth.mjs
// Uses a throwaway database and fastify.inject (no network, never touches the live Steward).
// A small software authenticator (P-256, 'none' attestation) produces real, valid WebAuthn answers.
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const { db, setSetting } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { default: Fastify } = await import('fastify');
const app = Fastify();
auth.routes(app);
await app.ready();

setSetting('mfa_on', true);
const { makeHash } = await import('../lib/pwhash.js');
db.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run('tester', await makeHash('right-password'), Date.now());
const uid = db.prepare('SELECT id FROM users WHERE name = ?').get('tester').id;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const b64u = (b) => Buffer.from(b).toString('base64url');
const mkSession = (mfa) => {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sha(token), uid, Date.now(), Date.now() + 3600e3, '127.0.0.1', 'local', mfa ? 1 : 0, 'test');
  return token;
};
const challengeOf = (token) => db.prepare('SELECT challenge FROM sessions WHERE token_hash = ?').get(sha(token)).challenge;
const post = (url, token, payload = {}) => app.inject({ method: 'POST', url, payload, headers: { cookie: `__Host-steward=${token}` } });

// ---- software authenticator ----
const rpHash = crypto.createHash('sha256').update(auth.RP_ID).digest();
function newKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x, 'base64url'), y = Buffer.from(jwk.y, 'base64url');
  // COSE EC2 key: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
  const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), x, Buffer.from([0x22, 0x58, 0x20]), y]);
  return { privateKey, cose, id: crypto.randomBytes(16) };
}
const counterBytes = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
function assertion(key, challenge, counter) {
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: auth.ORIGIN }));
  const authData = Buffer.concat([rpHash, Buffer.from([0x05]), counterBytes(counter)]); // UP + UV
  const sig = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]), key.privateKey);
  return { id: b64u(key.id), rawId: b64u(key.id), type: 'public-key', clientExtensionResults: {},
    response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(sig) } };
}
function registration(key, challenge) {
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: auth.ORIGIN }));
  const idLen = Buffer.alloc(2); idLen.writeUInt16BE(key.id.length);
  const authData = Buffer.concat([rpHash, Buffer.from([0x45]), counterBytes(0), Buffer.alloc(16), idLen, key.id, key.cose]); // UP + UV + AT
  const len = Buffer.alloc(2); len.writeUInt16BE(authData.length);
  const attObj = Buffer.concat([Buffer.from([0xa3, 0x63]), Buffer.from('fmt'), Buffer.from([0x64]), Buffer.from('none'),
    Buffer.from([0x67]), Buffer.from('attStmt'), Buffer.from([0xa0]), Buffer.from([0x68]), Buffer.from('authData'), Buffer.from([0x59]), len, authData]);
  return { id: b64u(key.id), rawId: b64u(key.id), type: 'public-key', clientExtensionResults: {},
    response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attObj), transports: ['internal'] } };
}

// ---- enrol (full session) ----
const full = mkSession(true);
let r = await post('/api/passkey/enroll/options', full);
const enrolChallenge = r.json().challenge;
ok(r.statusCode === 200 && challengeOf(full) === enrolChallenge, 'enroll/options stores the challenge');
const key = newKey();
r = await post('/api/passkey/enroll/check', full, { answer: registration(key, enrolChallenge), name: 'soft' });
ok(r.statusCode === 200 && r.json().next === 'done', 'enroll/check with a valid answer succeeds', `${r.statusCode} ${r.body.slice(0, 120)}`);
ok(challengeOf(full) === null, 'successful enroll/check on a full session clears the challenge (was kept before 1.25)');
const key2 = newKey();
r = await post('/api/passkey/enroll/check', full, { answer: registration(key2, enrolChallenge), name: 'replay' });
ok(r.statusCode === 401, 'second enroll/check with the same challenge fails', `${r.statusCode}`);
ok(!db.prepare('SELECT 1 FROM passkeys WHERE id = ?').get(b64u(key2.id)), 'no second passkey was stored with the replayed challenge');

r = await post('/api/passkey/enroll/options', full);
ok(challengeOf(full) === r.json().challenge, 'new enroll challenge stored');
r = await post('/api/passkey/enroll/check', full, { answer: { id: 'junk', response: {} }, name: 'junk' });
ok(r.statusCode === 400 && challengeOf(full) === null, 'failed enroll/check clears the challenge', `${r.statusCode}`);

// ---- sign in (half-open session: password given, passkey pending) ----
const half = mkSession(false);
r = await post('/api/passkey/sign-in/options', half);
let ch = r.json().challenge;
r = await post('/api/passkey/sign-in/check', half, { id: b64u(key.id), response: {} });
ok(r.statusCode === 400 && challengeOf(half) === null, 'failed sign-in/check (bad answer) clears the challenge', `${r.statusCode}`);
r = await post('/api/passkey/sign-in/check', half, assertion(key, ch, 1));
ok(r.statusCode === 401, 'a valid answer for the burnt challenge is refused afterwards', `${r.statusCode}`);

r = await post('/api/passkey/sign-in/options', half);
ch = r.json().challenge;
r = await post('/api/passkey/sign-in/check', half, { id: 'unknown-key', response: {} });
ok(r.statusCode === 400 && challengeOf(half) === null, 'sign-in/check with an unknown passkey also clears the challenge', `${r.statusCode}`);

r = await post('/api/passkey/sign-in/options', half);
ch = r.json().challenge;
const a = assertion(key, ch, 2);
r = await post('/api/passkey/sign-in/check', half, a);
ok(r.statusCode === 200 && r.json().next === 'done', 'sign-in/check with a valid answer succeeds', `${r.statusCode} ${r.body.slice(0, 120)}`);
const cookieOf = (res) => /__Host-steward=([^;]*)/.exec(String(res.headers['set-cookie'] || ''))?.[1] || '';
const renewed = cookieOf(r);
ok(db.prepare('SELECT mfa FROM sessions WHERE token_hash = ?').get(sha(renewed))?.mfa === 1, 'session is full after sign-in');
ok(renewed && renewed !== half && !db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha(half)), '#505 the passkey step gives a new token; the row of the password step is gone');
{
  const me = (token) => app.inject({ method: 'GET', url: '/api/me', headers: { cookie: `__Host-steward=${token}` } });
  ok((await me(renewed)).statusCode === 200 && (await me(half)).statusCode === 401, '#505 the new cookie works, the cookie of the password step gives 401');
  ok(db.prepare('SELECT session FROM windows WHERE token_hash = ?').get(sha(r.json().win))?.session === sha(renewed), '#505 the window key belongs to the new session');
  // the half-open session is ended (another device, MFA switched) while the passkey is being checked: no session comes back
  const gone = mkSession(false);
  const o = await post('/api/passkey/sign-in/options', gone);
  const n = () => db.prepare('SELECT COUNT(*) n FROM sessions').get().n;
  const pendingCheck = post('/api/passkey/sign-in/check', gone, assertion(key, o.json().challenge, 3));
  while (db.prepare('SELECT challenge FROM sessions WHERE token_hash = ?').get(sha(gone))?.challenge) await new Promise((f) => setImmediate(f));
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(gone));
  const before = n();
  const answer = await pendingCheck;
  ok(answer.statusCode === 401 && !cookieOf(answer) && n() === before, '#505 a half-open session that ended during the check does not come back as a full one', String(answer.statusCode));
}
r = await post('/api/passkey/sign-in/check', half, assertion(key, ch, 3));
ok(r.statusCode === 401, 'second sign-in/check with the same challenge fails', `${r.statusCode}`);

// window unlock on a full session (s.mfa already set)
r = await post('/api/passkey/sign-in/options', full);
ch = r.json().challenge;
r = await post('/api/passkey/sign-in/check', full, { id: b64u(key.id), response: {} });
ok(r.statusCode === 400 && challengeOf(full) === null, 'failed window unlock on a full session clears the challenge');

// concurrent checks: only one can take the challenge
r = await post('/api/passkey/sign-in/options', full);
ch = r.json().challenge;
const both = await Promise.all([post('/api/passkey/sign-in/check', full, assertion(key, ch, 10)), post('/api/passkey/sign-in/check', full, assertion(key, ch, 11))]);
const codes = both.map((x) => x.statusCode).sort();
ok(codes[0] === 200 && codes[1] === 401, 'two concurrent checks with the same challenge: exactly one succeeds', codes.join(','));

// ---- failed-login map ----
const W = auth.ATTEMPT_WINDOW_MS;
auth.attempts.clear();
const t0 = 1_000_000_000_000;
auth.failed('203.0.113.1', t0); auth.failed('203.0.113.2', t0 + W - 1000); auth.failed('203.0.113.3', t0 + W);
auth.pruneAttempts(t0 + W + 2000);
ok(!auth.attempts.has('203.0.113.1') && auth.attempts.has('203.0.113.2') && auth.attempts.has('203.0.113.3'), 'pruneAttempts removes only expired entries', [...auth.attempts.keys()].join(','));
auth.attempts.clear();
for (let i = 0; i < 50; i++) auth.failed(`198.51.100.${i}`, t0 + i);
auth.pruneAttempts(t0 + 100, 20);
ok(auth.attempts.size === 20 && auth.attempts.has('198.51.100.49') && !auth.attempts.has('198.51.100.29'), 'pruneAttempts caps the map, oldest dropped first', `size ${auth.attempts.size}`);
auth.attempts.clear();
auth.failed('192.0.2.1', t0); auth.failed('192.0.2.2', t0 + 10); auth.failed('192.0.2.1', t0 + W + 5); // expired one re-enters as newest
ok([...auth.attempts.keys()].join(',') === '192.0.2.2,192.0.2.1', 'a restarted entry moves to the end (map stays ordered by age)');
auth.attempts.clear();
for (let i = 0; i < auth.ATTEMPTS_MAX + 5; i++) auth.failed(`f${i}`, t0 + i);
ok(auth.attempts.size <= auth.ATTEMPTS_MAX, 'failed() itself keeps the map at or below the cap', `size ${auth.attempts.size}`);
auth.attempts.clear();

// #245: the session (and its cookie) is only made when a next step exists; the 403 "no passkey yet" leaves neither.
{
  const { setting } = await import('../lib/db.js');
  const users = await import('../lib/users.js');
  db.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run('nokey', await makeHash('nokey-password'), Date.now());
  const nid = db.prepare('SELECT id FROM users WHERE name = ?').get('nokey').id;
  const sessionsOf = (id) => db.prepare('SELECT mfa FROM sessions WHERE user = ?').all(id);
  const login = (user, password) => app.inject({ method: 'POST', url: '/api/login', payload: { user, password } });
  const cookie = (res) => String(res.headers['set-cookie'] || '');
  let res = await login('nokey', 'nokey-password');
  ok(res.statusCode === 403 && /no passkey yet/.test(res.body), '#245 MFA on, no passkey, enrolment closed: 403', `${res.statusCode}`);
  ok(sessionsOf(nid).length === 0, '#245 the 403 leaves no session row');
  ok(!/__Host-steward=/.test(cookie(res)), '#245 the 403 sets no session cookie', cookie(res).split('=')[0]);
  users.openEnroll(setting, setSetting, nid, 5);
  res = await login('nokey', 'nokey-password');
  ok(res.statusCode === 200 && res.json().next === 'enroll' && sessionsOf(nid).length === 1 && sessionsOf(nid)[0].mfa === 0 && /__Host-steward=/.test(cookie(res)),
    '#245 with enrolment open the half-open session and cookie are made for the enrolment step', `${res.statusCode} ${res.body.slice(0, 60)}`);
  const before = sessionsOf(uid).length;
  res = await login('tester', 'right-password');
  ok(res.statusCode === 200 && res.json().next === 'passkey' && sessionsOf(uid).length === before + 1 && /__Host-steward=/.test(cookie(res)),
    '#245 with a passkey the half-open session and cookie are made for the passkey step', `${res.statusCode} ${res.body.slice(0, 60)}`);
  setSetting('mfa_on', false);
  const n0 = sessionsOf(nid).length;
  res = await login('nokey', 'nokey-password');
  ok(res.statusCode === 200 && res.json().next === 'done' && sessionsOf(nid).length === n0 + 1 && sessionsOf(nid).at(-1).mfa === 1 && /__Host-steward=/.test(cookie(res)),
    '#245 MFA off: a full session and cookie right away', `${res.statusCode} ${res.body.slice(0, 60)}`);
  setSetting('mfa_on', true);
  auth.attempts.clear();
}

// #505 enrolling with a half-open session also ends in a new token, and closes the enrolment window
{
  const { setting } = await import('../lib/db.js');
  const users = await import('../lib/users.js');
  const id = Number(db.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run('first', await makeHash('first-password'), Date.now()).lastInsertRowid);
  users.openEnroll(setting, setSetting, id, 5);
  const start = cookieOf(await app.inject({ method: 'POST', url: '/api/login', payload: { user: 'first', password: 'first-password' } }));
  const o = await post('/api/passkey/enroll/options', start);
  const res = await post('/api/passkey/enroll/check', start, { answer: registration(newKey(), o.json().challenge), name: 'first key' });
  const token = cookieOf(res);
  ok(res.statusCode === 200 && token && token !== start && !db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha(start)), '#505 enrolling after the password step gives a new token', String(res.statusCode));
  ok(db.prepare('SELECT COUNT(*) n FROM passkeys WHERE user = ?').get(id).n === 1 && users.enrollUntil(setting, id) === 0, 'the passkey is stored and the enrolment window is closed');
}

// #359 the limit also holds for requests that arrive at the same moment
{
  auth.attempts.clear();
  const wrong = (addr) => app.inject({ method: 'POST', url: '/api/login', payload: { user: 'tester', password: 'wrong' }, remoteAddress: addr });
  const volley = (await Promise.all(Array.from({ length: 40 }, () => wrong('127.0.0.1')))).map((x) => x.statusCode);
  ok(volley.filter((c) => c === 401).length === 5 && volley.filter((c) => c === 429).length === 35, '#359 40 wrong logins at once: 5 are checked, the rest gets 429', volley.join(','));
  ok(auth.attempts.get('127.0.0.1').count === 5, '#359 only the checked ones are counted');
  auth.attempts.clear();
  const many = (await Promise.all(Array.from({ length: 12 }, (_, i) => wrong(`127.0.1.${i + 1}`)))).map((x) => x.statusCode);
  ok(many.filter((c) => c === 401).length === 8 && many.filter((c) => c === 429).length === 4, '#359 at most 8 password checks run at the same time over all addresses', many.join(','));
  auth.attempts.clear();
  const after = await app.inject({ method: 'POST', url: '/api/login', payload: { user: 'tester', password: 'right-password' } });
  ok(after.statusCode === 200, '#359 the counters are back at zero afterwards: a good login works', String(after.statusCode));
}

// #358 turning MFA on ends every session, also the full ones made with only a password while it was off
{
  const { setting } = await import('../lib/db.js');
  const { routes: settingsRoutes } = await import('../lib/settings.js');
  const web = Fastify();
  auth.routes(web); settingsRoutes(web);
  await web.ready();
  const inject = (method, url, token, payload) => web.inject({ method, url, payload, headers: token ? { cookie: `__Host-steward=${token}` } : {} });
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(uid);
  setSetting('mfa_on', false);
  const alice = cookieOf(await inject('POST', '/api/login', null, { user: 'nokey', password: 'nokey-password' }));
  ok((await inject('GET', '/api/me', alice)).statusCode === 200, '#358 control: with MFA off a password is enough');
  const boss = mkSession(true);
  const res = await inject('POST', '/api/settings/mfa', boss, { on: true });
  ok(res.statusCode === 200 && res.json().signedOut === true && setting('mfa_on') === true, '#358 the admin turns MFA on and hears that they are signed out', res.body.slice(0, 80));
  ok((await inject('GET', '/api/me', alice)).statusCode === 401 && (await inject('GET', '/api/me', boss)).statusCode === 401, '#358 the password-only session gives 401 after that');
  ok(db.prepare('SELECT COUNT(*) n FROM sessions').get().n === 0, '#358 no session is left');
  await web.close();
}

// #503 a session ends 30 days after the login, and looking at it does not extend it
{
  const DAY = 86400e3;
  const lan = '192.0.2.10';
  const { config } = await import('../lib/config.js');
  const cidr = String(config.network.lan_cidrs?.[0] || '');
  const address = cidr ? cidr.split('/')[0].replace(/\.0$/, '.10') : lan;
  const make = (age, left) => {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(sha(token), uid, Date.now() - age, Date.now() + left, address, 'lan', 'test');
    return token;
  };
  const req = (token, url) => ({ headers: { cookie: `__Host-steward=${token}` }, socket: { remoteAddress: address }, ...(url ? { routeOptions: { url } } : {}) });
  const expires = (token) => db.prepare('SELECT expires FROM sessions WHERE token_hash = ?').get(sha(token)).expires;
  const seen = (token) => db.prepare('SELECT last_seen FROM sessions WHERE token_hash = ?').get(sha(token)).last_seen;
  const idle = make(DAY, DAY);
  const e0 = expires(idle);
  ok(auth.session(req(idle), { slide: false }) && expires(idle) === e0 && seen(idle) === null, '#503 a check of an open stream or terminal extends nothing and is no activity');
  for (const url of ['/api/present', '/api/window-ticket', '/api/stream', '/api/status', '/api/local']) auth.session(req(idle, url));
  ok(expires(idle) === e0, '#503 the requests a page sends by itself extend nothing');
  ok(auth.session(req(idle, '/api/conversations')) && expires(idle) > e0 + 5 * DAY && seen(idle) > 0, '#503 a request of the user still extends the session (sliding 7 days)');
  const nearEnd = make(29 * DAY, 3600e3);
  auth.session(req(nearEnd));
  ok(expires(nearEnd) <= Date.now() + DAY && expires(nearEnd) > Date.now() + DAY - 60e3, '#503 never past 30 days after the login', new Date(expires(nearEnd)).toISOString());
  const old = make(30 * DAY + 60e3, 5 * DAY);
  ok(auth.session(req(old)) === null && auth.serviceWorkerMayPost(sha(old)) === false, '#503 older than 30 days: no session, whatever its expiry says');
  db.prepare('INSERT INTO windows (token_hash, session, created) VALUES (?, ?, ?)').run('w-old', sha(old), 1);
  auth.init();
  ok(!db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha(old)) && !db.prepare("SELECT 1 FROM windows WHERE token_hash = 'w-old'").get() && expires(idle), '#503 the cleanup removes it with its window keys and leaves the others');
}

// #760 a good login forgives the failures of its own account only. Each row: logins from one address in order (A = the account
// somebody guesses, B = their own, X = no such account; small letter = wrong password) → the answers.
{
  const web = Fastify(); auth.routes(web); await web.ready();
  setSetting('mfa_on', false); // a good login needs no passkey here
  const PASSWORD = { a: 'guessed-account', b: 'own-account-b' };
  for (const [k, pw] of Object.entries(PASSWORD)) db.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run(`rem-${k}`, await makeHash(pw), Date.now());
  const login = (c, addr) => web.inject({ method: 'POST', url: '/api/login', remoteAddress: addr, payload: { user: `rem-${c.toLowerCase()}`, password: c === c.toUpperCase() ? PASSWORD[c.toLowerCase()] : 'wrong' } });
  let n = 0;
  for (const [name, order, want] of [
    ['four guesses, an own login, two more', 'aaaaBaa', '401 401 401 401 200 401 429'],
    ['an own login after every guess', 'aBaBaBaBaBaB', '401 200 401 200 401 200 401 200 401 429 429 429'],
    ['own typing errors are forgiven', 'bbbbBbbbbB', '401 401 401 401 200 401 401 401 401 200'],
    ['a typing error of the own account between the guesses', 'aabaBaaa', '401 401 401 401 200 401 401 429'],
    ['guessing names that do not exist', 'xxxxBxx', '401 401 401 401 200 401 429'],
    ['the guess is right at last: its own failures are gone', 'aaaaAaaaaA', '401 401 401 401 200 401 401 401 401 200'],
  ]) {
    const addr = `127.0.2.${++n}`, got = [];
    for (const c of order) got.push((await login(c, addr)).statusCode);
    ok(got.join(' ') === want, `#760 ${name}`, got.join(' '));
  }
  db.prepare("UPDATE users SET disabled = 1 WHERE name = 'rem-a'").run();
  const off = [];
  for (const c of 'AAAABAA') off.push((await login(c, '127.0.2.99')).statusCode);
  ok(off.join(' ') === '401 401 401 401 200 401 429', '#760 the right password of a disabled account counts as a failure of that account', off.join(' '));
  setSetting('mfa_on', true);
  auth.attempts.clear();
  await web.close();
}

// #764 every way to enrol a passkey closes the enrolment window of that user, and only a passkey that was really stored does
{
  const { setting } = await import('../lib/db.js');
  const users = await import('../lib/users.js');
  const { until } = await import('./fixtures/harness.mjs');
  const passkeys = (id) => db.prepare('SELECT COUNT(*) n FROM passkeys WHERE user = ?').get(id).n;
  const taken = (token) => db.prepare('SELECT challenge FROM sessions WHERE token_hash = ?').get(sha(token))?.challenge === null;
  const sessionOf = (id, mfa) => {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(sha(token), id, Date.now(), Date.now() + 3600e3, '127.0.0.1', 'local', mfa ? 1 : 0, 'test');
    return token;
  };
  const other = Number(db.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run('win-other', 'x', Date.now()).lastInsertRowid);
  let n = 0;
  for (const [name, mfaOn, fullSession, junk] of [['a full session', true, true, false], ['a half-open session', true, false, false], ['a session with MFA off', false, false, false], ['a full session, answer refused', true, true, true], ['a half-open session, answer refused', true, false, true]]) {
    const id = Number(db.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run(`win-${++n}`, 'x', Date.now()).lastInsertRowid);
    setSetting('mfa_on', mfaOn);
    users.openEnroll(setting, setSetting, id, 5); users.openEnroll(setting, setSetting, other, 5);
    const token = sessionOf(id, fullSession);
    const o = await post('/api/passkey/enroll/options', token);
    const res = await post('/api/passkey/enroll/check', token, { answer: junk ? { id: 'junk', response: {} } : registration(newKey(), o.json().challenge), name: 'k' });
    ok(res.statusCode === (junk ? 400 : 200) && passkeys(id) === (junk ? 0 : 1) && (users.enrollUntil(setting, id) > 0) === junk, `#764 ${name}: the window is ${junk ? 'still open' : 'closed'}`, `${res.statusCode} ${users.enrollUntil(setting, id)}`);
    ok(users.enrollUntil(setting, other) > Date.now(), `#764 ${name}: the window of another user stays open`);
    setSetting('mfa_on', true);
    if (!junk) ok((await post('/api/passkey/enroll/options', sessionOf(id, false))).statusCode === 401, `#764 ${name}: the password alone enrols nothing any more`);
  }
  // Two sessions of the password step at the same moment: one passkey, the second finds the window closed.
  const id = Number(db.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run('win-two', 'x', Date.now()).lastInsertRowid);
  users.openEnroll(setting, setSetting, id, 5);
  const two = [sessionOf(id, false), sessionOf(id, false)];
  const answers = [];
  for (const t of two) answers.push({ t, answer: registration(newKey(), (await post('/api/passkey/enroll/options', t)).json().challenge) });
  const codes = (await Promise.all(answers.map(({ t, answer }) => post('/api/passkey/enroll/check', t, { answer, name: 'k' })))).map((x) => x.statusCode).sort();
  ok(codes.join() === '200,401' && passkeys(id) === 1, '#764 two enrolments at the same moment: one passkey', `${codes.join()} ${passkeys(id)}`);
  ok(await until(() => two.every((t) => taken(t) || !db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha(t))), 500), '#764 both challenges are spent');
}

// login: wrong password counts, block after 5, map entry exists
for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/login', payload: { user: 'tester', password: 'wrong' } });
r = await app.inject({ method: 'POST', url: '/api/login', payload: { user: 'tester', password: 'wrong' } });
ok(r.statusCode === 429 && auth.attempts.get('127.0.0.1')?.count === 5, 'five failed logins block the address (429)', `${r.statusCode}`);

await app.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0); // the cleanup timers are unref'd; exit explicitly like the other proof scripts
