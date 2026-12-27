// Chat isolation: a user reaches only their own chats and the sub-chats below them, on every chat route, in the
// chat list, the pending list and the live stream; an admin reaches everything. Another user's chat answers 404.
// Usage: node bin/test-chat-isolation.mjs   (throwaway database, fastify.inject plus one real listener for SSE)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';
const tmp = tempData('isolation');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
process.env.STEWARD_WORKPLANS = path.join(tmp, 'plans');
fs.mkdirSync(process.env.STEWARD_WORKPLANS);
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { roleHook, visibleEvent } = await import('../lib/roles.js');
const agent = await import('../lib/agent.js');
const { permissions } = await import('../lib/agent/state.js');
const { emit } = await import('../lib/agent/events.js');
const report = await import('../lib/report.js');
const { routes: chatRoutes } = await import('../lib/chat-routes.js');
const { routes: settingsRoutes } = await import('../lib/settings.js');
const { default: Fastify } = await import('fastify');

const app = Fastify();
app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
chatRoutes(app);
settingsRoutes(app);
await app.ready();

const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const bob = makeUser(db, 'bob', 'user');
const call = (who, method, url, payload = method === 'GET' ? undefined : {}) => app.inject({ method, url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json' } });

const adminChat = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
const aliceChat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
// A sub-chat inserted with its parent gets the parent's owner (trigger); one an admin made below alice's chat stays
// owned by the admin but is still alice's through the parent chain.
const subId = crypto.randomUUID();
db.prepare("INSERT INTO conversations (id, title, created, updated, level, parent, switches) VALUES (?, 'sub', ?, ?, 'ask', ?, '{}')").run(subId, Date.now(), Date.now(), aliceChat);
const adminSub = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
db.prepare('UPDATE conversations SET parent = ? WHERE id = ?').run(aliceChat, adminSub);

ok(agent.ownedBy(aliceChat, alice.id) && agent.ownedBy(subId, alice.id) && agent.ownedBy(adminSub, alice.id), 'alice owns her chat and both sub-chats');
ok(!agent.ownedBy(adminChat, alice.id) && !agent.ownedBy(aliceChat, bob.id) && !agent.ownedBy('nope', alice.id), 'nobody owns someone else\'s or a missing chat');

// The list.
const ids = async (who) => (await call(who, 'GET', '/api/conversations')).json().map((c) => c.id);
const aliceList = await ids(alice), bobList = await ids(bob), adminList = await ids(admin);
ok(aliceList.length === 3 && [aliceChat, subId, adminSub].every((x) => aliceList.includes(x)) && !aliceList.includes(adminChat), 'alice lists her chat and its sub-chats only', String(aliceList.length));
ok(bobList.length === 0, 'bob lists nothing', String(bobList.length));
ok(adminList.length === 4, 'admin lists everything', String(adminList.length));

// Every chat route: for bob alice's chat is unknown (404 before any handler runs), for alice it is not.
const ROUTES = [
  { method: 'GET', url: (id) => `/api/conversations/${id}` },
  { method: 'PATCH', url: (id) => `/api/conversations/${id}`, body: { title: 'x' } },
  { method: 'GET', url: (id) => `/api/conversations/${id}/export` },
  { method: 'GET', url: (id) => `/api/conversations/${id}/export?kind=json` },
  { method: 'POST', url: (id) => `/api/conversations/${id}/rewind`, body: { message: 1, test: true } },
  { method: 'POST', url: (id) => `/api/conversations/${id}/fork`, body: { message: 1 } },
  { method: 'POST', url: (id) => `/api/conversations/${id}/handoff` },
  { method: 'POST', url: (id) => `/api/conversations/${id}/stop` },
  { method: 'DELETE', url: (id) => `/api/conversations/${id}/queue/q1` },
  { method: 'POST', url: (id) => `/api/conversations/${id}/queue/q1/steer` },
  { method: 'POST', url: (id) => `/api/conversations/${id}/tasks/t1/stop` },
  { method: 'POST', url: (id) => `/api/conversations/${id}/message`, body: { text: 'hi' } },
  { method: 'POST', url: (id) => `/api/conversations/${id}/side-question`, body: { question: 'hi' } },
  { method: 'GET', url: (id) => `/api/conversations/${id}/changes` },
  { method: 'GET', url: (id) => `/api/conversations/${id}/changes/1` },
  { method: 'POST', url: (id) => `/api/conversations/${id}/workplan`, body: { name: 'x' } },
  { method: 'POST', url: (id) => `/api/conversations/${id}/workplan/stop` },
  { method: 'POST', url: (id) => `/api/conversations/${id}/workplan/further` },
  { method: 'PATCH', url: (id) => `/api/conversations/${id}/switches`, body: { volZelf: true } },
  { method: 'GET', url: (id) => `/api/attachments/${id}/1-1-x.png` },
  { method: 'GET', url: (id) => `/api/conversations/${id}/outline` },
  { method: 'PUT', url: (id) => `/api/conversations/${id}/tags`, body: { tags: ['x'] } },
  { method: 'DELETE', url: (id) => `/api/conversations/${id}` },
];
for (const { method, url, body } of ROUTES) {
  for (const target of [aliceChat, subId]) {
    const r = await call(bob, method, url(target), body);
    ok(r.statusCode === 404 && r.json().error === 'Unknown chat.', `bob ${method} ${url(':id')} on ${target === subId ? 'a sub-chat' : 'alice\'s chat'} → 404`, String(r.statusCode));
  }
}
// Alice gets past the ownership check (the handler answers, never the "Unknown chat." of the hook); DELETE last.
for (const { method, url, body } of ROUTES.filter((r) => !(r.method === 'POST' && /message|side-question|fork|handoff|workplan$/.test(r.url(':id'))))) {
  const r = await call(alice, method, url(subId), body);
  const unknown = r.statusCode === 404 && /^Unknown chat\.$/.test(r.json()?.error || '') && method !== 'GET';
  ok(!unknown || (method === 'DELETE' && r.statusCode === 200), `alice ${method} ${url(':id')} on her sub-chat passes the check`, String(r.statusCode));
}
const gone = await call(alice, 'GET', `/api/conversations/${subId}`);
ok(gone.statusCode === 404, 'alice deleted her own sub-chat', String(gone.statusCode));
for (const { method, url, body } of ROUTES.slice(0, 4)) {
  const r = await call(admin, method, url(aliceChat), body);
  ok(r.statusCode === 200, `admin ${method} ${url(':id')} on alice's chat → 200`, String(r.statusCode));
}
const exportBob = await call(bob, 'GET', `/api/conversations/${adminChat}/export?kind=json`);
ok(exportBob.statusCode === 404 && !exportBob.body.includes('New chat'), 'export of an admin chat leaks nothing to a user');

// Ids in the body or behind a permission question.
permissions.set('q-alice', { conversation: aliceChat, resolve: () => {}, request: { id: 'q-alice', conversation: aliceChat, tool: 'Bash', caption: 'x', time: Date.now() } });
const permBob = await call(bob, 'POST', '/api/permission/q-alice', { allow: true });
ok(permBob.statusCode === 404 && permissions.has('q-alice'), 'bob cannot answer alice\'s permission question', String(permBob.statusCode));
const r404 = await call(bob, 'POST', '/api/report', { conversation: aliceChat });
ok(r404.statusCode === 404, 'bob /api/report with alice\'s chat in the body → 404', String(r404.statusCode));
// Presence carries a page id, not a chat id; a user's report is accepted quietly but does not count as an admin looking.
const notifications = await import('../lib/notifications.js');
const presBob = await call(bob, 'POST', '/api/present', { id: 'page-bob', visible: true });
ok(presBob.statusCode === 200 && JSON.parse(presBob.body).ok === true && !notifications.someoneLooks(), 'a user\'s presence is answered ok and ignored', `${presBob.statusCode} ${presBob.body}`);
const presAdmin = await call(admin, 'POST', '/api/present', { id: 'page-admin', visible: true });
ok(presAdmin.statusCode === 200 && notifications.someoneLooks(), 'an admin\'s presence counts', String(presAdmin.statusCode));
await call(admin, 'POST', '/api/present', { id: 'page-admin', visible: false });
const reportAlice = await call(alice, 'POST', '/api/report', { conversation: aliceChat });
ok(reportAlice.statusCode !== 404, 'alice may report her own chat', String(reportAlice.statusCode));

// "Report this": the events without a chat (the pending list) and the journal hold every chat, so a user gets only
// their own part, and a report without a chat is admin only.
permissions.set('q-admin', { conversation: adminChat, resolve: () => {}, request: { id: 'q-admin', conversation: adminChat, tool: 'Bash', caption: 'admin-permission-private', time: Date.now() } });
emit('pending', { items: [{ conversation: adminChat, caption: 'admin-pending-private' }, { conversation: aliceChat, caption: 'alice-pending-own' }] });
emit('delta', { conversation: adminChat, text: 'admin-delta-private' });
const FOREIGN = ['admin-permission-private', 'admin-pending-private', 'admin-delta-private', 'journal-line-private'];
const journal = async () => ['journal-line-private'];
const asAlice = await report.state(aliceChat, {}, { session: { user: alice.id, role: 'user' }, journal });
ok(FOREIGN.every((x) => !asAlice.text.includes(x)) && asAlice.text.includes('alice-pending-own'), 'a user\'s report of their own chat holds no admin pending items, events or journal lines');
const asAdmin = await report.state(null, {}, { session: { user: admin.id, role: 'admin' }, journal });
ok(FOREIGN.every((x) => asAdmin.text.includes(x)), 'an admin\'s report without a chat holds everything');
const routeAlice = await call(alice, 'POST', '/api/report', { conversation: aliceChat });
ok(routeAlice.statusCode === 200 && FOREIGN.every((x) => !routeAlice.body.includes(x)), 'POST /api/report by a user leaks nothing of admin chats', String(routeAlice.statusCode));
for (const body of [{}, { conversation: null }, { conversation: '' }]) {
  const r = await call(alice, 'POST', '/api/report', body);
  ok(r.statusCode === 403 && FOREIGN.every((x) => !r.body.includes(x)), `a user's report without a chat (${JSON.stringify(body)}) → 403`, String(r.statusCode));
}
for (const conversation of [adminChat, 'nope', 5]) {
  const r = await call(alice, 'POST', '/api/report', { conversation });
  ok(r.statusCode === 404 && r.json().error === 'Unknown chat.', `a user's report of a chat that is not theirs (${conversation === adminChat ? 'admin chat' : conversation}) → 404`, String(r.statusCode));
}
permissions.delete('q-alice');
permissions.delete('q-admin');

// The work plan panel: the run data (parent, status, results, sub-chats) only of runs started from one's own chats.
fs.writeFileSync(path.join(process.env.STEWARD_WORKPLANS, 'plan-x.md'), '# Work plan: X\n\n- [ ] 1. first\n- [ ] 2. second\n');
db.exec(`CREATE TABLE IF NOT EXISTS workplan_runs (
  parent TEXT PRIMARY KEY, name TEXT NOT NULL, file TEXT NOT NULL, status TEXT NOT NULL, current INTEGER, sub TEXT,
  open TEXT NOT NULL, results TEXT NOT NULL DEFAULT '[]', extra TEXT NOT NULL DEFAULT '{}', started INTEGER NOT NULL, updated INTEGER NOT NULL)`);
const addRun = (parent, status, started, rule) => db.prepare("INSERT INTO workplan_runs (parent, name, file, status, open, results, started, updated) VALUES (?, 'plan-x', 'plan-x.md', ?, '[]', ?, ?, ?)")
  .run(parent, status, JSON.stringify([{ number: 1, outcome: 'error', rule }]), started, started);
addRun(aliceChat, 'error', 1000, 'alice-result-own');
addRun(adminChat, 'done', 2000, 'admin-result-private');
const adminPlanSub = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
db.prepare("UPDATE conversations SET parent = ?, plan_name = 'plan-x', plan_point = 1 WHERE id = ?").run(adminChat, adminPlanSub);
const panel = async (who) => (await call(who, 'GET', '/api/workplan-panel/plan-x.md')).json();
const listed = async (who) => (await call(who, 'GET', '/api/workplan-panel')).json().plans.find((x) => x.name === 'plan-x.md');
const [pa, pb, pAdmin] = [await panel(alice), await panel(bob), await panel(admin)];
ok(pa.parent === aliceChat && pa.runStatus === 'error' && pa.points[0].rule === 'alice-result-own' && pa.points[0].sub !== adminPlanSub && !JSON.stringify(pa).includes('admin-result-private'), 'alice sees her own run of the plan, not the newer admin run', `${pa.parent === adminChat ? 'admin run' : pa.runStatus}`);
ok(pb.parent === null && pb.runStatus === null && pb.status === 'not-started' && pb.points.every((x) => !x.sub && !x.rule), 'bob sees the plan without any run data');
ok(pAdmin.parent === adminChat && pAdmin.points[0].rule === 'admin-result-private' && pAdmin.points[0].sub === adminPlanSub, 'admin sees the newest run with its sub-chat');
const [la, lb, lAdmin] = [await listed(alice), await listed(bob), await listed(admin)];
ok(la.runStatus === 'error' && la.started === 1000 && lb.runStatus === null && lb.started === null && lAdmin.runStatus === 'done' && lAdmin.started === 2000, 'the plan list shows each caller only the runs of their own chats');

// The live stream: a filter per user (pure function first, then a real SSE connection).
const see = (id) => agent.ownedBy(id, bob.id);
ok(visibleEvent({ id: 1, kind: 'delta', data: { conversation: aliceChat, text: 'private-text' } }, see) === null, 'visibleEvent drops another user\'s chat event');
ok(visibleEvent({ id: 2, kind: 'limits', data: { x: 1 } }, see) !== null && visibleEvent({ id: 3, kind: 'reload', data: {} }, see) !== null, 'visibleEvent keeps events without a chat');
ok(['fixed-rules', 'settings'].every((kind) => { const { data } = visibleEvent({ id: 5, kind, data: kind === 'settings' ? { fixed_rules: ['pve'], mfa_on: true } : { rules: ['pve'] } }, see); return (data.rules ?? data.fixed_rules).length === 0 && (kind !== 'settings' || data.mfa_on); }), '#755 permanent rules, which do not count in the chats of a user, are not shown there');
const pend = visibleEvent({ id: 4, kind: 'pending', data: { items: [{ conversation: aliceChat }, { conversation: null }] } }, see);
ok(pend.data.items.length === 1, 'visibleEvent cuts the pending list down');

// Search: a user finds hits in their own chats and sub-chats only, and many hits in an admin chat do not push the
// user's own (older) hit past the LIMIT of the query.
const addMessage = db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, 'user', ?, NULL)");
addMessage.run(adminSub, Date.now(), 'zebraword in a sub-chat of alice made by the admin');
for (let i = 0; i < 85; i++) addMessage.run(adminChat, Date.now(), `zebraword admin note ${i}`);
db.prepare("UPDATE conversations SET title = 'zebraword admin title' WHERE id = ?").run(adminChat);
const search = async (who) => (await call(who, 'GET', '/api/search?q=zebraword')).json();
const aSearch = await search(alice);
ok(aSearch.messages.length === 1 && aSearch.messages[0].conversation === adminSub, 'alice\'s search: her sub-chat hit, not crowded out by 85 admin hits', JSON.stringify(aSearch.messages.map((m) => m.conversation)).slice(0, 200));
ok(!aSearch.conversations.some((c) => c.id === adminChat), 'alice\'s search: no admin chat title');
const bSearch = await search(bob);
ok(bSearch.messages.length === 0 && bSearch.conversations.length === 0, 'bob\'s search: nothing of alice or the admin');
const adminSearch = await search(admin);
ok(adminSearch.messages.length === 80 && adminSearch.conversations.some((c) => c.id === adminChat), 'admin\'s search: everything, up to the limit');

const server = await app.listen({ port: 0, host: '127.0.0.1' });
const listen = (who) => new Promise((resolve) => {
  let text = '';
  const req = http.get(`${server}/api/stream`, { headers: { cookie: who.cookie } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (d) => { text += d; });
  });
  setTimeout(() => { req.destroy(); resolve(text); }, 600);
});
const streams = [listen(bob), listen(alice), listen(admin)];
await new Promise((r) => setTimeout(r, 150));
agent.emit('delta', { conversation: aliceChat, text: 'alice-private' });
agent.emit('delta', { conversation: adminChat, text: 'admin-private' });
agent.emit('limits', { mark: 'for-everyone' });
const [sBob, sAlice, sAdmin] = await Promise.all(streams);
ok(!sBob.includes('alice-private') && !sBob.includes('admin-private') && sBob.includes('for-everyone'), 'bob\'s stream: no chat events of others, global events yes');
ok(sAlice.includes('alice-private') && !sAlice.includes('admin-private'), 'alice\'s stream: her own chat only');
ok(sAdmin.includes('alice-private') && sAdmin.includes('admin-private'), 'admin\'s stream: everything');
const replay = await new Promise((resolve) => {
  let text = '';
  const since = agent.currentSeqNo() - 3;
  const req = http.get(`${server}/api/stream`, { headers: { cookie: bob.cookie, 'last-event-id': String(since) } }, (res) => { res.setEncoding('utf8'); res.on('data', (d) => { text += d; }); });
  setTimeout(() => { req.destroy(); resolve(text); }, 300);
});
ok(!replay.includes('alice-private') && !replay.includes('admin-private'), 'the catch-up after a reconnect is filtered too');
{
  // #504: the heartbeat looks at the role again; here it is run by hand.
  const realInterval = globalThis.setInterval;
  const beats = [];
  globalThis.setInterval = /** @type {typeof setInterval} */ (/** @type {unknown} */ ((fn, ms, ...a) => { if (ms === 20_000) beats.push(fn); return realInterval(fn, ms, ...a); }));
  const chief = makeUser(db, 'chief', 'admin');
  let text = '', ended = false;
  const req = http.get(`${server}/api/stream`, { headers: { cookie: chief.cookie } }, (res) => { res.setEncoding('utf8'); res.on('data', (d) => { text += d; }); res.on('end', () => { ended = true; }); });
  const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); return fn(); };
  await until(() => text.includes('event: hello') && beats.length);
  globalThis.setInterval = realInterval;
  beats[0]?.();
  ok(await until(() => text.includes('event: ping')) && !ended, '#504 the stream of an admin stays open at a heartbeat');
  db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(chief.id);
  beats[0]?.();
  ok(await until(() => ended) && text.includes('event: logged-out'), '#504 after a change of role the stream ends and the page starts again');
  req.destroy();
}

await app.close();
fs.rmSync(tmp, { recursive: true, force: true });
done();
