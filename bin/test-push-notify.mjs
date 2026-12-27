// Notifications (#85-#88): presence on real input and holding a push (lib/push-presence.js), push hygiene in
// lib/notifications.js (Topic, failures per device, "resolved" pushes, renewed subscriptions), the generic channels
// (lib/push-channels.js: address policy, presets, signature, retries, no secrets in logs, off by default), unseen markers
// (lib/chat-seen.js) and their routes (lib/notify-routes.js: owner check, admin only, closing on answer).
// Usage: node bin/test-push-notify.mjs   (throwaway database and config; web-push and fetch are replaced, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';
const tmp = tempData('push-notify');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();

const presence = await import('../lib/push-presence.js');
const { db, setSetting } = await import('../lib/db.js');
const { default: webpush } = await import('web-push');
const notifications = await import('../lib/notifications.js');
const channels = await import('../lib/push-channels.js');
const seen = await import('../lib/chat-seen.js');
const { loadConfig } = await import('../lib/config.js');
const { emit } = await import('../lib/agent/events.js');
const { permissions } = await import('../lib/agent/state.js');

// ---------- #85 presence ----------
const T = 1_000_000_000;
presence.resetPresence();
presence.setPresent('old-tab', { visible: true }, T); // a page of the old version, or a forgotten tab: no input known
ok(presence.someoneLooks(T), 'a visible page still counts as "a window is open"');
ok(!presence.looksAt('c1', T) && !presence.looksAt(null, T), 'a visible page without input does not count as looking');
presence.setPresent('desk', { visible: true, idleMs: 5000, conversation: 'c1' }, T);
ok(presence.looksAt('c1', T), 'visible + input 5 s ago + shows c1: looking at c1');
ok(!presence.looksAt('c2', T), 'not looking at another chat');
ok(presence.looksAt(null, T), 'without a chat: someone is actively using a page');
ok(!presence.looksAt('c1', T + presence.ACTIVE_MS), 'input older than ACTIVE_MS no longer counts');
presence.setPresent('desk', { visible: false, idleMs: 0, conversation: 'c1' }, T);
ok(!presence.looksAt('c1', T), 'a hidden page never counts');
presence.setPresent('desk', { visible: true, idleMs: -5, conversation: 'c1' }, T);
ok(!presence.looksAt('c1', T), 'a negative idle time is ignored');
presence.setPresent('desk', { visible: true, idleMs: 0, conversation: '../x y' }, T);
ok(!presence.looksAt('../x y', T), 'an invalid chat id is not stored');
ok(!presence.someoneLooks(T + presence.PRESENT_MS + 1), 'pages expire without a report');

// hold(): a fake clock and timer.
function fakeTimers(start) {
  const q = [];
  const c = { now: start, clock: () => c.now, later: (fn, ms) => q.push({ fn, at: c.now + ms }), step() { const x = q.shift(); if (!x) return false; c.now = x.at; x.fn(); return true; }, get waiting() { return q.length; } };
  return c;
}
presence.resetPresence();
{
  const f = fakeTimers(T); let sent = 0;
  ok(presence.hold(() => sent++, { conversation: 'c1', clock: f.clock, later: f.later }) === 'sent' && sent === 1, 'nobody looking: sent at once');
}
// A push held while someone looks at c1; r.sent counts deliveries.
const LOOK = { visible: true, idleMs: 0, conversation: 'c1' };
function heldPush(extra = {}) {
  const f = fakeTimers(T), r = { sent: 0 };
  presence.setPresent('p', LOOK, T);
  const how = presence.hold(() => { r.sent++; }, { conversation: 'c1', clock: f.clock, later: f.later, ...extra });
  return { f, r, how };
}
{
  let open = true;
  const { f, r, how } = heldPush({ stillOpen: () => open });
  ok(how === 'held' && r.sent === 0, 'looking at that chat: held');
  open = false; f.step();
  ok(r.sent === 0 && f.waiting === 0, 'dealt with during the hold: dropped');
}
{
  const { f, r } = heldPush();
  presence.setPresent('p', LOOK, T + presence.HOLD_MS); // still typing in c1
  f.step();
  ok(r.sent === 0 && f.waiting === 1, 'still looking after HOLD_MS: held again');
  let guard = 0;
  while (f.waiting && guard++ < 10) { presence.setPresent('p', LOOK, f.now); f.step(); }
  ok(r.sent === 1 && f.now - T <= presence.MAX_HOLD_MS, 'still open after MAX_HOLD_MS: sent anyway', `${f.now - T}`);
}
{
  const { f, r } = heldPush();
  f.step(); // no new input: the page went idle
  ok(r.sent === 1, 'the user walked away and it is still open: sent');
}

