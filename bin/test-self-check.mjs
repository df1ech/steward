// Trust self check (lib/self-check.js): every trust anchor that the service user could change is found (writable file,
// own file = may chmod, writable folder = may replace by rename, symlink to a writable target), root-owned anchors are
// not, the status line shows paths only to admins, `steward config check` names them, and the start-up alert
// (lib/self-check-routes.js alertOnStart) reaches the history and the phone once. The /api/status route gives role user
// no paths. Detection only: the check never changes a mode or owner.
// Usage: node bin/test-self-check.mjs   (temporary folders and database; reads root-owned system files only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser, routeApp } from './fixtures/harness.mjs';

const tmp = tempData('self-check');
const { ok, done } = counter();
const sc = await import('../lib/self-check.js');
const uid = process.getuid();
const asRoot = uid === 0;

// A fake installation in a temporary folder: everything in it belongs to the test user, so all of it is changeable.
const app = path.join(tmp, 'app');
const etc = path.join(tmp, 'etc-steward');
for (const d of ['bin', 'lib/agent', 'lib/a/b', 'public/js', 'node_modules/x', '.git/objects']) fs.mkdirSync(path.join(app, d), { recursive: true });
for (const f of ['server.js', 'bin/permission-mcp.mjs', 'bin/local-path-hook.mjs', 'lib/agent/approvals.js', 'lib/a/b/deep.js', 'public/js/x.js', 'node_modules/x/index.js', '.git/objects/1']) fs.writeFileSync(path.join(app, f), '//');
fs.mkdirSync(etc);
fs.writeFileSync(path.join(etc, 'steward.toml'), 'schema = 1\n');
const units = path.join(tmp, 'units');
fs.mkdirSync(path.join(units, 'svc.service.d'), { recursive: true });
for (const f of ['svc.service', 'svc.service.d/10-x.conf']) fs.writeFileSync(path.join(units, f), '[Service]');
const anchors = sc.trustAnchors({ appDir: app, configDir: etc, user: 'svc', helpers: { lever: '/nonexistent/steward-lever' }, node: process.execPath, unit: 'svc.service', unitFolders: [units] });
ok(['lib/a/b/deep.js', 'public/js/x.js', 'node_modules/x/index.js'].every((f) => anchors.includes(path.join(app, f))) && !anchors.some((p) => p.includes('.git/')), 'anchors: every file of the app, however deep, without the git history');
ok(['', 'svc.service', 'svc.service.d', 'svc.service.d/10-x.conf'].every((f) => anchors.includes(path.join(units, f))), 'anchors: the systemd unit with its drop-ins');
ok(sc.serviceUnit('0::/system.slice/steward.service\n') === 'steward.service' && sc.serviceUnit('0::/system.slice/steward.service/run\n') === 'steward.service' && sc.serviceUnit('0::/user.slice/session-1.scope\n') === null, 'the unit comes from the cgroup of the process');
ok(anchors.includes(path.join(app, 'bin/permission-mcp.mjs')) && anchors.includes(path.join(app, 'bin/local-path-hook.mjs')), 'anchors: the permission tool and the path hook');
ok(anchors.includes(etc) && anchors.includes(path.join(etc, 'steward.toml')), 'anchors: the config folder and every file in it');
ok(anchors.includes('/etc/sudoers.d/svc') && anchors.includes('/etc/sudoers.d') && anchors.includes('/nonexistent/steward-lever') && anchors.includes(process.execPath), 'anchors: sudoers file of the user, helpers, the node binary');
ok(new Set(anchors).size === anchors.length, 'anchors: no duplicates');

