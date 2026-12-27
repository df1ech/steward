// #84: answering a permission question from the push notification (Deny / Allow once).
// Which questions get the buttons (lib/agent/push-answer.js), which devices (session bound, no window lock:
// lib/auth.js serviceWorkerMayPost, lib/notifications.js), the route POST /api/permission/:id with via 'notification'
// (answered / already answered 409 / refused / unauthorised, the web client keeps its 404) and the service worker
// (public/sw.js in a vm with mocks: actions, fetch in waitUntil, 409, 401 and network errors are never silent).
// Usage: node bin/test-push-answer.mjs   (throwaway database and config; web-push and fetch are replaced, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { tempData, counter, makeUser, chatApp, sha256 } from './fixtures/harness.mjs';
const tmp = tempData('push-answer');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();

const { db, setSetting } = await import('../lib/db.js');
const { default: webpush } = await import('web-push');
const notifications = await import('../lib/notifications.js');
const auth = await import('../lib/auth.js');
const { answerable, notificationAnswerState, shownLine } = await import('../lib/agent/push-answer.js');
const { permissions } = await import('../lib/agent/state.js');
const { answerLabels } = await import('../lib/push-labels.js');
const { app, agent } = await chatApp();

const [admin, bob] = [['boss', 'admin'], ['bob', 'user']].map(([name, role]) => makeUser(db, name, role));
const chat = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
const setLevel = (level) => db.prepare('UPDATE conversations SET level = ? WHERE id = ?').run(level, chat);

// ---------- which questions ----------
const read = { tool: 'Read', input: { file_path: '/etc/hostname' } };
ok(answerable(chat, read), 'a read-only question gets the buttons');
ok(answerable(chat, { tool: 'Bash', input: { command: 'ls -l /etc' } }), 'a read-only Bash command gets the buttons');
ok(!answerable(chat, { tool: 'Bash', input: { command: 'rm -rf /srv/x' } }), 'a command that changes something: no buttons');
ok(!answerable(chat, { tool: 'Bash', input: { command: 'cat /etc/hostname > /tmp/x' } }), 'a redirection to a file: no buttons');
ok(!answerable(chat, { tool: 'Write', input: { file_path: '/tmp/x', content: 'y' } }), 'writing a file: no buttons');
ok(!answerable(chat, { tool: 'AskUserQuestion', input: {} }), 'a question of Claude (needs answers): no buttons');
ok(!answerable(chat, { tool: 'ExitPlanMode', input: {} }), 'a plan (its answer is a level): no buttons');
ok(!answerable(chat, { ...read, uncertain: true }), 'an uncertain target machine: no buttons');
ok(!answerable(chat, read, { fallback: { kind: 'copy' } }), 'a rollback point on offer: no buttons');
ok(!answerable(chat, read, { askOnce: true }), 'a tool that asks once per chat (the answer is remembered): no buttons');
setLevel('all');
ok(!answerable(chat, read), 'a chat on Everything free: never buttons');
setLevel('ask');
ok(!answerable(chat, null), 'no request: no buttons');
// #313: buttons only when the notification shows the whole action, and it shows the command, not its description.
const bash = (command, description) => ({ tool: 'Bash', machine: 'example.lan', input: { command, ...(description ? { description } : {}) } });
const key = bash('cat /home/x/.ssh/id_ed25519', 'List the files in the project folder');
ok(answerable(chat, key) && shownLine(key) === '[example.lan] cat /home/x/.ssh/id_ed25519', 'the line is the command itself, never the description', String(shownLine(key)));
ok(shownLine({ tool: 'Read', machine: 'example.lan', input: { file_path: '/etc/hostname' } }) === '[example.lan] read file: /etc/hostname', 'a Read shows its whole path');
for (const [what, request] of /** @type {[string, any][]} */ ([
  ['a command that does not fit', bash(`cat /tmp/${'a'.repeat(200)} /home/x/.claude/.credentials.json`)],
  ['a command of two lines', bash('ls /tmp\ncat /etc/shadow')],
  ['a command with a character that turns the text around', bash('cat /tmp/\u202etxt.a')],
  ['a command with a secret in it', bash('grep token=abcdef0123456789 /etc/hosts')], // gitleaks:allow (made-up value)
  ['a Grep (its path is not in the text)', { tool: 'Grep', machine: 'example.lan', input: { pattern: 'x', path: '/run/credentials' } }],
])) ok(!answerable(chat, request) && shownLine(request) === null, `${what}: no buttons`);

