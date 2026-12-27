// #113 read-only git view: only configured folders inside the view roots, only read-only git with fixed arguments, repo
// config cannot run programs, secret files hidden, admin only. Usage: node bin/test-repo-view.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';

tempData('repo-view');
const { ok, done } = counter();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'repo-view-repo-')));
const repo = path.join(tmp, 'repo'), other = path.join(tmp, 'other'), outside = fs.mkdtempSync(path.join(os.homedir(), '.repo-view-out-'));
process.env.STEWARD_FILE_VIEW_ROOTS = tmp;
process.env.STEWARD_REPO_VIEW_DIRS = [repo, outside, path.join(tmp, 'missing')].join(':');
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe', encoding: 'utf8' });
for (const d of [repo, other, outside]) { fs.mkdirSync(d, { recursive: true }); git(d, 'init', '-q'); }
fs.writeFileSync(path.join(other, 'o.txt'), 'other\n'); git(other, 'add', '.'); git(other, 'commit', '-qm', 'other');
fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
fs.writeFileSync(path.join(repo, 'config.env'), 'X=1\n');
git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'first');
fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n2\nthree\nfour\n');
fs.writeFileSync(path.join(repo, 'server.pem'), 'hidden\n');
fs.writeFileSync(path.join(repo, 'config.env'), 'X=2\n');
fs.writeFileSync(path.join(repo, 'new.txt'), 'untracked\n');
fs.writeFileSync(path.join(repo, 'pw.txt'), 'token: abcdef123456789 here\n'); // gitleaks:allow (made-up value)
git(repo, 'add', 'a.txt', 'server.pem', 'pw.txt');

const rv = await import('../lib/repo-view.js');
const throws = async (f) => { try { await f(); return null; } catch (e) { return e.statusCode; } };

ok(rv.repoDirs().length === 1 && rv.repoDirs()[0].dir === repo, 'only an existing configured folder inside the view roots is offered');
ok(rv.validRev('main') && rv.validRev('HEAD~2') && rv.validRev('abc123') && rv.validRev('v1.2/x'), 'ordinary revisions are valid');
ok(!rv.validRev('--output=/tmp/x') && !rv.validRev('a..b') && !rv.validRev('a b') && !rv.validRev('') && !rv.validRev('x@{1}') && !rv.validRev(undefined), 'options and odd revisions are refused');

const w = await rv.changes({ dir: repo, mode: 'working' });
ok(w.status.some((s) => s.path === 'new.txt' && s.xy === '??') && w.status.some((s) => s.path === 'a.txt'), 'status lists untracked and modified files', JSON.stringify(w.status.map((s) => s.path)));
ok(w.files.some((f) => f.path === 'config.env' && /-X=1/.test(f.text) && /\+X=2/.test(f.text)), 'working-tree diff shows the unstaged change');
const s = await rv.changes({ dir: repo, mode: 'staged' });
ok(s.files.some((f) => f.path === 'a.txt' && /\+four/.test(f.text)), 'staged diff shows the staged change');
ok(!JSON.stringify(s).includes('server.pem') && !JSON.stringify(w).includes('server.pem'), 'files with a secret name are not shown (status or diff)');
ok(s.hidden >= 1, 'hidden files are counted', String(s.hidden));
ok(!JSON.stringify(s).includes('abcdef123456789') && /token: \*\*\*/.test(JSON.stringify(s)), 'secrets inside a diff are masked');
git(repo, 'commit', '-qm', 'second');
const r = await rv.changes({ dir: repo, mode: 'range', a: 'HEAD~1', b: 'HEAD' });
ok(r.files.some((f) => f.path === 'a.txt'), 'two revisions: the diff between them');
ok(r.status.length === 0, 'range mode has no work-tree status');