// ---------- #85/#86 via report(): web-push replaced ----------
const calls = [];
let failWith = null;
webpush.sendNotification = async (sub, data, opts) => {
  if (failWith) { const e = failWith; throw e; }
  calls.push({ endpoint: sub.endpoint, data: JSON.parse(data), opts });
  return { statusCode: 201 };
};
const keys = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' }; // gitleaks:allow (made-up value)
const EP = 'https://fcm.googleapis.com/fcm/send/device-one';
notifications.publicKey(); // like Settings: the key pair exists before a device subscribes
notifications.subscribe({ endpoint: EP, keys }, 'phone');
setSetting('notifications', 'absent');
presence.resetPresence();
notifications.setPresent('forgotten', true); // old page format: visible, nothing else
await notifications.report('done', { title: 'Done: a', text: 'answer', conversation: 'chat-a' });
ok(calls.length === 1, 'a forgotten visible tab no longer swallows the push (#85)', String(calls.length));
notifications.setPresent('active', true, { idleMs: 0, conversation: 'chat-a' });
calls.length = 0;
await notifications.report('done', { title: 'Done: a', text: 'answer', conversation: 'chat-a' });
ok(calls.length === 0, 'someone typing in that very chat: the push is held');
await notifications.report('done', { title: 'Done: b', text: 'answer', conversation: 'chat-b' });
ok(calls.length === 1 && calls[0].data.conversation === 'chat-b', 'a push for another chat is sent');
presence.resetPresence();

// Topic (#86): stable per tag, different per chat, no chat id in it, at most 32 base64url characters.
const topicB = calls[0].opts.topic;
ok(/^[A-Za-z0-9_-]{1,32}$/.test(topicB) && !topicB.includes('chat-b'), 'Topic: 32 base64url characters without the chat id', topicB);
ok(topicB === notifications.topicOf('done-chat-b') && topicB !== notifications.topicOf('done-chat-a'), 'Topic: the same for the same tag, different per chat');
calls.length = 0;
await notifications.report('test', { title: 'Steward', text: 'x', always: true });
ok(calls.length === 1 && !calls[0].opts.topic, 'a test push has no Topic');

// "resolved" (#86): only for a tag that was sent, once, with the same Topic.
calls.length = 0;
await notifications.report('permission', { title: 'Permission needed: a', text: '[pve] ls', conversation: 'chat-a', urgent: true });
const permTopic = calls[0]?.opts.topic;
calls.length = 0;
ok(await notifications.resolved('permission', 'chat-a') === 1 && calls[0]?.data.kind === 'resolved' && calls[0].data.tag === 'permission-chat-a' && calls[0].opts.topic === permTopic, 'resolved: same tag and Topic as the permission push');
calls.length = 0;
ok(await notifications.resolved('permission', 'chat-a') === 0 && calls.length === 0, 'resolved twice: nothing more is sent');
ok(await notifications.resolved('plan', 'never-sent') === 0, 'resolved for a tag that was never sent: nothing');