// ---------- which devices ----------
const sessionOf = (u) => sha256(u.token);
ok(auth.serviceWorkerMayPost(sessionOf(admin)), 'a full session without window lock may post from the service worker');
ok(!auth.serviceWorkerMayPost(null) && !auth.serviceWorkerMayPost('unknown'), 'no or an unknown session: no');
const old = makeUser(db, 'old', 'admin');
db.prepare('UPDATE sessions SET expires = ? WHERE token_hash = ?').run(Date.now() - 1, sessionOf(old));
ok(!auth.serviceWorkerMayPost(sessionOf(old)), 'an expired session: no');
const half = makeUser(db, 'half', 'admin');
db.prepare('UPDATE sessions SET mfa = 0 WHERE token_hash = ?').run(sessionOf(half));
ok(!auth.serviceWorkerMayPost(sessionOf(half)), 'a half session (no passkey yet): no');
const locked = makeUser(db, 'locked', 'admin');
db.prepare('INSERT INTO passkeys (id, user, public_key, counter, created) VALUES (?, ?, ?, 0, ?)').run(crypto.randomUUID(), locked.id, Buffer.from('k'), Date.now());
setSetting('passkey_per_window', 'everywhere');
ok(!auth.serviceWorkerMayPost(sessionOf(locked)), 'window lock (passkey per window) applies: no buttons, the lock is never bypassed');
setSetting('passkey_per_window', 'off');
ok(auth.serviceWorkerMayPost(sessionOf(locked)), 'window lock off: the same session may post');
setSetting('passkey_per_window', 'everywhere');