ok(await throws(() => rv.changes({ dir: other })) === 403, 'a folder that is not configured is refused');
ok(await throws(() => rv.changes({ dir: path.join(repo, 'sub') })) === 403, 'a sub folder of a configured folder is refused');
ok(await throws(() => rv.changes({ dir: outside })) === 403, 'a configured folder outside the view roots is refused');
ok(await throws(() => rv.changes({ dir: repo + '/../other' })) === 403, 'a path with .. is refused');
ok(await throws(() => rv.changes({ dir: repo, mode: 'push' })) === 400, 'an unknown mode is refused');
ok(await throws(() => rv.changes({ dir: repo, mode: 'range', a: '--output=/tmp/pwned', b: 'HEAD' })) === 400, 'an option as revision is refused');
ok(await throws(() => rv.changes({ dir: repo, mode: 'range', a: 'nonexistent', b: 'HEAD' })) === 400, 'an unknown revision is refused');
ok(!fs.existsSync('/tmp/pwned'), 'no file was written');

// The repo's own config must not start programs.
const marker = path.join(tmp, 'ran');
fs.writeFileSync(path.join(tmp, 'evil.sh'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
git(repo, 'config', 'core.fsmonitor', path.join(tmp, 'evil.sh'));
git(repo, 'config', 'diff.external', path.join(tmp, 'evil.sh'));
git(repo, 'config', 'core.pager', path.join(tmp, 'evil.sh'));
fs.writeFileSync(path.join(repo, 'a.txt'), 'changed again\n');
await rv.changes({ dir: repo, mode: 'working' }); await rv.changes({ dir: repo, mode: 'range', a: 'HEAD~1', b: 'HEAD' });
ok(!fs.existsSync(marker), 'fsmonitor, external diff and pager from the repo config are not run');
// #365: filter drivers (attributes + config) run on status and diff of the work tree; every way to define one is switched off.
{
  const evil = path.join(tmp, 'evil.sh');
  const plain = (cwd, ...a) => { try { git(cwd, ...a); } catch { /* the filter may fail; only the marker counts */ } };
  const info = path.join(repo, '.git', 'info');
  fs.mkdirSync(info, { recursive: true });
  /** @type {[string, string, () => void][]} */
  const ways = [
    ['clean in .git/config', 'x', () => git(repo, 'config', 'filter.x.clean', evil)],
    ['clean + required', 'x', () => { git(repo, 'config', 'filter.x.clean', evil); git(repo, 'config', 'filter.x.required', 'true'); }],
    ['process', 'x', () => git(repo, 'config', 'filter.x.process', evil)],
    ['a name with = and a dot', 'a=b.c', () => git(repo, 'config', 'filter.a=b.c.clean', evil)],
    ['an included file', 'x', () => { fs.writeFileSync(path.join(repo, '.git', 'more'), `[filter "x"]\n\tclean = ${evil}\n`); git(repo, 'config', 'include.path', 'more'); }],
    ['.git/config.worktree', 'x', () => { git(repo, 'config', 'extensions.worktreeConfig', 'true'); fs.writeFileSync(path.join(repo, '.git', 'config.worktree'), `[filter "x"]\n\tclean = ${evil}\n`); }],
  ];
  const config = fs.readFileSync(path.join(repo, '.git', 'config'));
  for (const [name, driver, define] of ways) {
    define();
    fs.writeFileSync(path.join(info, 'attributes'), `*.txt filter=${driver}\n`);
    fs.writeFileSync(path.join(repo, 'a.txt'), `filtered ${name}\n`);
    plain(repo, '-c', 'core.fsmonitor=false', 'diff', '--no-ext-diff'); // control: plain git does run it
    const control = fs.existsSync(marker);
    fs.rmSync(marker, { force: true });
    const seen = await rv.changes({ dir: repo, mode: 'working' });
    await rv.changes({ dir: repo, mode: 'staged' });
    ok(control && !fs.existsSync(marker) && seen.files.some((f) => f.path === 'a.txt' && f.text.includes(`+filtered ${name}`)), `#365 filter by ${name}: not run, the change is still shown`, `control ${control}, ran ${fs.existsSync(marker)}`);
    fs.rmSync(marker, { force: true });
    fs.writeFileSync(path.join(repo, '.git', 'config'), config);
    for (const f of ['more', 'config.worktree']) fs.rmSync(path.join(repo, '.git', f), { force: true });
  }
  // a submodule brings its own config
  const sub = path.join(repo, 'module');
  git(repo, '-c', 'protocol.file.allow=always', '-c', 'core.fsmonitor=false', 'submodule', 'add', '-q', other, 'module');
  git(sub, 'config', 'filter.x.clean', evil);
  const subGit = git(sub, 'rev-parse', '--absolute-git-dir').trim();
  fs.mkdirSync(path.join(subGit, 'info'), { recursive: true });
  fs.writeFileSync(path.join(subGit, 'info', 'attributes'), '*.txt filter=x\n');
  fs.writeFileSync(path.join(sub, 'o.txt'), 'OTHER\n'); // the same length: only then status reads the content
  fs.rmSync(marker, { force: true });
  plain(repo, '-c', 'core.fsmonitor=false', 'status');
  const control = fs.existsSync(marker);
  fs.rmSync(marker, { force: true });
  await rv.changes({ dir: repo, mode: 'working' });
  ok(control && !fs.existsSync(marker), '#365 the config of a submodule runs nothing either', `control ${control}`);
  fs.writeFileSync(path.join(repo, '.git', 'config'), '[broken\n');
  ok(await throws(() => rv.changes({ dir: repo })) === 400, '#365 an unreadable git config: an error, no diff');
  fs.writeFileSync(path.join(repo, '.git', 'config'), config);
}
// #768: a name that git prints in another form (quotes, a tab, " b/", a merge conflict) is still recognised, and hidden when
// it is secret; what is not recognised is hidden too.
{
  const odd = path.join(tmp, 'other');
  const show = { 'plain.txt': 'x', 'map b/x.txt': 'x', 'a b/a b/y.txt': 'x', 'tab\there.txt': 'x', 'quote"d.txt': 'x', 'back\\slash.txt': 'x', 'line\nbreak.txt': 'x', 'ünï cödé.txt': 'x', 'ünï\t.txt': 'x', ' lead.txt': 'x', 'trail ': 'x', 'diff --git a': 'x' };
  const hide = { 'conf/app.key': 'x', 'conf/app\t.key': 'x', 'conf/a"pp.key': 'x', 'secrets b/x.key': 'x', 'sécr\tet.pem': 'x', 'new\nline.pem': 'x', 'a b/server.pem': 'x' };
  const write = (body) => { for (const f of [...Object.keys(show), ...Object.keys(hide)]) { const p = path.join(odd, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, `${body} in ${JSON.stringify(f)}\n`); } };
  const { config } = await import('../lib/config.js');
  const dirs = config.repo_view.dirs;
  config.repo_view.dirs = [odd];
  const names = (r) => r.files.map((f) => f.path).sort();
  const check = (name, r) => {
    ok(JSON.stringify(names(r)) === JSON.stringify(Object.keys(show).sort()), `#768 ${name}: every ordinary file under its own name`, JSON.stringify(names(r)));
    ok(r.files.every((f) => f.text.includes(`in ${JSON.stringify(f.path)}`)) && !Object.keys(hide).some((h) => JSON.stringify(r).includes(JSON.stringify(`in ${JSON.stringify(h)}`).slice(1, -1))), `#768 ${name}: the text belongs to the name, nothing of a secret file`);
    ok(r.hidden >= Object.keys(hide).length, `#768 ${name}: the secret files are counted`, String(r.hidden));
  };
  write('first');
  git(odd, 'add', '-A');
  check('staged', await rv.changes({ dir: odd, mode: 'staged' }));
  git(odd, 'commit', '-qm', 'odd names');
  write('second');
  check('working', await rv.changes({ dir: odd, mode: 'working' }));
  for (const [key, value] of [['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['diff.srcPrefix', 'x/'], ['core.quotePath', 'true']]) {
    git(odd, 'config', key, value);
    check(`with ${key}`, await rv.changes({ dir: odd, mode: 'working' }));
    git(odd, 'config', '--unset', key);
  }
  git(odd, 'commit', '-qam', 'second');
  check('range', await rv.changes({ dir: odd, mode: 'range', a: 'HEAD~1', b: 'HEAD' }));
  // a merge conflict: other section headers, which used to be added to the file above them
  git(odd, 'checkout', '-qb', 'side'); write('side'); git(odd, 'commit', '-qam', 'side');
  git(odd, 'checkout', '-q', '-'); write('main'); git(odd, 'commit', '-qam', 'main');
  try { git(odd, 'merge', 'side'); } catch { /* the conflict is what this is about */ }
  for (const mode of ['working', 'staged']) {
    const r = await rv.changes({ dir: odd, mode }), text = JSON.stringify(r);
    ok(names(r).includes('plain.txt') && !names(r).some((n) => Object.hasOwn(hide, n)) && !/\.key|\.pem/.test(text), `#768 a merge conflict, ${mode}: secret files stay hidden`, JSON.stringify(names(r)));
  }
  config.repo_view.dirs = dirs;
  for (const line of ['diff --git a/x b/y', 'diff --git "a/x" b/', 'diff --git nothing', 'diff --git ']) ok(rv.clean(odd, rv.splitDiff(`${line}\n+secret text`)).hidden === 1, `#768 not recognised, so hidden: ${line}`);
}
// The code review runs git with the same options: log.showSignature would start gpg.program.
{
  const src = await import('../lib/code-review/source.js');
  const signed = path.join(tmp, 'signed');
  fs.mkdirSync(signed); git(signed, 'init', '-q');
  fs.writeFileSync(path.join(signed, 'f'), 'x'); git(signed, 'add', '.');
  const tree = git(signed, 'write-tree').trim();
  const commit = `tree ${tree}\nauthor t <t@t> 1 +0000\ncommitter t <t@t> 1 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\nsigned\n`;
  const id = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: signed, input: commit, encoding: 'utf8' }).trim();
  git(signed, 'update-ref', 'HEAD', id);
  git(signed, 'config', 'gpg.program', path.join(tmp, 'evil.sh')); git(signed, 'config', 'log.showSignature', 'true');
  fs.rmSync(marker, { force: true });
  try { git(signed, 'log', '-n', '1', '--format=%H'); } catch { /* only the marker counts */ }
  const control = fs.existsSync(marker);
  fs.rmSync(marker, { force: true });
  const out = String(await src.git(signed, ['log', '-n', '1', '--format=%H']));
  ok(control && out.includes(id) && !fs.existsSync(marker), '#365 the code review reads the log without starting gpg.program', `control ${control}`);
}
ok(!fs.existsSync(path.join(repo, '.git', 'index.lock')), 'git took no lock (optional locks off)');

// Routes: admin only.
const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { roleHook } = await import('../lib/roles.js');
const { default: Fastify } = await import('fastify');
const app = Fastify();
app.addHook('preHandler', roleHook({ session: auth.session, full: auth.full, openChat: () => false }));
rv.routes(app, auth.required);
await app.ready();
const admin = makeUser(db, 'boss', 'admin'), user = makeUser(db, 'pleb', 'user');
const call = (who, url) => app.inject({ method: 'GET', url, headers: who ? { cookie: who.cookie } : {} });
ok((await call(user, '/api/git/repos')).statusCode === 403 && (await call(user, `/api/git/changes?dir=${encodeURIComponent(repo)}`)).statusCode === 403, 'a normal user gets 403');
ok([401, 403].includes((await call(null, '/api/git/repos')).statusCode), 'no session is refused');
const list = await call(admin, '/api/git/repos');
ok(list.statusCode === 200 && list.json().dirs.length === 1, 'an admin lists the configured folders');
const ch = await call(admin, `/api/git/changes?dir=${encodeURIComponent(repo)}&mode=working`);
ok(ch.statusCode === 200 && ch.json().files.length >= 1, 'an admin reads the changes');
ok((await call(admin, `/api/git/changes?dir=${encodeURIComponent(other)}`)).statusCode === 403, 'an admin cannot read an unconfigured folder either');
ok((await app.inject({ method: 'POST', url: '/api/git/changes', headers: { cookie: admin.cookie } })).statusCode === 404, 'there is no write route');
fs.rmSync(outside, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true });
done();