// #827: answered before a slow push service was done: "resolved" still follows the notification.
{
  const normal = webpush.sendNotification;
  /** @type {[string, number][]} */
  const slows = [['permission', 1], ['plan', 1], ['permission', 3]];
  for (const [kind, slow] of slows) {
    calls.length = 0;
    webpush.sendNotification = async (...a) => { await new Promise((r) => setTimeout(r, a[1].includes('"resolved"') ? 0 : 200)); return normal(...a); };
    const sends = Array.from({ length: slow }, () => notifications.report(kind, { title: 'q', text: 't', conversation: `chat-slow-${kind}-${slow}`, urgent: true }));
    const n = await notifications.resolved(kind, `chat-slow-${kind}-${slow}`);
    await Promise.all(sends);
    ok(n === 1 && calls.length === slow + 1 && calls.at(-1).data.kind === 'resolved', `#827 ${kind}, ${slow} on the way: the close push comes after them`, `${n} ${calls.map((c) => c.data.kind)}`);
  }
  webpush.sendNotification = normal;
}

// The hook on 'permission-gone' (lib/notify-routes.js): only when no other question of that chat is open.
const routesMod = await import('../lib/notify-routes.js');
routesMod.startPushHygiene();
await notifications.report('permission', { title: 'p', text: 't', conversation: 'chat-h', urgent: true });
permissions.set('other-q', { conversation: 'chat-h', request: { id: 'other-q' } });
calls.length = 0;
emit('permission-gone', { conversation: 'chat-h', id: 'q1' });
await new Promise((r) => setTimeout(r, 20));
ok(calls.length === 0, 'another question of the chat still open: the notification stays');
permissions.delete('other-q');
emit('permission-gone', { conversation: 'chat-h', id: 'other-q' });
await new Promise((r) => setTimeout(r, 20));
ok(calls.length === 1 && calls[0].data.kind === 'resolved', 'last question gone: a resolved push closes it');

// A held push whose stillOpen() turned false before sending is not sent.
calls.length = 0;
await notifications.report('permission', { title: 'p', text: 't', conversation: 'chat-x', urgent: true, stillOpen: () => false });
ok(calls.length === 0, 'stillOpen() false right before sending: not sent');

// Failures per device (#86).
failWith = Object.assign(new Error('boom'), { statusCode: 500, body: 'server sad' });
await notifications.report('error', { title: 'e', text: 't', conversation: 'chat-e', urgent: true });
const dev = notifications.subscriptions().find((d) => d.endpoint === EP);
ok(dev?.last_failure === '500 server sad' && dev.last_failure_at > 0, 'a failed delivery is stored on the device', JSON.stringify(dev));
failWith = Object.assign(new Error('gone'), { statusCode: 410 });
await notifications.report('error', { title: 'e', text: 't', conversation: 'chat-e', urgent: true });
ok(!notifications.subscriptions().some((d) => d.endpoint === EP), '410: the subscription is removed');
failWith = null;

// Renewed subscription (pushsubscriptionchange).
notifications.subscribe({ endpoint: EP, keys }, 'phone (1-1-2027)');
const EP2 = 'https://fcm.googleapis.com/fcm/send/device-two';
notifications.renew(EP, { endpoint: EP2, keys });
const after = notifications.subscriptions();
ok(after.length === 1 && after[0].endpoint === EP2 && after[0].name === 'phone (1-1-2027)', 'renew: new endpoint replaces the old one and keeps the name', JSON.stringify(after.map((d) => d.name)));
let refused = false;
try { notifications.renew(EP2, { endpoint: 'https://evil.example/push', keys }); } catch { refused = true; }
ok(refused && notifications.subscriptions().some((d) => d.endpoint === EP2), 'renew to an unknown push service is refused and the old one stays');