if (asRoot) console.log('SKIP the writability cases (running as root: the check does not apply)');
else {
  const st = sc.trustState(anchors, uid);
  const found = new Set(st.writable.map((x) => x.path));
  ok(found.has(path.join(app, 'server.js')) && found.has(path.join(app, 'bin/permission-mcp.mjs')) && found.has(path.join(etc, 'steward.toml')), 'own files are found', [...found].slice(0, 3).join(', '));
  ok(!found.has('/nonexistent/steward-lever') && st.checked < anchors.length, 'a missing helper is skipped, not reported');
  const closed = path.join(tmp, 'closed');
  fs.mkdirSync(closed);
  fs.writeFileSync(path.join(closed, 'svc'), '');
  fs.chmodSync(closed, 0);
  const shut = sc.trustState([closed, path.join(closed, 'svc')], uid);
  fs.chmodSync(closed, 0o700);
  ok(shut.checked === 1 && shut.writable[0]?.path === closed, 'a folder this user may not enter: no crash, and the folder itself is still judged', JSON.stringify(shut.writable));
  const ro = path.join(app, 'lib/agent/approvals.js');
  fs.chmodSync(ro, 0o444);
  ok(sc.writableReasons(ro, uid).includes('owned'), 'a read-only file of the user is still changeable (owner may chmod)', sc.writableReasons(ro, uid).join());
  ok(sc.writableReasons(ro, uid).includes('folder writable'), 'a writable folder lets a read-only file be replaced');
  // Root-owned system files: not changeable.
  const sys = ['/etc/passwd', '/usr/bin', process.execPath].filter((p) => { try { return fs.statSync(p).uid === 0; } catch { return false; } });
  ok(sys.length > 0 && sys.every((p) => sc.writableReasons(p, uid).length === 0), 'root-owned system files are not changeable', sys.join(', '));
  // A symlink that points into a writable place counts, even when the link sits in a root folder.
  const target = path.join(tmp, 'target.js');
  fs.writeFileSync(target, '//');
  const link = path.join(app, 'linked.js');
  fs.symlinkSync(target, link);
  ok(sc.writableReasons(link, uid).some((r) => r.startsWith('link target')), 'a symlink to a writable target is found');
  ok(sc.writableReasons('/etc/passwd', uid + 1).length === 0, 'a different uid: no ownership claim on root files');
  const clean = sc.trustState(sys, uid);
  ok(clean.writable.length === 0 && clean.checked === sys.length, 'only root-owned anchors → nothing writable');
  const okLine = sc.trustCheck({ state: clean });
  ok(okLine.state === 'ok' && okLine.id === 'trust' && okLine.w.n === sys.length, 'status line: ok with the count');
  const bad = sc.trustCheck({ admin: true, state: st });
  ok(bad.state === 'error' && bad.w.l.includes(path.join(app, 'bin')) && / and \d+ more$/.test(bad.w.l), 'status line for an admin: error, paths with reasons, the rest as a count', bad.w.l.slice(0, 160));
  const forUser = sc.trustCheck({ admin: false, state: st });
  ok(forUser.state === 'error' && forUser.w.l === '-' && !JSON.stringify(forUser).includes(tmp), 'status line for role user: error and count, no paths');
  const lines = sc.trustLines(st);
  ok(lines.length === Math.min(st.writable.length, 21) && lines.every((l) => l.startsWith('warning: trust: ')), 'config check lines: one warning per anchor');
  ok((fs.statSync(ro).mode & 0o777) === 0o444, 'the check changed no mode');
}
// One changeable file deep in lib/ is enough for the alarm.
if (!asRoot) {
  const sys = ['/etc/passwd'];
  const deep = sc.trustCheck({ state: sc.trustState([...sys, path.join(app, 'lib/a/b/deep.js')], uid) });
  ok(deep.state === 'error' && deep.w.n === 1 && deep.w.l.includes('deep.js'), 'one changeable file deep in lib/ gives an error', deep.w.l);
  const many = { root: false, user: 'svc', checked: 50, writable: Array.from({ length: 50 }, (_, i) => ({ path: `/x/${i}`, why: ['owned'] })) };
  ok(sc.trustLines(many).length === 21 && sc.trustLines(many).at(-1).endsWith('and 30 more'), 'config check does not print thousands of lines');
  // The CLI program: a warning of its own, not one of the anchors.
  const cli = path.join(tmp, 'claude');
  fs.writeFileSync(cli, '#!/bin/sh');
  const w = sc.cliProgramCheck({ bin: cli, uid }), hidden = sc.cliProgramCheck({ bin: cli, uid, admin: false });
  ok(w.state === 'warn' && w.w.p === cli && !JSON.stringify(hidden).includes(tmp), 'a CLI program of the user itself gives a warning, the path only to an admin');
  ok(sc.cliProgramCheck({ bin: '/usr/bin/env', uid }).state === 'ok' && sc.cliProgramCheck({ bin: '/nonexistent/claude', uid }).state === 'warn', 'one of root is fine, a missing one is not');
}
const list = (state, proposed = []) => sc.machinesCheck({ state: { file: '/etc/steward/machines.json', state, known: 3, proposed } });
ok(list('ok').state === 'ok' && list('missing').state === 'ok', 'machine list: present or absent is fine');
ok(list('untrusted').state === 'warn' && list('broken').state === 'warn' && list('ok', ['new box']).w.l === 'new box' && list('ok', ['new box']).state === 'warn', 'machine list: not of root, unreadable or with a proposed machine gives a warning');
ok(sc.warningLines([list('untrusted'), list('ok')]).join() === 'warning: Machine list: /etc/steward/machines.json is ignored: others than root can change it', 'config check says it in words');
ok(sc.trustCheck({ state: { root: true, user: 'root', checked: 0, writable: [] } }).text.includes('root'), 'as root: "not applicable" instead of a long list');

