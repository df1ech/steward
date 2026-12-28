// Role checks: the global role hook decides on the route pattern, every admin handler checks the role itself,
// the restore route is admin-only and confined to the configured folders, and a user cannot change the switches of
// an admin-owned or Everything-free chat. Usage: node bin/test-roles.mjs   (throwaway database, fastify.inject)
import { renameOldBody } from '../lib/migrations.js';
import './fixtures/env.mjs';
import { allowFreedoms } from './fixtures/freedoms.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeUser } from './fixtures/harness.mjs';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-'));
process.env.STEWARD_DATA = tmp;
allowFreedoms(process.env.STEWARD_DATA);
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
let good = 0, bad = 0;
function ok(cond, name, extra = '') {
  if (cond) good++; else bad++;
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
}

const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { roleHook, denies, chatsOf, ADMIN_ONLY, ADMIN_PAGES, USER_PAGES, ADMIN_REQUIRED, OPEN_REFUSED, pageHandler } = await import('../lib/roles.js');
const agent = await import('../lib/agent.js');
const changes = await import('../lib/changes.js');
const { config } = await import('../lib/config.js');
const { routes: chatRoutes } = await import('../lib/chat-routes.js');
const { routes: settingsRoutes } = await import('../lib/settings.js');
const { routes: statusRoutes } = await import('../lib/status.js');
const { routes: userRoutes } = await import('../lib/users-routes.js');
const { routes: localRoutes } = await import('../lib/local-routes.js');
const { routes: loginSessionRoutes } = await import('../lib/login-sessions.js');
const { routes: cliVersionRoutes } = await import('../lib/cli-version.js');
const { routes: depScanRoutes } = await import('../lib/dep-scan.js');
const { routes: selfCheckRoutes } = await import('../lib/self-check-routes.js');
const { routes: apiKeyRoutes } = await import('../lib/api-hooks.js');
const { routes: proposalRoutes } = await import('../lib/task-proposals.js');
const { routes: usageRoutes } = await import('../lib/usage-report.js');
const { routes: profileRoutes } = await import('../lib/chat-profiles.js');
const { routes: claudeConfigRoutes } = await import('../lib/claude-config-routes.js');
const { default: Fastify } = await import('fastify');