// ---------- #87 channels ----------
const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-push-cfg-'));
fs.writeFileSync(path.join(cfgDir, 'steward.toml'), '[notify.channels.phone]\npreset = "ntfy"\nurl = "https://ntfy.example.lan/steward"\n');
const loaded = loadConfig({ dir: cfgDir, env: {} });
const ph = loaded.config.notify.channels.phone;
ok(ph && ph.enabled === false && ph.kinds.join() === 'permission,plan,error' && ph.include_title === false, 'a channel is off by default and gets no title', JSON.stringify(ph));
ok(!loaded.problems.some((p) => p.key.startsWith('notify.channels')), 'a channel table passes the schema');
fs.writeFileSync(path.join(cfgDir, 'steward.toml'), '[notify.channels.phone]\npreset = "pigeon"\ntoken = "abc"\n');
const bad = loadConfig({ dir: cfgDir, env: {} }).problems.filter((p) => p.key.startsWith('notify.channels'));
ok(bad.some((p) => p.key === 'notify.channels.phone.preset') && bad.some((p) => p.key === 'notify.channels.phone.token'), 'unknown preset and a token key in the config are refused', JSON.stringify(bad.map((p) => p.key)));
ok(Object.keys(loadConfig({ env: {} }).config.notify.channels).length === 0, 'the fixture config has no channels');

const lookupTo = (...ips) => async () => ips.map((address) => ({ address }));
const refusedAddress = async (url, opts = {}) => { try { await channels.checkAddress(url, { lookup: lookupTo('192.0.2.10'), ...opts }); return false; } catch { return true; } };
ok(await refusedAddress('https://169.254.169.254/latest'), 'metadata address refused');
ok(await refusedAddress('https://[fe80::1]/x'), 'IPv6 link-local refused');
ok(await refusedAddress('https://[::ffff:169.254.1.1]/x'), 'IPv4-mapped link-local refused');
ok(await refusedAddress('https://ntfy.example/x', { lookup: lookupTo('192.0.2.10', '169.254.169.254') }), 'a host name that resolves to the metadata address is refused');
ok(await refusedAddress('http://ntfy.example/x'), 'http:// refused without allow_insecure');
ok(!(await refusedAddress('http://ntfy.example/x', { allowInsecure: true })), 'http:// allowed with allow_insecure');
ok(await refusedAddress('https://user:pw@ntfy.example/x'), 'user:password in the URL refused');
// A LAN address built at run time (the site-data check keeps literal private addresses out of the code).
const lan = ['10', '0', '0', '5'].join('.');
ok(!(await refusedAddress(`https://${lan}/x`)) && !(await refusedAddress('https://127.0.0.1:8080/x')), 'LAN and loopback allowed (self-hosted ntfy/Gotify)');

const credDir = path.join(tmp, 'creds');
fs.mkdirSync(credDir);
process.env.CREDENTIALS_DIRECTORY = credDir;
const CRED_VALUE = `tok-${crypto.randomBytes(8).toString('hex')}`;
fs.writeFileSync(path.join(credDir, 'chan-cred'), `${CRED_VALUE}\n`);
const info = { title: 'Permission needed: private project', conversation: 'chat-a', machine: 'pfsense', urgent: true };
const ntfy = channels.buildRequest({ preset: 'ntfy', url: 'https://ntfy.example/s' }, 'permission', info, CRED_VALUE);
ok(ntfy.init.headers.Title === 'Steward: Permission needed' && ntfy.init.body === '[pfsense]' && ntfy.init.headers.Authorization === `Bearer ${CRED_VALUE}` && ntfy.init.headers.Priority === 'high', 'ntfy: fixed title, machine name, bearer token, priority', JSON.stringify(ntfy.init));
ok(!JSON.stringify(ntfy).includes('private project'), 'ntfy: no chat title without include_title');
ok(channels.buildRequest({ preset: 'ntfy', url: 'https://n/s', include_title: true }, 'permission', info, null).init.body.includes('private project'), 'include_title = true: the title comes along');
const tg = channels.buildRequest({ preset: 'telegram', chat_id: '42' }, 'done', info, CRED_VALUE);
ok(tg.url === `https://api.telegram.org/bot${CRED_VALUE}/sendMessage` && JSON.parse(tg.init.body).chat_id === '42', 'telegram: bot token in the path, chat_id in the body');
const gf = channels.buildRequest({ preset: 'gotify', url: 'https://g.example' }, 'error', info, CRED_VALUE);
ok(gf.url === 'https://g.example/message' && gf.init.headers['X-Gotify-Key'] === CRED_VALUE, 'gotify: /message with X-Gotify-Key');
const wh = channels.buildRequest({ preset: 'json-webhook', url: 'https://hook.example/in' }, 'plan', info, 'whsec_' + Buffer.from('k3y').toString('base64'), T);
const h = wh.init.headers;
const expect = `v1,${crypto.createHmac('sha256', Buffer.from('k3y')).update(`${h['webhook-id']}.${h['webhook-timestamp']}.${wh.init.body}`).digest('base64')}`;
ok(h['webhook-signature'] === expect && JSON.parse(wh.init.body).type === 'steward.plan', 'json-webhook: Standard Webhooks signature verifies');
ok(!wh.init.body.includes('private project') && JSON.parse(wh.init.body).data.machine === 'pfsense', 'json-webhook: machine name, no title');