// ---- start-up alert ----
const { db } = await import('../lib/db.js');
const { alertOnStart } = await import('../lib/self-check-routes.js');
const sent = [];
const notify = (title, text) => sent.push(`${title}: ${text}`);
ok(alertOnStart({ state: { root: false, user: 'svc', checked: 3, writable: [] }, notify }) === null && sent.length === 0, 'alert: nothing when no anchor is writable');
ok(alertOnStart({ state: { root: true, user: 'root', checked: 0, writable: [] }, notify }) === null && sent.length === 0, 'alert: nothing as root');
const text = alertOnStart({ state: { root: false, user: 'svc', checked: 9, writable: ['/a', '/b', '/c', '/d', '/e'].map((p) => ({ path: p, why: ['owned'] })) }, notify });
ok(sent.length === 1 && /5 trust anchor/.test(text) && text.includes('/d') && !text.includes('/e'), 'alert: one notification naming at most four paths', text);
ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'security' AND text LIKE '%trust anchor%'").get().n === 1, 'alert: one security event in the history');

// ---- /api/status: the self-check lines, without paths for role user ----
{
  const { routes } = await import('../lib/status.js');
  const { app: web } = await routeApp(routes);
  const admin = makeUser(db, 'stadmin', 'admin');
  const user = makeUser(db, 'stuser', 'user');
  const get = async (cookie) => (await web.inject({ method: 'GET', url: '/api/status', headers: { cookie } })).json();
  const a = await get(admin.cookie), u = await get(user.cookie);
  const ids = (r) => r.checks.map((c) => c.id);
  ok(['trust', 'claude-cleanup', 'claude-rules'].every((id) => ids(a).includes(id)), 'status: trust, transcripts and rules lines', ids(a).join());
  const ut = u.checks.find((c) => c.id === 'trust');
  ok(ut && (ut.state === 'ok' || ut.w.l === '-'), 'status for role user: the trust line carries no paths', JSON.stringify(ut).slice(0, 200));
  ok(u.checks.every((c) => !c.action), 'status for role user: no fix buttons');
  ok((await web.inject({ method: 'GET', url: '/api/status' })).statusCode === 401, 'status without login → 401');
  await web.close();
}

done();