const seen = [];
const denied = []; // what the hook reports to the role-denied audit (server.js passes onDenied → event())
async function build(withHook) {
  const app = Fastify();
  app.addHook('onRoute', (r) => { for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') seen.push({ method: m, url: r.url }); });
  if (withHook) app.addHook('preHandler', async (req) => { renameOldBody(req.body); }); // as in server.js
  if (withHook) app.addHook('preHandler', roleHook({ session: auth.session, full: auth.full, openChat: agent.isOpen, onDenied: (_s, req, pattern) => denied.push(`${req.method} ${pattern}`) }));
  // Every route module server.js registers (keep in step with it; the page list below is read from server.js).
  const { required } = auth;
  loginSessionRoutes(app, { required }); cliVersionRoutes(app, { required }); depScanRoutes(app, { required });
  chatRoutes(app); userRoutes(app); settingsRoutes(app); statusRoutes(app); selfCheckRoutes(app); localRoutes(app);
  apiKeyRoutes(app); proposalRoutes(app); usageRoutes(app); profileRoutes(app); claudeConfigRoutes(app);
  await app.ready();
  return app;
}
const withHook = await build(true);
seen.length = 0;
const bare = await build(false);

const mkUser = (name, role) => makeUser(db, name, role);
const admin = mkUser('boss', 'admin');
const user = mkUser('pleb', 'user');
const call = (app, who, method, url, payload) => app.inject({ method, url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json' } });

// Every registered route that ADMIN_ONLY names, with a concrete URL.
const adminRoutes = seen.filter((r) => ADMIN_ONLY.some(([m, re]) => m.test(r.method) && re.test(r.url)));
ok(adminRoutes.length >= 15, 'the admin routes are found', String(adminRoutes.length));
for (const needed of ['/api/settings', '/api/settings/mfa', '/api/mcp/:name', '/api/plannings', '/api/memory/:name', '/api/workplan-panel/:name', '/api/back-up', '/api/local/stop', '/api/terminal-sessions', '/api/events', '/api/file', '/api/push', '/api/push/test']) {
  ok(adminRoutes.some((r) => r.url === needed), `ADMIN_ONLY covers ${needed}`);
}
const concrete = (u) => u.replace(/:\w+/g, 'x');
const variants = (u) => [
  u, u.replace('/api/', '/%61pi/'), u.replace('/api/', '/api/%2e/'), u.replace(/\/([a-z])/, (_, c) => `/%${c.charCodeAt(0).toString(16)}`),
  u.replace('/api/', '//api/'), u.replace('/api/', '/api//'), `${u}/`, `${u}?a=b`,
];
for (const r of adminRoutes) {
  const first = concrete(r.url);
  for (const v of variants(first)) {
    const res = await call(withHook, user, r.method, v, {});
    // Either refused by the hook or not routed at all: never the handler.
    const reached = ![403, 404].includes(res.statusCode);
    ok(!reached && (v !== first || res.statusCode === 403), `user ${r.method} ${v} is not served`, String(res.statusCode));
  }
  const inner = await call(bare, user, r.method, first, {});
  ok(inner.statusCode === 403, `handler itself refuses a user: ${r.method} ${first}`, String(inner.statusCode));
}
// Derived coverage: a route whose handler itself answers a user with the admin message must be named by ADMIN_ONLY,
// otherwise the global hook (and its role-denied audit row) skips it. The hand-kept list above cannot go stale.
{
  // /api/report is admin-only only without a chat (with one the owner may report), so no single pattern fits it.
  const MIXED = new Set(['POST /api/report']);
  const covered = (r) => MIXED.has(`${r.method} ${r.url}`) || ADMIN_ONLY.some(([m, re]) => m.test(r.method) && re.test(r.url));
  const gaps = [];
  // Server-sent event streams never end under inject; they refuse by role in their own handlers (tested elsewhere).
  for (const r of seen.filter((x) => !covered(x) && !/\/stream$/.test(x.url))) {
    if (process.env.ROLES_TRACE) console.error("probe", r.method, r.url);
    const res = await call(bare, user, r.method, concrete(r.url), {});
    if (res.statusCode === 403 && String(res.body).includes(ADMIN_REQUIRED)) gaps.push(`${r.method} ${r.url}`);
  }
  ok(gaps.length === 0, 'every admin-refusing route is covered by ADMIN_ONLY', gaps.join(', '));
  ok(seen.length > 150, 'all route modules are registered', String(seen.length));
}
let res = await call(withHook, admin, 'GET', '/api/events');
ok(res.statusCode === 200 && Array.isArray(res.json().rows), 'control: an admin reads the history', String(res.statusCode));
res = await call(withHook, admin, 'PATCH', '/api/%73ettings', {});
ok(res.statusCode === 200, 'control: an admin reaches the encoded settings route', String(res.statusCode));

// Web Push and the file viewer: every route refuses a user (above, through ADMIN_ONLY and in the handler), an admin
// gets the answer.
for (const [method, url] of [['GET', '/api/push'], ['POST', '/api/push'], ['DELETE', '/api/push'], ['POST', '/api/push/test'], ['GET', '/api/file']]) {
  ok(adminRoutes.some((r) => r.method === method && r.url === url), `ADMIN_ONLY covers ${method} ${url}`);
}
const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/roles-test', keys: { p256dh: 'p', auth: 'a' } };
for (const [method, url, body] of [['POST', '/api/push', { subscription: device, name: 'x' }], ['DELETE', '/api/push', { endpoint: device.endpoint }], ['POST', '/api/push/test', {}]]) {
  res = await call(withHook, user, method, url, body);
  ok(res.statusCode === 403, `user ${method} ${url} → 403`, String(res.statusCode));
}
res = await call(withHook, user, 'GET', '/api/push');
ok(res.statusCode === 403 && !res.body.includes('devices'), 'user GET /api/push → 403 without the device list', String(res.statusCode));
res = await call(withHook, admin, 'GET', '/api/push'); // as the page does: the key first (made on first use)
ok(res.statusCode === 200 && typeof res.json().key === 'string', 'admin GET /api/push → 200 with the key', String(res.statusCode));
res = await call(withHook, admin, 'POST', '/api/push', { subscription: device, name: 'phone' });
ok(res.statusCode === 200, 'admin POST /api/push → 200', `${res.statusCode} ${res.body.slice(0, 80)}`);
res = await call(withHook, admin, 'GET', '/api/push');
ok(res.statusCode === 200 && res.json().devices.length === 1, 'admin GET /api/push → 200 with the device', String(res.statusCode));
res = await call(withHook, admin, 'DELETE', '/api/push', { endpoint: device.endpoint });
ok(res.statusCode === 200 && (await call(withHook, admin, 'GET', '/api/push')).json().devices.length === 0, 'admin DELETE /api/push → 200', String(res.statusCode));
res = await call(withHook, admin, 'POST', '/api/push/test', {});
ok(res.statusCode === 200, 'admin POST /api/push/test → 200 (no devices left, nothing sent)', String(res.statusCode));
const viewDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-view-')); // outside the data folder, which the viewer never shows
const viewed = path.join(viewDir, 'viewed.txt');
fs.writeFileSync(viewed, 'file-view-content\n');
for (const app of [withHook, bare]) {
  res = await call(app, user, 'GET', `/api/file?filePath=${encodeURIComponent(viewed)}`);
  ok(res.statusCode === 403 && !res.body.includes('file-view-content'), `user GET /api/file → 403 (${app === bare ? 'handler' : 'hook'})`, String(res.statusCode));
}
res = await call(withHook, admin, 'GET', `/api/file?filePath=${encodeURIComponent(viewed)}`);
ok(res.statusCode === 200 && res.json().text === 'file-view-content\n', 'admin GET /api/file → 200 with the content', `${res.statusCode} ${res.body.slice(0, 80)}`);
fs.rmSync(viewDir, { recursive: true, force: true });

// Pages: the admin pages send a user back to the chat, the rest is served; without a login it is the login page.
const pages = Fastify();
// Read from server.js so a new page cannot be added without a decision: ADMIN_PAGES or USER_PAGES in lib/roles.js.
ok([...USER_PAGES].sort().join() === 'help,memory,split,status,workplans', 'the pages for every signed-in user', [...USER_PAGES].join());
let refused = '';
try { pageHandler('new-page', { session: auth.session, full: auth.full, send: () => null }); } catch (e) { refused = e.message; }
ok(/neither/.test(refused), 'a page in neither list stops the start', refused);
const serverSrc = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const PAGES = [...serverSrc.match(/for \(const page of \[([^\]]*)\]/)[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
ok(PAGES.includes('code-review') && PAGES.includes('claude-config'), 'the page list of server.js is read', PAGES.join(','));
ok(PAGES.every((p) => ADMIN_PAGES.has(p) || USER_PAGES.has(p)), 'every page is either an admin page or a known user page', PAGES.filter((p) => !ADMIN_PAGES.has(p) && !USER_PAGES.has(p)).join(','));
for (const page of PAGES) pages.get(`/${page}`, pageHandler(page, { session: auth.session, full: auth.full, send: (_req, reply) => reply.send(`page ${page}`) }));
await pages.ready();
ok(['settings', 'terminal', 'users'].every((p) => ADMIN_PAGES.has(p)), 'settings, terminal and users are admin pages');
for (const page of PAGES) {
  const u = await pages.inject({ method: 'GET', url: `/${page}`, headers: { cookie: user.cookie } });
  const a = await pages.inject({ method: 'GET', url: `/${page}`, headers: { cookie: admin.cookie } });
  const admins = ADMIN_PAGES.has(page);
  ok(admins ? u.statusCode === 302 && u.headers.location === '/' : u.statusCode === 200, `user /${page} → ${admins ? 'redirect to the chat' : '200'}`, `${u.statusCode} ${u.headers.location || ''}`);
  ok(a.statusCode === 200 && a.body === `page ${page}`, `admin /${page} → 200`, String(a.statusCode));
}
res = await pages.inject({ method: 'GET', url: '/settings' });
ok(res.statusCode === 302 && res.headers.location === '/login', 'without a login /settings → the login page', String(res.statusCode));
await pages.close();

// A standing permission rule needs an admin, in the hook and in the handler.
for (const [name, app] of [['hook', withHook], ['handler', bare]]) {
  res = await call(app, user, 'POST', '/api/permission/x', { allow: true, rule: 'all' });
  ok(res.statusCode === 403, `user cannot give a standing rule (${name})`, String(res.statusCode));
  res = await call(app, user, 'POST', '/api/%70ermission/x', { allow: true, rule: 'fixed' });
  ok(res.statusCode === 403, `encoded permission route is refused too (${name})`, String(res.statusCode));
}
// A tab opened before the rename still sends the old words; they must not get around the admin rules.
for (const body of [{ allow: true, rule: 'vast' }, { allow: true, rule: 'alles' }, { allow: true, rule: 'uitvoeren-alles' }]) {
  res = await call(withHook, user, 'POST', '/api/permission/x', body);
  ok(res.statusCode === 403, `old name ${body.rule} gives a user no standing rule`, String(res.statusCode));
}
res = await call(withHook, user, 'POST', '/api/conversations', { level: 'alles', model: 'auto', effort: '' });
ok(res.statusCode === 403, 'old level name alles gives a user no Everything free', String(res.statusCode));
res = await call(withHook, user, 'POST', '/api/permission/x', { allow: true });
ok(res.statusCode === 404, 'a one-time answer by a user still works (route reached, question gone)', String(res.statusCode));

// ---- switches: user versus admin-owned and open chats ----
const mkChat = (owner, level = 'ask') => {
  const id = agent.fresh(level, 'sonnet', 'low', { owner });
  return id;
};
const adminChat = mkChat(admin.id), userChat = mkChat(user.id), openChat = mkChat(user.id, 'all');
const sw = (who, id) => call(bare, who, 'PATCH', `/api/conversations/${id}/switches`, { watch: true });
ok((await sw(user, adminChat)).statusCode === 403, 'user cannot change switches of an admin chat');
ok((await sw(user, openChat)).statusCode === 403, 'user cannot change switches of an Everything-free chat');
ok((await sw(user, userChat)).statusCode === 200, 'user can change switches of an own chat');
ok((await sw(admin, adminChat)).statusCode === 200, 'admin can change switches of an admin chat');

// "Report this" shows the switches JSON as stored; the emergency brake is no switch, so the level line has no brake flag.
const { reportData } = await import('../lib/agent/overview.js');
ok(reportData(userChat).switches?.watch === true && !('emergencyBrake' in (reportData(userChat).g || {})), 'report data carries the switches and no brake flag');

// ---- #202: the hook itself refuses (403 + role-denied audit row) the newer admin routes ----
for (const [method, url] of [['GET', '/api/code-review'], ['POST', '/api/workplan-panel/x/gemini-review'], ['POST', '/api/self-check/cleanup-period'], ['GET', '/api/mention/paths'], ['GET', '/api/workplan-stall'], ['POST', `/api/conversations/${userChat}/checkpoints/restore`], ['POST', `/api/conversations/${userChat}/changes/1/restore`]]) {
  const before = denied.length;
  const r = await call(withHook, user, method, url, {});
  ok(r.statusCode === 403 && denied.length === before + 1, `hook refuses a user and audits: ${method} ${url.replace(userChat, ':id')}`, `${r.statusCode} audit ${denied.slice(before).join()}`);
}

// ---- #203: in an Everything-free chat a user may list and cancel scheduled messages, not schedule new ones ----
{
  const later = await import('../lib/send-later.js');
  const item = later.schedule(openChat, user.name, 'mine', { at: Date.now() + 3_600_000 });
  const base = `/api/conversations/${openChat}/later`;
  const list = await call(withHook, user, 'GET', base);
  ok(list.statusCode === 200 && list.json().items.some((i) => i.id === item.id), 'open chat: a user lists their scheduled messages', String(list.statusCode));
  const plan = await call(withHook, user, 'POST', base, { text: 'x', at: Date.now() + 3_600_000 });
  ok(plan.statusCode === 403, 'open chat: a user cannot schedule', String(plan.statusCode));
  const del = await call(withHook, user, 'DELETE', `${base}/${item.id}`, {});
  ok(del.statusCode === 200, 'open chat: a user cancels their scheduled message', `${del.statusCode} ${del.body.slice(0, 120)}`);
  const own = await call(withHook, user, 'POST', `/api/conversations/${userChat}/later`, { text: 'x', at: Date.now() + 3_600_000 });
  ok(own.statusCode === 200, 'own ask-level chat: scheduling still works', `${own.statusCode} ${own.body.slice(0, 80)}`);
}

// ---- restore ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-'));
const file = path.join(dir, 'a.txt');
const LOCAL = config.self.name;
const addAction = (chat, input, extra = {}) => Number(db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, 'action', 'w', ?)")
  .run(chat, Date.now(), JSON.stringify({ tool: 'Write', machine: LOCAL, input, formerly: 'old\n', ...extra })).lastInsertRowid);
fs.writeFileSync(file, 'new\n');
const act = addAction(userChat, { file_path: file, content: 'new\n' });
const post = (app, who, chat, a, body = {}) => call(app, who, 'POST', `/api/conversations/${chat}/changes/${a}/restore`, body);
ok((await post(withHook, user, userChat, act)).statusCode === 403, 'restore: a user is refused by the hook');
ok((await post(bare, user, userChat, act)).statusCode === 403, 'restore: a user is refused by the handler');
ok(fs.readFileSync(file, 'utf8') === 'new\n', 'restore: the file is untouched after the refusals');
ok((await post(bare, admin, adminChat, act)).statusCode === 400, 'restore: an action of another chat is refused');
ok(fs.readFileSync(file, 'utf8') === 'new\n', 'restore: untouched after the wrong-chat attempt');
const sub = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
db.prepare('UPDATE conversations SET parent = ? WHERE id = ?').run(userChat, sub);
const subAct = addAction(sub, { file_path: file, content: 'new\n' });
ok((await post(bare, admin, userChat, subAct)).statusCode === 200, 'restore: an action of a subchat belongs to the main chat');
ok(fs.readFileSync(file, 'utf8') === 'old\n', 'restore: the old content is back');
// outside the roots
const outside = '/var/tmp';
const outFile = path.join(outside, `restore-test-${process.pid}.txt`);
let wrote = false;
try { fs.writeFileSync(outFile, 'keep\n'); wrote = true; } catch { /* not writable here */ }
if (wrote) {
  const a2 = addAction(userChat, { file_path: outFile, content: 'keep\n' });
  res = await post(bare, admin, userChat, a2);
  ok(res.statusCode === 400 && /outside/.test(res.json().error) && fs.readFileSync(outFile, 'utf8') === 'keep\n', 'restore: a path outside the configured folders is refused', res.body.slice(0, 100));
  fs.rmSync(outFile, { force: true });
}
// symlink at the end of the path and symlinked folder
const target = path.join(dir, 'target.txt');
fs.writeFileSync(target, 'precious\n');
const link = path.join(dir, 'link.txt');
fs.symlinkSync(target, link);
res = await post(bare, admin, userChat, addAction(userChat, { file_path: link, content: 'x' }));
ok(res.statusCode === 400 && fs.readFileSync(target, 'utf8') === 'precious\n', 'restore: a symlink at the end is never followed', res.body.slice(0, 100));
res = await post(bare, admin, userChat, addAction(userChat, { file_path: path.join(dir, '..', 'x', 'y.txt'), content: 'x' }));
ok(res.statusCode === 400, 'restore: an unresolvable folder is refused');
const sym = path.join(os.tmpdir(), `restore-dirlink-${process.pid}`);
fs.symlinkSync('/etc', sym);
res = await post(bare, admin, userChat, addAction(userChat, { file_path: path.join(sym, 'hostname'), content: 'x' }));
ok(res.statusCode === 400 && /outside/.test(res.json().error), 'restore: a symlinked folder leading outside the roots is refused', res.body.slice(0, 100));
fs.rmSync(sym, { force: true });
// the write goes through a temp file and leaves no leftovers
const f2 = path.join(dir, 'b.txt'); fs.writeFileSync(f2, 'new\n');
fs.chmodSync(f2, 0o640);
res = await post(bare, admin, userChat, addAction(userChat, { file_path: f2, content: 'new\n' }));
ok(res.statusCode === 200 && fs.readFileSync(f2, 'utf8') === 'old\n' && (fs.statSync(f2).mode & 0o777) === 0o640, 'restore: content replaced, mode kept', `${res.statusCode} ${(fs.statSync(f2).mode & 0o777).toString(8)} ${res.body.slice(0, 80)}`);
ok(fs.readdirSync(dir).every((n) => !n.includes('.restore-')), 'restore: no temp file left behind');
ok(typeof changes.restore === 'function', 'restore export present');

fs.rmSync(dir, { recursive: true, force: true });

// a-server
// #507: HEAD is answered by the GET handler, so the hook judges it as a GET.
{
  const gets = adminRoutes.filter((r) => r.method === 'GET');
  const missed = [];
  for (const r of gets) {
    const before = denied.length;
    const x = await call(withHook, user, 'HEAD', concrete(r.url));
    if (x.statusCode !== 403 || denied.length !== before + 1) missed.push(`${r.url} ${x.statusCode}`);
  }
  ok(gets.length > 5 && missed.length === 0, `the hook refuses a user HEAD on all ${gets.length} admin GET routes`, missed.join(', '));
}
// #575, #521: the local model and the workstation it runs on are for admins only.
{
  const LOCAL = 'lokaal-qwen4';
  ok((await call(withHook, user, 'GET', '/api/local')).statusCode === 403 && (await call(bare, user, 'GET', '/api/local')).statusCode === 403, 'a user cannot see the state of the workstation (hook and handler)');
  ok((await call(withHook, admin, 'GET', '/api/local')).statusCode === 200, 'control: an admin sees it');
  ok((await call(withHook, user, 'POST', '/api/conversations', { model: LOCAL })).statusCode === 403, 'a user cannot start a chat on the local model');
  const mine = (await call(withHook, user, 'POST', '/api/conversations', { model: '' })).json().id;
  ok((await call(withHook, user, 'PATCH', `/api/conversations/${mine}`, { model: LOCAL })).statusCode === 403 && db.prepare('SELECT model_choice FROM conversations WHERE id = ?').get(mine).model_choice === '', 'a user cannot switch a chat to the local model');
  ok((await call(withHook, user, 'PATCH', `/api/conversations/${mine}`, { effort: 'low' })).statusCode === 200, 'control: another change of that chat works');
  const saved = await call(withHook, user, 'POST', '/api/chat-profiles', { name: 'local', model: LOCAL });
  ok(saved.statusCode === 200 && saved.json().model === '' && saved.json().clamped === true, 'a profile of a user is saved without the local model', saved.body.slice(0, 120));
  db.prepare('UPDATE chat_profiles SET model = ? WHERE id = ?').run(LOCAL, saved.json().id); // saved before this rule, or by an admin who became a user
  const applied = await call(withHook, user, 'POST', `/api/chat-profiles/${saved.json().id}/apply`, {});
  ok(applied.statusCode === 200 && db.prepare('SELECT model_choice FROM conversations WHERE id = ?').get(applied.json().id).model_choice !== LOCAL, 'an older profile does not bring the local model back');
  const boss = await call(withHook, admin, 'POST', '/api/conversations', { model: LOCAL });
  ok(boss.statusCode === 200 && db.prepare('SELECT model_choice FROM conversations WHERE id = ?').get(boss.json().id).model_choice === LOCAL, 'control: an admin can');
}
// The list of scheduled tasks holds their prompts and levels: admin only, in the hook and in the handler.
res = await call(withHook, user, 'GET', '/api/plannings');
ok(res.statusCode === 403, 'a user cannot list the scheduled tasks', String(res.statusCode));
res = await call(bare, user, 'GET', '/api/plannings');
ok(res.statusCode === 403, 'the plannings handler itself refuses a user', String(res.statusCode));
res = await call(withHook, admin, 'GET', '/api/plannings');
ok(res.statusCode === 200 && Array.isArray(res.json()), 'an admin lists the scheduled tasks', String(res.statusCode));

// ---- #669: in a chat that acts without asking a user only looks, stops and tidies up ----
{
  // Every registered route that writes and names a chat (in the path, the body or behind a question): refused unless it is
  // in this list. It is written out here on purpose: a new route is refused until somebody decides otherwise in both places.
  const CHAT = 'the-chat', SUB = 'the-item';
  const params = { id: CHAT, sub: SUB, action: 'steer', op: 'add', qid: 'q', lid: 'l', tid: 't', rule: 'r', message: '1', name: 'p.md', file: 'f' };
  const body = { conversation: CHAT, source: CHAT, text: 'do this', action: 'further', allow: true, answers: { a: 'b' }, message: 1 };
  const question = () => CHAT;
  const refusal = (r, openId, { p = params, b = body } = {}) => denies({ role: 'user' }, r.method, r.url, b, (id) => id === openId, p, question);
  const writes = seen.filter((r) => r.method !== 'GET' && chatsOf(r.url, params, body, question).includes(CHAT));
  const ALLOWED = ['POST /api/conversations/:id/stop', 'POST /api/conversations/:id/tasks/:tid/stop', 'POST /api/conversations/:id/workplan/stop',
    'DELETE /api/conversations/:id/queue/:qid', 'DELETE /api/conversations/:id/later/:lid', 'DELETE /api/conversations/:id/prefix-rules/:rule',
    'PATCH /api/conversations/:id', 'DELETE /api/conversations/:id', 'POST /api/conversations/:id/seen', 'PUT /api/conversations/:id/draft',
    'PUT /api/conversations/:id/tags', 'POST /api/conversations/:id/fork', 'POST /api/report', 'POST /api/issues/context'];
  const nameOf = (r) => `${r.method} ${r.url}`;
  const passed = [...new Set(writes.filter((r) => refusal(r, CHAT) === null).map(nameOf))].sort();
  ok(writes.length >= 30, 'the routes that write into a chat are found', String(writes.length));
  ok(passed.join() === [...ALLOWED].sort().join(), 'open chat: a user passes only the routes that stop or tidy up', passed.filter((x) => !ALLOWED.includes(x)).concat(ALLOWED.filter((x) => !passed.includes(x)).map((x) => `missing ${x}`)).join(', '));
  for (const needed of ['POST /api/conversations/:id/message', 'POST /api/conversations/:id/workplan/sub/:sub/:action', 'POST /api/conversations/:id/workplan/plan/:op', 'POST /api/conversations/:id/workplan/sub/:sub/answer',
    'POST /api/conversations/:id/workplan/further', 'POST /api/pending/act', 'POST /api/permission/:id', 'POST /api/conversations/:id/side-question', 'POST /api/conversations/:id/rewind', 'POST /api/conversations/:id/handoff', 'POST /api/workplans/:name/open', 'PATCH /api/conversations/:id/switches']) {
    const r = writes.find((x) => nameOf(x) === needed);
    ok(r && refusal(r, CHAT) === OPEN_REFUSED, `open chat: ${needed} is refused`, r ? String(refusal(r, CHAT)) : 'route not found');
  }
  const closed = writes.filter((r) => refusal(r, 'another-chat') === OPEN_REFUSED).map(nameOf);
  ok(closed.length === 0, 'control: in a chat that asks none of them is refused for this', closed.join(', '));
  ok(writes.every((r) => denies({ role: 'admin' }, r.method, r.url, body, () => true, params, question) === null), 'control: an admin passes all of them');

  // The routes that count only in the direction that stops, and an item that is open under a main chat that asks.
  const SUBROUTE = '/api/conversations/:id/workplan/sub/:sub/:action', ANSWER = '/api/conversations/:id/workplan/sub/:sub/answer';
  for (const [url, p, b, allowed] of /** @type {[string, any, any, boolean][]} */ ([
    [SUBROUTE, { action: 'stop' }, {}, true], [SUBROUTE, { action: 'pause' }, {}, true],
    [SUBROUTE, { action: 'steer' }, { text: 'x' }, false], [SUBROUTE, { action: 'resume' }, {}, false], [SUBROUTE, { action: 'new-action' }, {}, false], [SUBROUTE, {}, { action: 'stop' }, false],
    [ANSWER, {}, { action: 'deny' }, true], [ANSWER, {}, { action: 'deny', reason: '' }, true],
    [ANSWER, {}, { action: 'deny', reason: 'do this instead' }, false], [ANSWER, {}, { action: 'allow' }, false], [ANSWER, {}, {}, false],
    ['/api/permission/:id', {}, { allow: false }, true], ['/api/permission/:id', {}, { allow: false, answers: {} }, true],
    ['/api/permission/:id', {}, { allow: false, reason: 'do this instead' }, false], ['/api/permission/:id', {}, { allow: true }, false], ['/api/permission/:id', {}, { allow: true, answers: { q: 'free text' } }, false],
    ['/api/permission/:id', {}, { allow: 'false' }, false], ['/api/permission/:id', {}, null, false], ['/api/permission/:id', {}, { allow: true, via: 'notification' }, false],
    ['/api/pending/act', {}, { conversation: CHAT, action: 'deny' }, true], ['/api/pending/act', {}, { conversation: CHAT, action: 'allow' }, false],
    ...['handoff', 'compact', 'further', 'postpone', 'ignore'].map((action) => /** @type {[string, any, any, boolean]} */ (['/api/pending/act', {}, { conversation: CHAT, action }, false])),
  ])) {
    const own = { ...params, action: undefined, ...p };
    const got = refusal({ method: 'POST', url }, CHAT, { p: own, b });
    ok(allowed ? got === null : got === OPEN_REFUSED, `open chat: ${url} ${JSON.stringify(p)} ${JSON.stringify(b)} → ${allowed ? 'passes' : 'refused'}`, String(got));
    if (url.includes(':sub')) ok((refusal({ method: 'POST', url }, SUB, { p: own, b }) === null) === allowed, `the same when only the item is open → ${allowed ? 'passes' : 'refused'}`);
  }
  ok(denies({ role: 'user' }, 'POST', '/api/conversations/:id/added-later', {}, () => true, params) === OPEN_REFUSED, 'open chat: a route that does not exist yet is refused');

  // Through the real hook, for both ways a chat can be open; lowering the level opens the chat to its user again.
  const ruled = mkChat(user.id);
  agent.setAllRules(ruled, { [config.self.name]: 'free' }, null, admin.name);
  const again = mkChat(user.id, 'all');
  for (const [name, id] of [['Everything free', again], ['a free machine rule', ruled]]) {
    ok(agent.isOpen(id), `${name}: the chat counts as open`);
    for (const [method, url] of [['POST', 'workplan/plan/add'], ['POST', 'workplan/sub/x/steer'], ['POST', 'workplan/sub/x/answer'], ['POST', 'side-question'], ['POST', 'rewind'], ['POST', 'handoff'], ['POST', 'messages/1/check'], ['PATCH', 'switches']]) {
      const r = await call(withHook, user, method, `/api/conversations/${id}/${url}`, { text: 'x' });
      ok(r.statusCode === 403 && r.json().error === OPEN_REFUSED, `${name}: ${method} ${url} → 403`, `${r.statusCode} ${r.body.slice(0, 80)}`);
    }
    const r = await call(withHook, user, 'POST', '/api/pending/act', { conversation: id, action: 'compact' });
    ok(r.statusCode === 403, `${name}: the bell takes no action that works in the chat`, String(r.statusCode));
    ok((await call(withHook, user, 'POST', `/api/conversations/${id}/stop`, {})).statusCode === 200, `${name}: stopping works`);
    ok((await call(withHook, user, 'PATCH', `/api/conversations/${id}`, { title: 'mine' })).statusCode === 200, `${name}: a new title works`);
    const copy = (await call(withHook, user, 'POST', `/api/conversations/${id}/fork`, {})).json().id;
    ok(copy && !agent.isOpen(copy), `${name}: a fork starts without that freedom`, String(copy));
  }
  ok((await call(withHook, user, 'PATCH', `/api/conversations/${again}`, { level: 'ask' })).statusCode === 200 && !agent.isOpen(again), 'a user may lower the level of an open chat');
  ok((await call(withHook, user, 'PATCH', `/api/conversations/${again}/switches`, { watch: true })).statusCode === 200, 'and then works in it again');
}

console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