const fetches = [];
const fakeFetch = (statuses) => async (url, init) => { fetches.push({ url, init }); const s = statuses.shift() ?? 200; return { status: s }; };
const waits = [];
const opts = (statuses) => ({ fetchImpl: fakeFetch(statuses), lookup: lookupTo('192.0.2.10'), wait: async (ms) => { waits.push(ms); } });
channels.resetChannelState();
const tgCh = { enabled: true, preset: 'telegram', chat_id: '42', credential: 'chan-cred', kinds: ['permission'] };
let r = await channels.sendChannel('tg', tgCh, 'permission', info, opts([500, 502, 200]));
ok(r.ok && fetches.length === 3 && waits.join() === channels.RETRY_MS.join(), '5xx: retried with back-off, then delivered', `${fetches.length} ${waits}`);
ok(fetches.every((f) => f.init.redirect === 'manual'), 'redirects are never followed');
fetches.length = 0; waits.length = 0;
r = await channels.sendChannel('tg', tgCh, 'permission', info, opts([400]));
ok(!r.ok && r.reason === 'HTTP 400' && fetches.length === 1, '4xx: no retry, reason is only the status');
fetches.length = 0;
r = await channels.sendChannel('tg', tgCh, 'permission', info, opts([302]));
ok(!r.ok && r.reason === 'HTTP 302' && fetches.length === 1, 'a redirect counts as failure');
fetches.length = 0;
r = await channels.sendChannel('tg', tgCh, 'permission', info, { ...opts([]), fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }, retries: [] });
ok(!r.ok && r.reason === 'ECONNREFUSED', 'network failure: only the error code');
{ // #568: a DNS failure is retried
  let lookups = 0;
  fetches.length = 0; waits.length = 0;
  const flaky = async () => { if (++lookups === 1) throw Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }); return [{ address: '192.0.2.10' }]; };
  const got = await channels.sendChannel('tg', tgCh, 'permission', info, { ...opts([200]), lookup: flaky });
  ok(got.ok && lookups === 2 && fetches.length === 1 && waits.length === 1, '#568: a name that does not resolve once is tried again', `${lookups} ${fetches.length} ${got.reason || ''}`);
}
const logged = db.prepare("SELECT text FROM events WHERE text LIKE 'Notification channel%'").all().map((e) => e.text).join('\n');
ok(logged.length > 0 && !logged.includes(CRED_VALUE) && !logged.includes('api.telegram.org'), 'the event log has the failure but never the token or the URL', logged.slice(0, 200));
const view = JSON.stringify(channels.overview([['tg', tgCh]]));
ok(!view.includes(CRED_VALUE) && view.includes('ECONNREFUSED'), 'Settings overview: last error, no secret');
ok((await channels.sendChannel('nocred', { enabled: true, preset: 'gotify', url: 'https://g.example', credential: 'missing-one' }, 'error', info, opts([]))).reason === 'credential missing', 'gotify without its credential: not sent, "credential missing"');