// The push itself: web-push replaced; one device per kind of session.
/** @type {{ endpoint: string, data: any }[]} */
let pushed = [];
webpush.sendNotification = async (sub, data) => { pushed.push({ endpoint: sub.endpoint, data: JSON.parse(data) }); return {}; };
notifications.publicKey(); // makes the VAPID pair first: a new pair drops every subscription
const ab = (n) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/dev-${n}`, keys: { p256dh: 'p', auth: 'a' } });
notifications.subscribe(ab('free'), 'free phone', sessionOf(admin));
notifications.subscribe(ab('lockeddev'), 'locked laptop', sessionOf(locked));
notifications.subscribe(ab('none'), 'old device');
const byDevice = () => Object.fromEntries(pushed.map((p) => [p.endpoint.split('dev-')[1], p.data]));
await notifications.report('permission', { title: 'Permission needed: x', text: 'Read', conversation: chat, always: true, answer: 'q-1' });
const got = byDevice();
ok(got.free?.answer?.id === 'q-1' && got.free.answer.allow && got.free.answer.deny, 'device of a session that may post: question id and button labels', JSON.stringify(got.free?.answer));
ok(got.lockeddev && !got.lockeddev.answer, 'device of a session with window lock: no buttons');
ok(got.none && !got.none.answer, 'device without a known session: no buttons');
ok(!JSON.stringify(got).includes(sessionOf(admin)), 'the session hash never goes into the push');
pushed = [];
await notifications.report('done', { title: 'Done', conversation: chat, always: true, answer: 'q-1' });
ok(pushed.length === 3 && pushed.every((p) => !p.data.answer), 'only a permission notification carries buttons');
pushed = [];
await notifications.report('permission', { title: 'Permission needed: x', conversation: chat, always: true });
ok(pushed.every((p) => !p.data.answer), 'a question without the flag: no buttons on any device');
notifications.bindSession(ab('none').endpoint, sessionOf(admin));
pushed = [];
await notifications.report('permission', { title: 'p', conversation: chat, always: true, answer: 'q-2' });
ok(byDevice().none?.answer?.id === 'q-2', 'after a page bound the device to its session it gets the buttons');
notifications.renew(ab('free').endpoint, ab('free2'));
ok(db.prepare('SELECT session FROM push_subscriptions WHERE endpoint = ?').get(ab('free2').endpoint)?.session === sessionOf(admin), 'a renewed subscription keeps its session');
ok(answerLabels('nl').allow === 'Eenmalig toestaan' && answerLabels('en').allow === 'Allow once', 'labels follow the interface language');

// ---------- the route ----------
function call(who, url, body) {
  const headers = { 'content-type': 'application/json', ...(who ? { cookie: who.cookie } : {}) };
  return app.inject({ method: 'POST', url, headers, payload: body });
}
/** @param {{ pushAnswer?: boolean, tool?: string, input?: object }} [o] @returns {{ id: string, verdict: () => any }} */
function question({ pushAnswer = true, tool = 'Read', input = /** @type {object} */ (read.input) } = {}) {
  const id = crypto.randomUUID();
  let verdict = null;
  permissions.set(id, { conversation: chat, resolve: (v) => { verdict = v; }, request: { id, conversation: chat, tool, input, machine: 'steward', caption: `${tool} test`, time: Date.now() }, fallback: null, pushAnswer });
  return { id, verdict: () => verdict };
}
const via = (allow, extra = {}) => ({ allow, via: 'notification', ...extra });

let q = question();
let r = await call(admin, `/api/permission/${q.id}`, via(true, { rule: 'fixed', reason: 'x' }));
ok(r.statusCode === 200 && q.verdict()?.behavior === 'allow', 'Allow once from the notification: 200 and the action is allowed', `${r.statusCode} ${r.body}`);
ok(!permissions.has(q.id), 'the question is gone after the answer');
const audit = db.prepare("SELECT text, details FROM events WHERE kind = 'permission' ORDER BY id DESC LIMIT 1").get();
const details = JSON.parse(audit?.details || '{}');
ok(details.user === 'boss' && details.allow === true && details.rule === null, 'the usual audit event: who, allowed, no rule (a rule in the body is ignored)', audit?.text);
r = await call(admin, `/api/permission/${q.id}`, via(true));
ok(r.statusCode === 409, 'the same question again from the notification: 409 already answered', `${r.statusCode} ${r.body}`);
r = await call(admin, `/api/permission/${q.id}`, { allow: true });
ok(r.statusCode === 404, 'the web client keeps its 404 for a question that no longer exists', String(r.statusCode));
r = await call(admin, `/api/permission/${crypto.randomUUID()}`, via(false));
ok(r.statusCode === 409, 'an unknown question from the notification: 409', String(r.statusCode));

q = question();
r = await call(admin, `/api/permission/${q.id}`, via(false));
ok(r.statusCode === 200 && q.verdict()?.behavior === 'deny', 'Deny from the notification: 200 and the action is refused');

q = question();
r = await call(null, `/api/permission/${q.id}`, via(true));
ok(r.statusCode === 401 && permissions.has(q.id) && !q.verdict(), 'without a login: 401, the question stays open');
r = await call(bob, `/api/permission/${q.id}`, via(true));
ok(r.statusCode >= 400 && permissions.has(q.id) && !q.verdict(), 'another user (not the owner): refused, the question stays open', String(r.statusCode));
r = await call(admin, `/api/permission/${q.id}`, { allow: 'yes', via: 'notification' });
ok(r.statusCode === 400 && permissions.has(q.id), 'allow that is not a boolean: 400, still open');
setLevel('all');
r = await call(admin, `/api/permission/${q.id}`, via(true));
ok(r.statusCode === 403 && permissions.has(q.id), 'the chat went to Everything free: 403, answer in Steward itself');
setLevel('ask');
ok(notificationAnswerState(q.id) === 'open', 'state of an open question with buttons: open');
permissions.delete(q.id);

q = question({ pushAnswer: false, tool: 'Bash', input: { command: 'rm -rf /srv/x' } });
r = await call(admin, `/api/permission/${q.id}`, via(true));
ok(r.statusCode === 403 && permissions.has(q.id) && !q.verdict(), 'a question offered without buttons cannot be answered from a notification: 403', String(r.statusCode));
permissions.delete(q.id);

// ---------- the service worker ----------
const src = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
/** @param {{ fetchResult?: unknown }} [o] */
function worker({ fetchResult = undefined } = {}) {
  const listeners = {}, shown = [], fetches = [], opened = [], focused = [];
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    location: { origin: 'https://steward.test' },
    navigator: {},
    clients: { matchAll: async () => [], openWindow: async (url) => { opened.push(url); }, claim: async () => {} },
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); }, getNotifications: async () => [] },
  };
  const fetch = async (url, init) => { fetches.push({ url, init }); if (fetchResult instanceof Error) throw fetchResult; return fetchResult; };
  vm.runInNewContext(src, { self, caches: {}, fetch, URL, Response: { error: () => null }, console, JSON, encodeURIComponent });
  const fire = async (type, event) => { let p = null; listeners[type]({ ...event, waitUntil: (x) => { p = x; } }); await p; return p !== null; };
  return { fire, shown, fetches, opened, focused, self };
}
const labels = answerLabels('nl');
const permissionPush = (answer) => ({ data: { json: () => ({ kind: 'permission', title: 'Permission needed', text: 'Read', tag: `permission-${chat}`, conversation: chat, ...(answer ? { answer } : {}) }) } });
{
  const w = worker();
  await w.fire('push', permissionPush({ id: 'q-9', ...labels }));
  const o = w.shown[0]?.options;
  ok(o?.actions?.map((a) => a.action).join() === 'deny,allow' && o.actions[1].title === 'Eenmalig toestaan', 'push with a question id: buttons Deny and Allow once', JSON.stringify(o?.actions));
  ok(!JSON.stringify(o?.actions).match(/always|altijd/i), 'never an "always allow" button');
  ok(o?.data?.answer?.id === 'q-9' && o.requireInteraction === true, 'the question id goes into the notification data');
  await w.fire('push', permissionPush(null));
  ok(!w.shown[1]?.options?.actions, 'push without a question id: no buttons (tap opens the app)');
  await w.fire('push', { data: { json: () => ({ kind: 'done', title: 'Done', conversation: chat, answer: { id: 'q-9' } }) } });
  ok(!w.shown[2]?.options?.actions, 'no buttons on another kind of notification');
}
const clickEvent = (action, answer = { id: 'q/9', ...labels }) => ({ action, notification: { close() { this.closed = true; }, data: { url: `/#g=${chat}`, conversation: chat, kind: 'permission', answer, tag: `permission-${chat}` } } });
{
  const w = worker({ fetchResult: { ok: true, status: 200 } });
  const waited = await w.fire('notificationclick', clickEvent('allow'));
  const f = w.fetches[0];
  ok(waited && f?.url === '/api/permission/q%2F9' && f.init.method === 'POST', 'Allow: POST to the permission route inside waitUntil', f?.url);
  ok(f?.init.credentials === 'same-origin', 'credentials same-origin are given explicitly');
  ok(JSON.stringify(JSON.parse(f?.init.body || '{}')) === JSON.stringify({ allow: true, via: 'notification' }), 'body: allow true, via notification, no rule', f?.init.body);
  ok(w.shown[0]?.options?.body === labels.allowed && w.shown[0].options.silent === true && !w.opened.length, 'success: a quiet "allowed" note, the app is not opened');
}
{
  const w = worker({ fetchResult: { ok: true, status: 200 } });
  await w.fire('notificationclick', clickEvent('deny'));
  ok(JSON.parse(w.fetches[0]?.init.body || '{}').allow === false && w.shown[0]?.options?.body === labels.denied, 'Deny: allow false, "denied" note');
}
{
  const w = worker({ fetchResult: { ok: false, status: 409 } });
  await w.fire('notificationclick', clickEvent('allow'));
  ok(w.shown[0]?.options?.body === labels.gone && !w.opened.length, '409: "already answered" note');
}
for (const [what, result] of [['401 (logged out or locked)', { ok: false, status: 401 }], ['403 (refused)', { ok: false, status: 403 }], ['network error', new Error('offline')]]) {
  const w = worker({ fetchResult: result });
  await w.fire('notificationclick', clickEvent('allow'));
  ok(w.shown[0]?.options?.body === labels.failed && w.opened[0] === `/#g=${chat}`, `${what}: never silent, a visible note and the app opens at the question`, JSON.stringify(w.opened));
}
{
  const w = worker({ fetchResult: { ok: true, status: 200 } });
  await w.fire('notificationclick', clickEvent(''));
  ok(!w.fetches.length && w.opened[0] === `/#g=${chat}`, 'a tap on the notification itself (no action): opens the app, answers nothing');
  const w2 = worker({ fetchResult: { ok: true, status: 200 } });
  await w2.fire('notificationclick', clickEvent('allow', null));
  ok(!w2.fetches.length && w2.opened.length === 1, 'an action without a question id: opens the app, answers nothing');
}

