// Guarded snapshot of ~/.claude.json (lib/claude-json-snapshot.js): only a real file is copied (no symlink, not too big,
// a JSON object with state worth keeping), copies are 0600 in a 0700 folder, identical content gives no new copy, the
// rotation keeps the newest and a run of bad versions never pushes a good copy out; "restore last good" only works while
// the live file is bad, keeps the bad one aside and is admin only. Reasons are codes: no content in any message.
// Usage: node bin/test-claude-json-snapshot.mjs   (temporary folders and database)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser, routeApp } from './fixtures/harness.mjs';

const tmp = tempData('claude-json-snapshot');
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const SRC = path.join(home, '.claude.json');
Object.assign(process.env, { STEWARD_HOME: home, STEWARD_CLAUDE_JSON: SRC });
const { ok, done } = counter();
const cj = await import('../lib/claude-json-snapshot.js');
const dir = path.join(tmp, 'copies');
const MARK = 'CONTENT-MARKER-4711';
const good = (n = 1) => JSON.stringify({ numStartups: n, projects: { '/w': { note: MARK, n } }, mcpServers: {} });
const mode = (p) => fs.statSync(p).mode & 0o777;

ok(cj.SNAPSHOT_DIR.startsWith(process.env.STEWARD_DATA) && cj.SNAPSHOT_DIR.endsWith('back-ups/claude-json'), 'copies live under <data>/back-ups/claude-json', cj.SNAPSHOT_DIR);

// ---- inspect: every rejection reason, never content ----
const reason = (text, setup) => { fs.rmSync(SRC, { force: true, recursive: true }); if (setup) setup(); else fs.writeFileSync(SRC, text); return cj.inspect(SRC); };
ok(reason(null, () => {}).reason === 'missing', 'missing file → missing');
ok(reason(null, () => { fs.writeFileSync(path.join(tmp, 'real.json'), good()); fs.symlinkSync(path.join(tmp, 'real.json'), SRC); }).reason === 'symlink', 'a symlink → symlink (not followed)');
ok(reason(null, () => fs.mkdirSync(SRC)).reason === 'not-file', 'a folder → not-file');
ok(reason(`{"projects":{},"x":"${'a'.repeat(cj.MAX_BYTES)}"}`).reason === 'too-large', 'over 32 MB → too-large');
const nj = reason(`{"projects": ${MARK}`);
ok(nj.reason === 'not-json' && !JSON.stringify(nj).includes(MARK), 'not JSON → not-json, without a quote from the file');
ok(reason('[1,2]').reason === 'not-object', 'an array → not-object');
ok(reason('{"numStartups":1,"hasCompletedOnboarding":true,"userID":"u"}').reason === 'onboarding-only', 'only onboarding keys → onboarding-only');
const fine = reason(good());
ok(fine.ok && fine.reason === null, 'a real file passes');
for (const k of cj.CORE_KEYS) ok(reason(JSON.stringify({ [k]: {} })).ok, `a file with only ${k} passes`);

// ---- snapshot ----
fs.writeFileSync(SRC, good(1));
let r = cj.snapshot({ src: SRC, dir, now: Date.UTC(2026, 0, 1, 10) });
ok(r.state === 'saved' && fs.readFileSync(r.file, 'utf8') === good(1), 'first round: a copy');
ok(mode(r.file) === 0o600 && mode(dir) === 0o700, 'copy 0600, folder 0700', `${mode(r.file).toString(8)} ${mode(dir).toString(8)}`);
ok(path.basename(r.file) === 'claude-json-20260101-100000-000.json', 'name with the UTC time', path.basename(r.file));
ok(cj.snapshot({ src: SRC, dir, now: Date.UTC(2026, 0, 1, 11) }).state === 'unchanged' && cj.list(dir).length === 1, 'same content: no second copy');
for (let i = 2; i <= 6; i++) { fs.writeFileSync(SRC, good(i)); cj.snapshot({ src: SRC, dir, keep: 3, now: Date.UTC(2026, 0, 1, 11 + i) }); }
const copies = cj.list(dir);
ok(copies.length === 3 && JSON.parse(fs.readFileSync(copies[0].file, 'utf8')).numStartups === 6 && JSON.parse(fs.readFileSync(copies[2].file, 'utf8')).numStartups === 4, 'rotation keeps the newest three', copies.map((c) => c.name).join());
for (const bad of ['', '{', '{"numStartups":9}']) {
  fs.writeFileSync(SRC, bad);
  r = cj.snapshot({ src: SRC, dir, keep: 1, now: Date.now() });
  ok(r.state === 'rejected' && !JSON.stringify(r).includes(MARK), `bad version ${JSON.stringify(bad)} → rejected (${r.reason})`);
}
ok(cj.list(dir).length === 3, 'bad versions removed no copy, even with keep 1');
fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
ok(cj.list(dir).length === 3, 'other files in the folder are not counted as copies');