// #246: the request connects to the address that passed the check; a second DNS answer (rebinding) is never used.
{
  const got = [];
  const srv = http.createServer((q, res) => { let body = ''; q.on('data', (d) => { body += d; }); q.on('end', () => { got.push({ host: q.headers.host, method: q.method, body }); res.end('ok'); }); });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (srv.address()).port;
  let asked = 0;
  const rebinding = async () => (++asked === 1 ? [{ address: '127.0.0.1' }] : [{ address: '169.254.169.254' }]);
  const ch = { enabled: true, preset: 'ntfy', url: `http://rebind.test:${port}/topic`, allow_insecure: true, kinds: ['error'] };
  const res = await channels.sendChannel('rebind', ch, 'error', info, { lookup: rebinding, retries: [] });
  ok(res.ok && got.length === 1 && got[0].host === `rebind.test:${port}` && got[0].method === 'POST' && got[0].body === '[pfsense]', '#246 the default transport connects to the checked address, with the host name of the URL', JSON.stringify({ res, got }));
  ok(asked === 1, '#246 the host name is resolved once (the check); the connection does not resolve again', `${asked} lookups`);
  const first = [];
  await channels.sendChannel('tg', tgCh, 'permission', info, { ...opts([]), fetchImpl: async (_url, init) => { first.push(await new Promise((r) => init.lookup('api.telegram.org', { all: true }, (_e, list) => r(list)))); return { status: 200 }; } });
  ok(first[0]?.[0]?.address === '192.0.2.10' && first[0].length === 1, '#246 the transport gets a lookup pinned to the checked address', JSON.stringify(first));
  await new Promise((resolve) => srv.close(resolve));
}

fetches.length = 0;
/** @type {Array<[string, any]>} */
const list = [['off', { ...tgCh, enabled: false }], ['on', tgCh], ['donly', { ...tgCh, kinds: ['done'] }]];
await channels.dispatch('permission', info, { channels: list, awaitAll: true, ...opts([]) });
ok(fetches.length === 1, 'dispatch: only enabled channels that want this kind', String(fetches.length));
const dry = await channels.test('on', { dry: true, channels: list });
ok(dry.dry.host === 'api.telegram.org' && !JSON.stringify(dry).includes(CRED_VALUE) && !JSON.stringify(dry).includes('/bot'), 'dry run: host only, secrets masked', JSON.stringify(dry.dry).slice(0, 160));
let unknown = false;
try { await channels.test('nope', { channels: list }); } catch { unknown = true; }
ok(unknown, 'test of an unknown channel is refused');