// #451: the window with the conversation wins, then a chat page; a refused navigation opens a new window. #610: badge.
{
  const chatUrl = `/#g=${chat}`;
  const windowAt = (w, path, { refuse = false } = {}) => ({
    url: `https://steward.test${path}`, focus: async () => { w.focused.push(path); },
    navigate: async (url) => { if (refuse) throw new Error('refused'); w.focused.push(`${path} to ${url}`); },
  });
  const tap = async (w, list) => { w.self.clients.matchAll = async () => list; await w.fire('notificationclick', clickEvent('')); };
  let w = worker();
  await tap(w, [windowAt(w, '/memory#notes.md'), windowAt(w, chatUrl)]);
  ok(w.focused.join() === chatUrl && !w.opened.length, 'the window that shows the chat is chosen, without navigating', w.focused.join());
  w = worker();
  await tap(w, [windowAt(w, '/settings')]);
  ok(!w.focused.length && w.opened[0] === chatUrl, 'no chat window: a new one, the settings page stays as it is', w.focused.join());
  w = worker();
  await tap(w, [windowAt(w, '/#g=other', { refuse: true })]);
  ok(w.opened[0] === chatUrl, 'navigation refused: a new window at the chat', w.opened.join());
  w = worker({ fetchResult: { ok: true, status: 200 } });
  let count = null;
  w.self.navigator = { setAppBadge: async (n) => { count = n; }, clearAppBadge: async () => { count = 0; } };
  w.self.registration.getNotifications = async () => [{ data: { kind: 'answer' } }];
  await w.fire('notificationclick', clickEvent('allow'));
  ok(count === 0, 'the "Allowed" follow-up does not count on the app icon', String(count));
}

await app.close();
fs.rmSync(tmp, { recursive: true, force: true });
done();