// ---- status line ----
let line = cj.snapshotCheck({ src: SRC, dir });
ok(line.id === 'claude-json' && line.state === 'error' && line.w.r === 'onboarding-only' && line.action?.url === '/api/self-check/claude-json-restore', 'bad live file: error with the reason code and a restore button', JSON.stringify(line));
ok(!cj.snapshotCheck({ admin: false, src: SRC, dir }).action, 'role user: no restore button');
ok(!JSON.stringify(line).includes(MARK), 'the status line never contains content');

// ---- restore ----
fs.writeFileSync(copies[0].file, '{ damaged');
ok(cj.lastGood(dir).name === copies[1].name, 'lastGood skips a damaged copy');
const res = cj.restore({ src: SRC, dir, now: Date.UTC(2026, 0, 2) });
ok(res.restored === copies[1].name && JSON.parse(fs.readFileSync(SRC, 'utf8')).numStartups === 5 && mode(SRC) === 0o600, 'restore: the last good copy, 0600');
const kept = path.join(dir, 'rejected-20260102-000000-000.json');
ok(fs.existsSync(kept) && fs.readFileSync(kept, 'utf8') === '{"numStartups":9}' && mode(kept) === 0o600, 'restore: the bad file is kept aside (0600)');
let threw = '';
try { cj.restore({ src: SRC, dir }); } catch (e) { threw = e.message; }
ok(/valid/.test(threw), 'restore refuses while the live file is valid');
line = cj.snapshotCheck({ src: SRC, dir });
ok(line.state === 'ok' && !line.action && line.w.k === 3, 'valid file with copies: ok, no button', JSON.stringify(line));
ok(cj.snapshotCheck({ src: SRC, dir: path.join(tmp, 'none') }).state === 'warn', 'valid file without any copy: attention');
fs.rmSync(SRC);
threw = '';
try { cj.restore({ src: SRC, dir: path.join(tmp, 'none') }); } catch (e) { threw = e.message; }
ok(/no good copy/.test(threw) && !fs.existsSync(SRC), 'restore without a good copy: refused, nothing written');
ok(cj.restore({ src: SRC, dir }).restored && cj.inspect(SRC).ok, 'restore of a missing file works');
const creds = path.join(home, '.claude', '.credentials.json');
ok(!fs.existsSync(creds), '.credentials.json is never created or touched');

// ---- a valid file above the old limit of 1 MB is copied; above the limit there is no restore ----
{
  const d = path.join(tmp, 'large');
  fs.writeFileSync(SRC, JSON.stringify({ projects: { x: 'a'.repeat(2 * 1024 * 1024) } }));
  ok(cj.snapshot({ src: SRC, dir: d }).state === 'saved' && cj.snapshotCheck({ src: SRC, dir: d }).state === 'ok', 'a valid file of 2 MB is copied');
  const big = JSON.stringify({ projects: { x: 'a'.repeat(cj.MAX_BYTES) }, mcpServers: { added: {} } });
  fs.writeFileSync(SRC, big);
  const c = cj.snapshotCheck({ src: SRC, dir: d });
  ok(c.state === 'warn' && !c.action, 'too large: a warning without a restore button', JSON.stringify(c));
  const refused = (reason) => { try { cj.restore({ src: SRC, dir: d }); return false; } catch (e) { return e.message.includes(reason); } };
  ok(refused('too-large') && fs.statSync(SRC).size === big.length, 'too large: restore refuses, the file stays');
  fs.rmSync(SRC); fs.symlinkSync(path.join(tmp, 'real.json'), SRC);
  ok(!cj.snapshotCheck({ src: SRC, dir: d }).action && refused('symlink') && fs.lstatSync(SRC).isSymbolicLink(), 'a link: no button, restore refuses');
  fs.rmSync(SRC);
}