// ---------- #88 unseen markers and routes ----------
const { app, agent } = await chatApp();
const [admin, alice, bob] = [['boss', 'admin'], ['alice', 'user'], ['bob', 'user']].map(([name, role]) => makeUser(db, name, role));
// One request as that user (JSON body for everything but GET).
function call(who, method, url, body = {}) {
  const headers = { cookie: who.cookie, 'content-type': 'application/json' };
  return method === 'GET' ? app.inject({ method, url, headers }) : app.inject({ method, url, headers, payload: body });
}
const oldChat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
db.prepare('UPDATE conversations SET updated = ? WHERE id = ?').run(Date.now() - 3600e3, oldChat);
const first = (await call(alice, 'GET', '/api/chat-seen')).json();
ok(Array.isArray(first.unseen) && !first.unseen.includes(oldChat), 'chats from before tracking started are not unseen');
const aliceChat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const sub = crypto.randomUUID();
db.prepare("INSERT INTO conversations (id, title, created, updated, level, parent, switches) VALUES (?, 'sub', ?, ?, 'ask', ?, '{}')").run(sub, Date.now(), Date.now(), aliceChat);
const adminChat = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
await (await call(admin, 'GET', '/api/chat-seen')).json(); // the admin's tracking starts now as well
await new Promise((r2) => setTimeout(r2, 5));
db.prepare('UPDATE conversations SET updated = ? WHERE id IN (?, ?, ?)').run(Date.now(), aliceChat, sub, adminChat);
await new Promise((r2) => setTimeout(r2, 5));
let u = (await call(alice, 'GET', '/api/chat-seen')).json();
ok(u.unseen.includes(aliceChat) && u.unseen.includes(sub) && u.subs[aliceChat] === 1, 'updated chat and sub-chat are unseen; the parent counts 1 unseen sub-chat', JSON.stringify(u));
ok(!u.unseen.includes(adminChat), 'alice does not see the admin\'s chat in her unseen list');
const markBob = await call(bob, 'POST', `/api/conversations/${aliceChat}/seen`);
ok(markBob.statusCode === 404 && markBob.json().error === 'Unknown chat.', 'bob cannot mark alice\'s chat seen (404 from the owner check)', String(markBob.statusCode));
ok((await call(bob, 'POST', '/api/conversations/nope/seen')).statusCode === 404, 'a missing chat: 404');
ok((await call(admin, 'POST', '/api/conversations/nope/seen')).statusCode === 404, 'a missing chat: 404 for an admin as well');
ok((await call(alice, 'POST', `/api/conversations/${aliceChat}/seen`)).statusCode === 200, 'alice marks her chat seen');
u = (await call(alice, 'GET', '/api/chat-seen')).json();
ok(!u.unseen.includes(aliceChat) && u.unseen.includes(sub), 'seen: only the sub-chat is left');
ok((await call(admin, 'GET', '/api/chat-seen')).json().unseen.includes(aliceChat), 'seen is per user: the admin still has it unseen');
db.prepare('UPDATE conversations SET archived = 1 WHERE id = ?').run(sub);
ok(!(await call(alice, 'GET', '/api/chat-seen')).json().unseen.includes(sub), 'archived chats never count');
ok(!seen.seenByAdminSince(aliceChat, 0), 'alice is not an admin: seenByAdminSince stays false');
calls.length = 0;
notifications.subscribe({ endpoint: EP, keys }, 'phone');
await notifications.report('done', { title: 'd', text: 'x', conversation: adminChat });
calls.length = 0;
ok((await call(admin, 'POST', `/api/conversations/${adminChat}/seen`)).statusCode === 200 && seen.seenByAdminSince(adminChat, Date.now() - 5000), 'the admin marks seen: seenByAdminSince is true');
await new Promise((r2) => setTimeout(r2, 20));
ok(calls.some((c) => c.data.kind === 'resolved' && c.data.tag === `done-${adminChat}`), 'an admin seeing the chat closes its done notification');

// Admin only: the push routes refuse a user (403 from the role hook).
for (const [method, url, body] of [['POST', '/api/push/renew', { subscription: { endpoint: EP2, keys } }], ['GET', '/api/push/channels'], ['POST', '/api/push/channels/test', { id: 'x', dry: true }]]) {
  const res = await call(alice, method, url, body);
  ok(res.statusCode === 403, `a user gets 403 on ${method} ${url}`, String(res.statusCode));
}
ok((await call(admin, 'GET', '/api/push/channels')).json().channels.length === 0, 'admin: channel list (none configured)');
const presAlice = await call(alice, 'POST', '/api/present', { id: 'alice-page', visible: true, idleMs: 0, conversation: aliceChat });
ok(presAlice.statusCode === 200 && !notifications.someoneLooks() && !presence.looksAt(aliceChat), 'a user\'s presence still never holds an admin push');
await call(admin, 'POST', '/api/present', { id: 'admin-page', visible: true, idleMs: 1000, conversation: adminChat });
ok(presence.looksAt(adminChat), 'an admin page with input and chat id counts as looking at that chat');
const dev2 = (await call(admin, 'GET', '/api/push')).json().devices;
ok(dev2.every((d) => 'failure' in d && 'failureAt' in d && !('endpoint' in d)), 'device list has the failure fields and still no full endpoint');

delete process.env.CREDENTIALS_DIRECTORY;
await app.close();
fs.rmSync(cfgDir, { recursive: true, force: true });
done();