// ---- only the caches of the CLI changed: no new copy; next to the newest ones the last copy of every day, 14 days ----
{
  const d = path.join(tmp, 'days');
  const at = (day, hour) => Date.UTC(2026, 0, day, hour);
  const put = (n, now) => { fs.writeFileSync(SRC, JSON.stringify({ projects: { n }, cachedFeatureFlags: { t: now }, additionalModelCostsCache: now })); return cj.snapshot({ src: SRC, dir: d, keep: 3, now }).state; };
  ok(put(1, at(1, 1)) === 'saved' && put(1, at(1, 2)) === 'unchanged' && put(2, at(1, 3)) === 'saved', 'a change in cached* keys only gives no new copy');
  let n = 2;
  for (let day = 2; day <= 20; day++) for (const hour of [1, 2, 3, 4, 5]) put(++n, at(day, hour));
  const names = cj.list(d).map((x) => x.name.slice(12, 23));
  ok(names.slice(0, 3).join() === '20260120-05,20260120-04,20260120-03', 'the newest copies stay', names.join());
  ok(names.slice(3).join() === Array.from({ length: 13 }, (_, i) => `202601${String(19 - i).padStart(2, '0')}-05`).join(), 'and the last copy of each of the 13 days before');
}

// ---- routes: admin only ----
{
  const { routes } = await import('../lib/self-check-routes.js');
  const { app, db } = await routeApp((a) => routes(a)); // the real restore on STEWARD_CLAUDE_JSON = SRC and <data>/back-ups/claude-json
  const admin = makeUser(db, 'cjadmin', 'admin');
  const user = makeUser(db, 'cjuser', 'user');
  const post = (cookie) => app.inject({ method: 'POST', url: '/api/self-check/claude-json-restore', headers: cookie ? { cookie } : {}, payload: {} });
  fs.writeFileSync(SRC, good(7));
  ok(cj.snapshot().state === 'saved', 'a copy in the real snapshot folder');
  fs.writeFileSync(SRC, '{}');
  ok((await post(null)).statusCode === 401 && fs.readFileSync(SRC, 'utf8') === '{}', 'restore without login → 401, nothing written');
  ok((await post(user.cookie)).statusCode === 403 && fs.readFileSync(SRC, 'utf8') === '{}', 'restore by role user → 403, nothing written');
  const a = await post(admin.cookie);
  ok(a.statusCode === 200 && JSON.parse(fs.readFileSync(SRC, 'utf8')).numStartups === 7, 'restore by an admin → 200, file back');
  ok((await post(admin.cookie)).statusCode === 409, 'restore again while valid → 409');
  ok(db.prepare("SELECT COUNT(*) n FROM events WHERE text LIKE '%restored ~/.claude.json%'").get().n === 1, 'the restore is in the history');
  ok(db.prepare('SELECT COUNT(*) n FROM events WHERE text LIKE ? OR details LIKE ?').get(`%${MARK}%`, `%${MARK}%`).n === 0, 'no event contains content of the file');
  await app.close();
  const { routes: statusRoutes } = await import('../lib/status.js');
  const { app: web } = await routeApp(statusRoutes);
  const st = (await web.inject({ method: 'GET', url: '/api/status', headers: { cookie: admin.cookie } })).json();
  const line = st.checks.find((c) => c.id === 'claude-json');
  ok(line && line.state !== 'error' && !JSON.stringify(st).includes(MARK), 'the status page has the ~/.claude.json line, without content', JSON.stringify(line));
  await web.close();
}

done();
