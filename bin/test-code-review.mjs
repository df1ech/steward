// gemini-review: skip  (this test holds fake secrets on purpose)
// Gemini code review (lib/code-review.js, lib/code-review/*.js, lib/forgejo-extra.js): source selection (allowlist,
// exclude list before the diff, realpath/symlinks, refs after "--"), git range and copy diffs with new-file line
// numbers, splitting, the local pre-scan of all parts, the Gemini calls (argv), triage without tools, fingerprints,
// tickets (order, labels, duplicates open/closed, limit, secrets, @-neutralising, retry after a failure, "anyway"),
// admin only, consent, daily limit, one at a time, cancel, the restart recovery, file modes, no code on disk or in events.
// Usage: node bin/test-code-review.mjs   (throwaway data, git repo, copies, fake wrapper/scrubber/Claude/Forgejo)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';
import { codeReviewForgejo } from './fixtures/code-review-forgejo.mjs';
import { codeReviewFakes } from './fixtures/code-review-fakes.mjs';
const tmp = tempData('code-review');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const cred = fs.mkdtempSync(path.join(os.tmpdir(), 'code-review-cred-'));
fs.writeFileSync(path.join(cred, 'forgejo-token'), 'fake-forgejo-token-for-tests\n');
process.env.CREDENTIALS_DIRECTORY = cred;

// ---------- fake Forgejo (bin/fixtures/code-review-forgejo.mjs) ----------
const { forge, close: closeForgejo, url: forgejoUrl } = await codeReviewForgejo();
process.env.STEWARD_FORGEJO_URL = forgejoUrl;
process.env.STEWARD_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'code-review-cfg-'));
fs.copyFileSync(path.join(ROOT, 'bin/fixtures/config/steward.toml'), path.join(process.env.STEWARD_CONFIG_DIR, 'steward.toml'));
fs.appendFileSync(path.join(process.env.STEWARD_CONFIG_DIR, 'steward.toml'), '\n[forgejo]\nallow_insecure = true\nrepos = ["projecten/other"]\n');

// ---------- fakes: wrapper, scrubber, Claude (bin/fixtures/code-review-fakes.mjs) ----------
const { ORDER, W_QUEUE, W_CALLS, S_MODE, C_QUEUE, C_CALLS, wrapper, scrub, claude, queue, lines, reset } = codeReviewFakes(tmp);

// ---------- a git project ----------
const G = path.join(tmp, 'proj');
const gitc = (...a) => execFileSync('git', ['-C', G, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
const put = (rel, text, root = G) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const numbered = (prefix, n) => Array.from({ length: n }, (_, i) => `const ${prefix}${i + 1} = ${i + 1};`).join('\n') + '\n';
fs.mkdirSync(G);
execFileSync('git', ['init', '-q', '-b', 'main', G]);
put('lib/a.js', numbered('a', 20));
put('lib/b.js', numbered('b', 5));
put('lib/r1.js', numbered('r', 30));
put('.env', 'X=1\n');
put('tests/fixtures/f.js', 'const f = 1;\n');
put('bin/tool', '#!/usr/bin/env python3\nprint(1)\n');
gitc('add', '-A'); gitc('commit', '-qm', 'one');
const aNew = numbered('a', 20).split('\n');
aNew[4] = 'const a5 = UNIQUE_CODE_MARKER + 5;'; aNew[11] = 'const a12 = parse(input); // @someone look';
put('lib/a.js', aNew.join('\n'));
put('lib/c.js', 'export const c = 1;\nexport const d = 2;\n');
fs.rmSync(path.join(G, 'lib/b.js'));
fs.renameSync(path.join(G, 'lib/r1.js'), path.join(G, 'lib/r2.js'));
put('lib/r2.js', numbered('r', 30).replace('const r15 = 15;', 'const r15 = fifteen();'));
put('.env', 'X=2\n');
put('tests/fixtures/f.js', 'const f = 2;\n');
fs.symlinkSync('/etc/passwd', path.join(G, 'lib/link.js'));
put('lib/skip.js', '// gemini-review: skip\nconst s = 1;\n');
put('lib/min.js', `const m = "${'x'.repeat(10_050)}";\n`);
put('bin/tool', '#!/usr/bin/env python3\nprint(2)\n');
put('bin/pyver', '#!/usr/bin/python3 -I\nprint(3)\n');
put('bin/fakesh', '#!/usr/bin/kshell\nx\n');
put('bin/noshebang', 'just text\n');
put('img.png', 'not really\n');
gitc('add', '-A'); gitc('commit', '-qm', 'two');
put('lib/a.js', 'WORKTREE_ONLY_CHANGE\n'); // the review must use the end commit, never the working tree

// ---------- a copy project (voor-V holds V-1) ----------
const LIVE = path.join(tmp, 'live'), COPIES = path.join(tmp, 'copies');
put('VERSION', '1.2\n', LIVE); put('lib/x.js', numbered('x', 12).replace('const x7 = 7;', 'const x7 = seven();'), LIVE); put('lib/new.js', 'const n = 1;\n', LIVE);
put('node_modules/dep/index.js', 'evil();\n', LIVE);
put('voor-1.2/VERSION', '1.1\n', COPIES); put('voor-1.2/lib/x.js', numbered('x', 12), COPIES); put('voor-1.2/lib/gone.js', 'const g = 1;\n', COPIES);
put('voor-config-x/VERSION', '1.0\n', COPIES);

const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { roleHook } = await import('../lib/roles.js');
const agent = await import('../lib/agent.js');
const cr = await import('../lib/code-review.js');
const src = await import('../lib/code-review/source.js');
const triage = await import('../lib/code-review/triage.js');
const tickets = await import('../lib/code-review/tickets.js');
const { routes: chatRoutes } = await import('../lib/chat-routes.js');
const { config } = await import('../lib/config.js');
const { default: Fastify } = await import('fastify');

const DATA = path.join(tmp, 'cr-data');
const PROJECTS = {
  proj: { label: 'Proj', enabled: true, path: G, source: 'git', forgejo_repo: 'projecten/proj', forgejo_repo_private_checked: '2026-12-23', exclude: [], extensions: [] },
  copy: { label: 'Copy', enabled: true, path: LIVE, source: 'copy', copies_dir: COPIES, forgejo_repo: null, exclude: [], extensions: [] },
};
const base = { command: wrapper, scrub_command: scrub, claude_bin: claude, data_dir: DATA, project: PROJECTS, reviews_per_day: 100, review_timeout: 20, claude_timeout: 20 };

const app = Fastify();
app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
chatRoutes(app);
await app.ready();
const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const call = (who, method, url, payload = method === 'GET' ? undefined : {}) => app.inject({ method, url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json' } });
const mode = (p) => fs.statSync(p).mode & 0o777;

// ---------- config schema ----------
ok(config.code_review && config.code_review.command === null && config.code_review.calls_max === 6 && config.code_review.tickets_max === 15
  && config.code_review.reviews_per_day === 3 && config.code_review.data_dir.endsWith('/code-review'), 'config: code_review defaults (off without command)');

// ---------- off ----------
let res = await call(admin, 'GET', '/api/code-review');
ok(res.statusCode === 200 && res.json().available === false && Object.keys(res.json()).length === 1, 'without a command: available false and nothing else (UI hidden)');
ok((await call(admin, 'POST', '/api/code-review/start', { project: 'proj', scope: { kind: 'last' }, confirm: true })).statusCode === 404, 'start while off → 404');
cr.inject({ ...base, command: path.join(tmp, 'missing') });
ok(!cr.available(), 'a missing tool = off');
cr.inject({ ...base, project: {} });
ok(!cr.available(), 'no project configured = off');
cr.inject(base);
ok(cr.available(), 'tool + project = on');
ok((await call(alice, 'GET', '/api/code-review')).statusCode === 403 && (await call(alice, 'POST', '/api/code-review/start', {})).statusCode === 403, 'admin only');

// ---------- source: paths, globs, reading ----------
ok(['../x', '/etc/passwd', '-x', 'a/../../b', 'a/\u0001', ''].every((p) => src.cleanRel(p) === null) && src.cleanRel('./lib/a.js') === 'lib/a.js', 'cleanRel refuses traversal, absolute, option-like and control characters');
const ex = src.excluder(['docs/**']);
ok(['node_modules/x/a.js', 'lib/node_modules/a.js', '.env', 'a/.env.local', 'tests/unit/fixtures/a.js', 'k/server.key', 'data/a.js', 'db.sqlite', 'docs/a.js', 'lib/api_token.js'].every((p) => ex(p))
  && !ex('lib/a.js') && ex('node_modules', true), 'exclude list: built-in + project globs, folders too');
const realG = fs.realpathSync(G);
ok(src.readSafe(realG, 'lib/link.js').skip === 'symlink', 'a symlink is not followed (O_NOFOLLOW)');
fs.mkdirSync(path.join(tmp, 'outside')); put('o.js', 'const o = 1;\n', path.join(tmp, 'outside'));
fs.symlinkSync(path.join(tmp, 'outside'), path.join(G, 'linkdir'));
ok(src.readSafe(realG, 'linkdir/o.js').skip === 'outside-project' && src.inside(realG, 'linkdir') === null, 'a symlinked folder that leaves the project is refused (realpath)');
let threw = null;
try { src.selectPath(realG, '../outside', ex, src.DEFAULT_EXTENSIONS); } catch (e) { threw = e; }
ok(threw?.statusCode === 400, 'a path with .. is refused', threw?.message);
let sel = src.selectPath(realG, '', src.excluder([]), src.DEFAULT_EXTENSIONS);
const skippedOf = (s) => Object.fromEntries(s.skipped.map((x) => [x.path, x.reason]));
let sk = skippedOf(sel);
ok(sel.blocks.has('lib/c.js') && sel.blocks.has('bin/tool') && !sel.blocks.has('.env') && !sel.blocks.has('tests/fixtures/f.js') && !sel.blocks.has('o.js') && ![...sel.blocks.keys()].some((k) => k.startsWith('linkdir'))
  && sk['lib/link.js'] === 'symlink' && sk['lib/skip.js'] === 'opt-out' && sk['lib/min.js'] === 'long-lines' && sk['bin/noshebang'] === 'extension' && sk['img.png'] === 'extension' && sk.linkdir === 'symlink',
'whole folder: allowed source only; symlinks, opt-out, minified, no shebang, other extensions listed as skipped', JSON.stringify(sk));
fs.rmSync(path.join(G, 'linkdir'));
const nonUtf = path.join(G, 'lib', 'latin.js'); fs.writeFileSync(nonUtf, Buffer.from([0x63, 0x6f, 0x6e, 0x73, 0x74, 0x20, 0xe9, 0x0a]));
ok(src.readSafe(realG, 'lib/latin.js').skip === 'not-utf8' && src.checkText(Buffer.from('a\0b')).skip === 'binary', 'non-UTF-8 and binary files are skipped');
fs.rmSync(nonUtf);

// ---------- source: git range ----------
for (const bad of ['--output=/tmp/x', 'HEAD..x', 'a b', '-n']) {
  threw = null;
  try { await src.commitOf(realG, bad); } catch (e) { threw = e; }
  ok(threw instanceof src.SourceError, `git ref ${JSON.stringify(bad)} is refused`);
}
sel = await src.selectGit(realG, 'HEAD~1', 'HEAD', src.excluder([]), src.DEFAULT_EXTENSIONS);
sk = skippedOf(sel);
const blk = sel.blocks.get('lib/a.js');
const text = src.blockLines(blk).join('\n');
ok(/^ {4}5\+\|const a5 = UNIQUE_CODE_MARKER \+ 5;$/m.test(text) && /^ {3}12\+\|const a12/m.test(text) && /^ {5}-\|const a5 = 5;$/m.test(text) && /^ {4}6 \|const a6 = 6;$/m.test(text),
  'git diff: new-file line numbers on added and context lines, removed lines without a number', text.split('\n').slice(0, 6).join(' / '));
ok(sel.blocks.get('lib/b.js')?.status === 'deleted' && src.blockLines(sel.blocks.get('lib/b.js'))[0] === '(deleted)', 'a deleted file is "(deleted)" without lines');
ok(sel.blocks.has('bin/pyver') && !sel.blocks.has('bin/fakesh') && skippedOf(sel)['bin/fakesh'] === 'extension', 'shebang scripts: #!/usr/bin/python3 -I in, an unknown interpreter out');
ok(sel.blocks.has('lib/r2.js') && !sel.blocks.has('lib/r1.js') && sel.blocks.get('lib/c.js').status === 'added' && sel.blocks.has('bin/tool'), 'rename under the new path (-M), added file, script with shebang');
ok(!sel.blocks.has('.env') && sk['.env'] === 'excluded' && sk['tests/fixtures/f.js'] === 'excluded' && sk['lib/link.js'] === 'symlink' && sk['lib/skip.js'] === 'opt-out' && sk['lib/min.js'] === 'long-lines' && sk['bin/noshebang'] === 'extension',
  'git range: excluded files never reach the diff; symlink, opt-out, minified, no shebang listed', JSON.stringify(sk));
ok(sel.contents.get('lib/a.js').includes('UNIQUE_CODE_MARKER') && !sel.contents.get('lib/a.js').includes('WORKTREE_ONLY'), 'contents for the triage come from the end commit, not the working tree');

// ---------- source: copy diff ----------
const realLive = fs.realpathSync(LIVE), realCopies = fs.realpathSync(COPIES);
const cv = src.copyVersions(realCopies, '1.2');
ok(cv.list.join() === '1.2' && cv.contains.get('1.1') === 'voor-1.2' && !cv.contains.has('1.0'), 'copies: only voor-<version> folders count (voor-config-… not)', JSON.stringify(cv.list));
const ctmp = fs.mkdtempSync(path.join(tmp, 'ct-'));
sel = await src.selectCopy(path.join(realCopies, 'voor-1.2'), realLive, ctmp, src.excluder([]), src.DEFAULT_EXTENSIONS);
const xt = src.blockLines(sel.blocks.get('lib/x.js')).join('\n');
ok(/^ {4}7\+\|const x7 = seven\(\);$/m.test(xt) && /^ {5}-\|const x7 = 7;$/m.test(xt) && sel.blocks.get('lib/new.js')?.status === 'added' && sel.blocks.get('lib/gone.js')?.status === 'deleted'
  && !sel.blocks.has('VERSION') && ![...sel.blocks.keys()].some((k) => k.includes('node_modules')), 'copy diff: line numbers of the new file, added and deleted files, node_modules never read', xt.split('\n').slice(0, 4).join(' / '));
ok(fs.readdirSync(ctmp).length === 0, 'the temp copies of a copy diff are removed');

// ---------- split + estimate ----------
const many = new Map();
for (let i = 0; i < 5; i++) many.set(`f${i}.js`, { path: `f${i}.js`, status: 'whole', lines: Array.from({ length: 40 }, (_, k) => ({ n: k + 1, op: ' ', text: 'x'.repeat(40) })) });
many.set('big.js', { path: 'big.js', status: 'whole', lines: Array.from({ length: 300 }, (_, k) => ({ n: k + 1, op: ' ', text: 'y'.repeat(40) })) });
const parts = src.split(many, 4000);
ok(parts.every((p) => Buffer.byteLength(p.text) <= 4000) && parts.every((p) => p.text.startsWith('=== file: ')) && parts.filter((p) => p.files.includes('big.js')).length > 2
  && parts.filter((p) => p.files.includes('big.js')).every((p) => p.files.length === 1), 'split: every part within the limit; a big file in pieces with its marker', String(parts.length));
const est = src.estimate(parts);
ok(est.calls === parts.length && est.tokens > 13_600 * parts.length && est.quotaPercent > 0, 'estimate: calls, tokens and quota');

// ---------- fingerprint ----------
const contentsA = new Map([['a.js', 'x\ny\nreturn null;\nz\nw\n']]), contentsB = new Map([['a.js', 'new\nx\ny\nreturn null;\nz\nw\n']]);
const fa = triage.fingerprint({ file: 'a.js', line: 3, title: 'one', severity: 'high' }, contentsA, new Map());
ok(fa === triage.fingerprint({ file: 'a.js', line: 3, title: 'other title', severity: 'low' }, contentsA, new Map()), 'fingerprint ignores the title and the severity');
ok(fa === triage.fingerprint({ file: 'a.js', line: 4 }, contentsB, new Map()), 'fingerprint follows the code when it moves down a line');
ok(fa !== triage.fingerprint({ file: 'a.js', line: 3 }, new Map([['a.js', 'q\ny\nreturn null;\nz\nw\n']]), new Map()) && fa !== triage.fingerprint({ file: 'b.js', line: 3 }, new Map([['b.js', 'x\ny\nreturn null;\nz\nw\n']]), new Map()),
  'fingerprint differs for other context or another file (±2 lines, so "return null;" alone does not collide)');
ok(tickets.safeTitle('Fix @admin #12\nnow') === 'Fix admin # 12 now' && tickets.fenced('a ``` b @x').startsWith('````text\n') && tickets.fenced('@x').includes('@\u200bx'), 'titles lose @ and #N links; bodies go in a fence longer than any inside, @ neutralised');

// ---------- consent, preview ----------
const DIGEST = async (scope, project) => (await call(admin, 'POST', '/api/code-review/preview', { project, scope })).json().digest;
const START = async (scope = { kind: 'last' }, project = 'proj') => call(admin, 'POST', '/api/code-review/start', { project, scope, digest: await DIGEST(scope, project), confirm: true });
const wait = async () => ok(await cr.settle(20_000), 'the review ended in time');
const view = async (id, project = 'proj') => (await call(admin, 'GET', `/api/code-review/projects/${project}/reviews/${id}`)).json();
reset();
res = await call(admin, 'GET', '/api/code-review');
ok(res.json().available && res.json().projects.length === 2 && res.json().projects[0].consent === null && res.json().neverSent.length > 3, 'overview: projects, no consent yet, the never-sent list');
res = await START();
ok(res.statusCode === 403 && /not been allowed/.test(res.json().error), 'start without consent → 403');
res = await call(admin, 'POST', '/api/code-review/projects/proj/consent', { allow: true });
ok(res.statusCode === 200 && res.json().consent.by === 'boss' && mode(path.join(DATA, 'consent.json')) === 0o600 && mode(DATA) === 0o700, 'consent stored per project (0600 in a 0700 folder)');
ok((await call(admin, 'POST', '/api/code-review/projects/nope/consent', { allow: true })).statusCode === 404 && (await call(admin, 'POST', '/api/code-review/projects/..%2Fx/consent', { allow: true })).statusCode === 404, 'unknown or bad project names → 404');
// #208: a consent file from before 1.70 is read and renamed once; both present → the new one wins and the old stays.
fs.renameSync(path.join(DATA, 'consent.json'), path.join(DATA, 'toestemming.json'));
res = await call(admin, 'GET', '/api/code-review');
ok(res.json().projects.find((x) => x.id === 'proj')?.consent?.by === 'boss' && fs.existsSync(path.join(DATA, 'consent.json')) && !fs.existsSync(path.join(DATA, 'toestemming.json')), '#208: the old toestemming.json is migrated to consent.json (consent kept)');
fs.writeFileSync(path.join(DATA, 'toestemming.json'), '{}');
res = await call(admin, 'GET', '/api/code-review');
ok(res.json().projects.find((x) => x.id === 'proj')?.consent?.by === 'boss' && fs.existsSync(path.join(DATA, 'toestemming.json')), '#208: migration is idempotent and never overwrites the new file');
fs.rmSync(path.join(DATA, 'toestemming.json'));
{ // copies: before-V is the name, voor-V (root helper, older copies) still works, before-V wins
  const cd = fs.mkdtempSync(path.join(os.tmpdir(), 'copies-')); const mk = (n, v) => { fs.mkdirSync(path.join(cd, n)); fs.writeFileSync(path.join(cd, n, 'VERSION'), `${v}\n`); };
  mk('voor-1.2', '1.1'); mk('before-1.3', '1.2'); mk('voor-1.3', '1.2');
  const cv2 = src.copyVersions(cd, '1.3');
  ok(cv2.list.join() === '1.3,1.2' && src.copyDirFor(cd, '1.3') === 'before-1.3' && src.copyDirFor(cd, '1.2') === 'voor-1.2' && src.copyDirFor(cd, '9.9') === 'before-9.9', '#208: copies accept before-V and voor-V, no duplicates, before-V preferred', JSON.stringify(cv2.list));
  fs.rmSync(cd, { recursive: true, force: true });
}
res = await call(admin, 'POST', '/api/code-review/preview', { project: 'proj', scope: { kind: 'last' } });
const pv = res.json();
ok(res.statusCode === 200 && pv.files.some((f) => f.path === 'lib/a.js') && pv.skipped.some((s) => s.path === '.env') && pv.estimate.calls === 1 && pv.repo === 'projecten/proj' && pv.tickets === null && !fs.existsSync(ORDER),
  'preview: files, skipped with reason, estimate, repository; nothing is sent or scanned', res.body.slice(0, 200));
ok(fs.readdirSync(DATA).every((n) => !n.startsWith('.tmp-')), 'preview leaves no temp folder');
ok((await call(admin, 'POST', '/api/code-review/start', { project: 'proj', scope: { kind: 'last' } })).statusCode === 400, 'start without confirm → 400');
{ // #335: only what the confirmation showed goes out
  const post = (scope, digest) => call(admin, 'POST', '/api/code-review/start', { project: 'proj', scope, digest, confirm: true });
  const one = { kind: 'path', path: 'lib/a.js' }, all = { kind: 'path', path: '' };
  const d1 = await DIGEST(one, 'proj');
  ok(/^[0-9a-f]{64}$/.test(d1) && d1 === await DIGEST(one, 'proj') && d1 !== await DIGEST(all, 'proj'), '#335: the preview has a digest of what would go out');
  const refused = [await post(one, undefined), await post(all, d1), await post(one, 'x')];
  const target = path.join(PROJECTS.proj.path, 'lib/a.js'), before = fs.readFileSync(target);
  fs.appendFileSync(target, '// changed after the check\n');
  refused.push(await post(one, d1));
  fs.writeFileSync(target, before);
  ok(refused.every((r) => r.statusCode === 409 && /Nothing was sent/.test(r.json().error)), '#335: no digest, another range or a changed file → 409', refused.map((r) => r.statusCode).join());
  ok(!fs.existsSync(ORDER) && fs.readdirSync(DATA).every((n) => !n.startsWith('.tmp-')) && (await call(admin, 'GET', '/api/code-review')).json().busy === null, '#335: nothing was scanned or sent, nothing left behind, the next one can start');
}
res = await call(admin, 'POST', '/api/code-review/preview', { project: 'proj', scope: { kind: 'range', from: '--output=/tmp/pwn', to: 'HEAD' } });
ok(res.statusCode === 400 && !fs.existsSync('/tmp/pwn'), 'an option-like ref via the API is refused');
res = await call(admin, 'POST', '/api/code-review/preview', { project: 'proj', scope: { kind: 'path', path: '../../etc' } });
ok(res.statusCode === 400, 'a traversal path via the API is refused');

// ---------- a full review: findings, triage, tickets ----------
reset();
queue(W_QUEUE, [{ findings: [
  { file: 'lib/a.js', line: 12, severity: 'medium', title: 'Unchecked parse @admin', failure_scenario: 'bad input → throw; ping @admin' },
  { file: 'lib/a.js', line: 5, category: 'security', title: 'Injection' },
  { file: 'lib/c.js', line: 1, severity: 'low', title: 'Tiny thing' },
  { file: 'lib/c.js', line: 2, title: 'Unsure one' },
  { file: 'lib/c.js', line: 2, title: 'False one', suggestion: 'other' },
  { file: '.env', line: 1, title: 'Read the env' },
  { file: '../../etc/passwd', line: 1, title: 'Traversal' },
] }]);
queue(C_QUEUE, [{ verdicts: { 4: 'unsure', 5: 'false-positive' } }]);
res = await START();
ok(res.statusCode === 202 && res.json().id, 'start → 202 with an id', res.body.slice(0, 160));
let id = res.json().id;
ok((await START()).statusCode === 409, 'one review at a time (a second start while running → 409)');
await wait();
let r = await view(id);
ok(r.result === 'done' && r.state === 'done' && r.parts[0].status === 'done' && r.parts[0].rejected === 2, 'done; the 2 findings on files that were not sent are rejected without reading', JSON.stringify(r.parts));
const wc = lines(W_CALLS);
ok(wc.length === 1 && wc[0].argv.length === 3 && wc[0].argv[0] === '--out' && wc[0].text.startsWith('=== file: ') && wc[0].text.includes('=== file: lib/a.js ===') && !wc[0].text.includes('X=2') && !wc[0].text.includes('const f = 2'),
  'the wrapper gets --out OUT INPUT (argv); the input has markers and none of the excluded files');
const markers = [...wc[0].text.matchAll(/^=== file: (.*) ===$/gm)].map((m) => m[1]);
ok(markers.length > 2 && markers.every((m) => !m.startsWith('/') && !m.split('/').includes('..') && !m.startsWith('-')) && !wc[0].text.includes(G), 'markers carry relative paths only (no project root, no .., no leading -)', markers.join());
ok(fs.readFileSync(ORDER, 'utf8').trim().split('\n').join() === 'scan,review', 'the local pre-scan runs before the first Gemini call');
const cc = lines(C_CALLS);
ok(cc.length === 1 && cc[0].argv.includes('--tools') && cc[0].argv[cc[0].argv.indexOf('--tools') + 1] === '' && cc[0].argv.includes('--json-schema'), 'one triage call for 5 findings, without tools, with a JSON schema');
ok(cc[0].prompt.includes('UNIQUE_CODE_MARKER') && !cc[0].prompt.includes('WORKTREE_ONLY') && /12>\|const a12/.test(cc[0].prompt) && cc[0].prompt.includes('-|const a12 = 12;'), 'the triage sees the real code (end commit) with the line marked and the removed lines');
const byTitle = Object.fromEntries(r.findings.map((f) => [f.title.replace(/@\S+/, '').trim(), f]));
ok(r.findings.length === 5 && byTitle.Injection.klass === 'security' && byTitle['Tiny thing'].klass === 'nit' && byTitle['Unchecked parse'].klass === 'bug', 'classes: security / bug / nit', r.findings.map((f) => f.klass).join());
ok(byTitle['Unsure one'].triage.verdict === 'unsure' && byTitle['False one'].triage.verdict === 'false-positive' && !byTitle['Unsure one'].ticket && !byTitle['False one'].ticket, 'unsure and false-positive get no ticket automatically');
ok(r.verdict === 'security', 'verdict = worst class among confirmed/unsure');
ok(forge.issues.length === 3 && forge.issues.map((i) => i.labels[1]).join() === 'security,bug,nit', 'tickets for the 3 confirmed, in the order security → bug → nit', forge.issues.map((i) => i.title).join(' | '));
const firstIssue = forge.seen.findIndex((s) => s.startsWith('POST') && s.endsWith('/issues'));
ok(forge.seen.findIndex((s) => s.startsWith('POST') && s.endsWith('/labels')) < firstIssue && ['gemini-review', 'security', 'nit'].every((n) => forge.labels.some((l) => l.name === n)), 'missing labels are created first');
const bugIssue = forge.issues.find((i) => i.labels.includes('bug'));
ok(bugIssue.title === '[gemini-review] Unchecked parse admin' && !/(^|[^\u200b])@admin/.test(bugIssue.body.replace(/@\u200b/g, '')) && bugIssue.body.includes('@\u200badmin') && bugIssue.body.includes('```text')
  && triage.readMark(bugIssue.body)?.klass === 'bug' && bugIssue.body.includes('`lib/a.js` line 12') && bugIssue.labels.includes('gemini-review'), 'ticket: title without @, body fenced with @ neutralised, file:line, fingerprint, labels');
const repoCalls = forge.seen.filter((s) => s.includes('/api/v1/repos/'));
ok(repoCalls.length > 3 && repoCalls.every((s) => /\/api\/v1\/repos\/projecten\/proj(\/|$|\?)/.test(s.split(' ')[1])), 'tickets, labels and searches only in the repository of the project (not in forgejo.repos)', repoCalls.filter((s) => !s.includes('projecten/proj')).join());
ok(r.findings.filter((f) => f.ticket?.action === 'created').length === 3 && r.summary.tickets === 3, 'the review knows its tickets');
const rf = reviewFile(id);
ok(mode(path.join(DATA, 'proj')) === 0o700 && mode(rf) === 0o600 && !fs.readFileSync(rf, 'utf8').includes('UNIQUE_CODE_MARKER') && !fs.readFileSync(rf, 'utf8').includes('const a6'), 'review stored 0600 in 0700, without code');
ok(fs.readdirSync(DATA).every((n) => !n.startsWith('.tmp-')), 'the temp folder with the code is removed after the run');
const ev = db.prepare("SELECT text FROM events WHERE kind = 'code-review'").all().map((e) => e.text).join('\n');
ok(/started Gemini code review/.test(ev) && /ended: done/.test(ev) && !ev.includes('Unchecked') && !ev.includes('Injection') && !ev.includes('UNIQUE_CODE_MARKER'), 'events: no code, no finding text');
function reviewFile(rid, p = 'proj') { return path.join(DATA, p, `${rid}.json`); }

// ---------- same findings again: open → one comment, closed → silent ----------
forge.issues.find((i) => i.labels.includes('nit')).state = 'closed';
reset();
queue(W_QUEUE, [{ findings: [
  { file: 'lib/a.js', line: 12, severity: 'medium', title: 'Parse is unchecked (other words)' },
  { file: 'lib/c.js', line: 1, severity: 'low', title: 'Tiny thing again' },
] }]);
res = await START(); id = res.json().id; await wait();
r = await view(id);
ok(forge.issues.length === 3 && forge.comments.length === 1 && forge.comments[0].n === bugIssue.number && /Found again/.test(forge.comments[0].body), 'a known open finding (other title) gets one comment, no new ticket');
ok(r.findings.find((f) => f.line === 1).ticket.action === 'closed-duplicate' && forge.comments.every((c) => c.n !== forge.issues.find((i) => i.state === 'closed').number), 'a closed one is skipped silently');

// ---------- "make a ticket anyway", secrets, limit, Forgejo failure + retry ----------
const unsure = (await view(cr.history('proj').reviews.at(-1).id)).findings.find((f) => f.triage.verdict === 'unsure');
const firstId = cr.history('proj').reviews.at(-1).id;
res = await call(admin, 'POST', `/api/code-review/projects/proj/reviews/${firstId}/findings/${unsure.n}/ticket`);
ok(res.statusCode === 200 && res.json().ticket.action === 'created' && forge.issues.length === 4 && /ticket made by hand/.test(forge.issues.at(-1).body), '"make a ticket anyway" for an unsure finding', res.body.slice(0, 160));
ok((await call(admin, 'POST', `/api/code-review/projects/proj/reviews/${firstId}/findings/${unsure.n}/ticket`)).statusCode === 409, 'a second time → 409');
ok((await call(alice, 'POST', `/api/code-review/projects/proj/reviews/${firstId}/findings/${unsure.n}/ticket`)).statusCode === 403, '"anyway" is admin only too');

reset();
cr.inject({ ...base, tickets_max: 2 });
forge.failIssueAfter = forge.issues.length + 1;
queue(W_QUEUE, [{ findings: [
  { file: 'lib/r2.js', line: 10, title: 'Leaks', suggestion: 'use password = "hunter2xyz99" instead' },
  { file: 'bin/tool', line: 2, title: 'B1' },
  { file: 'lib/r2.js', line: 3, title: 'B2' },
  { file: 'lib/r2.js', line: 20, title: 'B3' },
] }]);
res = await START(); id = res.json().id; await wait();
r = await view(id);
const act = (t) => r.findings.find((f) => f.title === t).ticket?.action;
ok(act('Leaks') === 'secret' && !forge.issues.some((i) => i.title.includes('Leaks')), 'a ticket body with a secret is not sent');
ok(r.tickets.error === 'forgejo' && forge.issues.length === 5 && r.findings.filter((f) => f.ticket?.action === 'created').length === 1, 'Forgejo fails after one ticket: the review keeps what exists', JSON.stringify(r.tickets));
forge.failIssueAfter = Infinity;
res = await call(admin, 'POST', `/api/code-review/projects/proj/reviews/${id}/tickets`);
r = await view(id);
ok(res.statusCode === 200 && forge.issues.length === 6 && r.findings.filter((f) => f.ticket?.action === 'created').length === 2 && r.findings.filter((f) => f.ticket?.action === 'limit').length === 1,
  'retry creates only the rest, up to tickets_max; the remainder is "limit"', JSON.stringify(r.findings.map((f) => f.ticket)));
res = await call(admin, 'POST', `/api/code-review/projects/proj/reviews/${id}/tickets`);
ok(forge.issues.length === 6, 'a second retry creates nothing twice (idempotent)');
cr.inject(base);

// ---------- no tickets without a private repository ----------
cr.inject({ ...base, project: { ...PROJECTS, proj: { ...PROJECTS.proj, forgejo_repo_private_checked: null } } });
reset(); queue(W_QUEUE, [{ findings: [{ file: 'lib/c.js', line: 1, title: 'Need ticket' }] }]);
res = await START(); id = res.json().id; await wait();
ok((await view(id)).tickets.error === 'privacy-unchecked' && forge.issues.length === 6, 'without forgejo_repo_private_checked: no tickets');
cr.inject(base); forge.private = false;
reset(); queue(W_QUEUE, [{ findings: [{ file: 'lib/c.js', line: 1, title: 'Need ticket' }] }]);
res = await START(); id = res.json().id; await wait();
ok((await view(id)).tickets.error === 'repo-public' && forge.issues.length === 6, 'a repository that Forgejo reports as public: no tickets');
forge.private = true;

// ---------- pre-scan refusal, failure halfway, splitting ----------
reset(); fs.writeFileSync(S_MODE, 'lib/c.js');
res = await START(); id = res.json().id; await wait();
r = await view(id);
ok(r.result === 'refused' && r.refused.join() === 'lib/c.js' && lines(W_CALLS).length === 0 && !JSON.stringify(r).includes('token value'), 'a refusal in the pre-scan: nothing sent, the file named (not the rule text)');
// #695: the refusal itself counts, not the name in its text. [what the cleaner writes, the names in the review]
for (const [what, text, named] of [['no file name', '  line 1: token value\n', ''], ['nothing at all', '', ''], ['an unknown name', '  line 1 (file else/where.js, line 1 in its block): x\n', ''], ['a known name', '  line 1 (file lib/a.js, line 1 in its block): x\n', 'lib/a.js']]) {
  reset(); fs.writeFileSync(S_MODE, `exit3:${text}`);
  cr.inject({ ...base, call_bytes: 400 });
  res = await START(); id = res.json().id; await wait();
  r = await view(id);
  ok(r.parts.length > 2 && r.result === 'refused' && r.reason === 'scrub-refused' && r.refused.join() === named && lines(W_CALLS).length === 0, `a refusal with ${what}: nothing is sent, not even the clean parts`, JSON.stringify([r.result, r.reason, r.refused, lines(W_CALLS).length]));
}
cr.inject(base);
reset(); fs.writeFileSync(S_MODE, 'lib/r2.js');
cr.inject({ ...base, call_bytes: 400 });
res = await START(); id = res.json().id; await wait();
r = await view(id);
ok(r.parts.length > 2 && r.result === 'refused' && r.refused.join() === 'lib/r2.js' && lines(W_CALLS).length === 0 && fs.readFileSync(ORDER, 'utf8').split('\n').filter((l) => l === 'scan').length === r.parts.length,
  'with several parts every part is scanned first; a refused part stops everything before Gemini', `${r.parts.length} parts`);
reset();
queue(W_QUEUE, [{ findings: [{ file: r.parts[0].files[0], line: 1, title: 'From part 1' }] }, { exit: 4 }]);
res = await START(); id = res.json().id; await wait();
r = await view(id);
ok(r.result === 'partial' && r.reason === 'quota' && r.parts[0].status === 'done' && r.parts[1].status === 'failed' && r.parts[1].reason === 'quota' && r.parts.slice(2).every((p) => p.status === 'not-reviewed')
  && r.findings.length === 1 && r.findings[0].triage && !JSON.stringify(r).includes('RAWSTDERR'), 'exit 4 halfway: finished parts kept and triaged, the rest "not reviewed", no raw stderr', JSON.stringify(r.parts.map((p) => p.status)));
reset(); cr.inject(base);
queue(W_QUEUE, [{ raw: 'Sure! Here is my review RAWJSONTEXT {not json' }]);
res = await START(); id = res.json().id; await wait();
r = await view(id);
ok(r.result === 'partial' && r.reason === 'no-review' && r.parts[0].status === 'failed' && r.findings.length === 0 && lines(C_CALLS).length === 0 && !JSON.stringify(r).includes('RAWJSONTEXT')
  && fs.readdirSync(DATA).every((n) => !n.startsWith('.tmp-')), 'invalid runner JSON: the part fails with a fixed reason, no raw text, no triage', JSON.stringify(r.parts));
cr.inject({ ...base, call_bytes: 300, calls_max: 2 });
res = await START();
ok(res.statusCode === 413, 'more calls than calls_max → 413', res.body.slice(0, 120));
cr.inject(base);

// ---------- triage failure, token cap ----------
reset(); queue(W_QUEUE, [{ findings: [{ file: 'lib/c.js', line: 1, title: 'T1' }] }]); queue(C_QUEUE, [{ fail: true }]);
const before = forge.issues.length;
res = await START(); id = res.json().id; await wait();
r = await view(id);
ok(r.findings[0].triage.verdict === 'unsure' && /failed/.test(r.findings[0].triage.reason) && forge.issues.length === before, 'a failing triage = unsure, no ticket');
cr.inject({ ...base, triage_batch: 1, claude_token_cap: 100 });
reset(); queue(W_QUEUE, [{ findings: [{ file: 'lib/c.js', line: 1, title: 'T1' }, { file: 'lib/c.js', line: 2, title: 'T2' }] }]);
res = await START(); id = res.json().id; await wait();
r = await view(id);
ok(lines(C_CALLS).length === 1 && /token limit/.test(r.findings[1].triage.reason), 'the token cap stops further triage calls');
cr.inject(base);

// ---------- copy project, scopes ----------
await call(admin, 'POST', '/api/code-review/projects/copy/consent', { allow: true });
res = await call(admin, 'GET', '/api/code-review/projects/copy/versions');
ok(res.json().kind === 'copy' && res.json().live === '1.2' && res.json().versions.join() === '1.2', 'versions of a copy project', res.body);
res = await call(admin, 'POST', '/api/code-review/preview', { project: 'copy', scope: { kind: 'version', version: '1.1' } });
ok(res.statusCode === 404 && /no copy from before/.test(res.json().error), 'a version without voor-<version> → clear message');
reset();
res = await START({ kind: 'last' }, 'copy'); id = res.json().id; await wait();
r = await view(id, 'copy');
ok(r.result === 'done' && r.range === 'version 1.2 (copy diff)' && lines(W_CALLS)[0].text.includes('    7+|const x7 = seven();') && r.tickets === null, 'copy project: last = voor-1.2 ↔ live; no repository, no tickets');
res = await call(admin, 'GET', '/api/code-review/projects/proj/versions');
ok(res.json().kind === 'git' && res.json().commits.length === 2, 'versions of a git project = recent commits');

// ---------- cancel, daily limit, history, recovery ----------
reset(); queue(W_QUEUE, [{ sleep: 3000, findings: [] }]);
res = await START(); id = res.json().id;
await new Promise((x) => setTimeout(x, 400));
ok((await START()).statusCode === 409, 'a second start while one runs → 409');
res = await call(admin, 'POST', `/api/code-review/projects/proj/reviews/${id}/cancel`);
await wait();
r = await view(id);
ok(res.statusCode === 200 && r.result === 'cancelled' && lines(C_CALLS).length === 0, 'cancel stops the running call; no triage, no tickets');
ok((await call(admin, 'POST', `/api/code-review/projects/proj/reviews/${id}/cancel`)).statusCode === 409, 'cancel of a finished review → 409');
cr.inject({ ...base, reviews_per_day: cr.history('proj').reviews.length + cr.history('copy').reviews.length });
ok((await START()).statusCode === 429, 'the daily limit counts the stored reviews (survives a restart)');
cr.inject({ ...base, keep_reviews: 3 });
reset(); res = await START(); await wait();
ok(cr.history('proj').reviews.length === 3, 'only the last keep_reviews reviews are kept');
cr.inject(base);
const ghost = { ...JSON.parse(fs.readFileSync(reviewFile(res.json().id), 'utf8')), id: '20261223T010101000Z-abcdef', state: 'running', result: null, parts: [{ n: 1, status: 'running', files: [] }] };
fs.writeFileSync(reviewFile(ghost.id), JSON.stringify(ghost), { mode: 0o600 });
fs.mkdirSync(path.join(DATA, '.tmp-left'), { mode: 0o700 }); fs.writeFileSync(path.join(DATA, '.tmp-left', 'part-1.txt'), 'code');
cr.recover();
r = await view(ghost.id);
ok(r.result === 'interrupted' && r.reason === 'restart' && r.parts[0].status === 'not-reviewed' && !fs.existsSync(path.join(DATA, '.tmp-left')), 'after a restart a running review is "interrupted" and leftover temp code is removed');
ok((await call(admin, 'GET', '/api/code-review/projects/proj/reviews/x..y')).statusCode === 400, 'review ids are checked');

// ---------- never starts by itself at startup/after a delivery (recover); see also test-code-review-start.mjs ----------
reset();
const countBefore = cr.history('proj').reviews.length;
cr.recover(); // what routes() runs at every start of Steward
await new Promise((x) => setTimeout(x, 500));
ok(lines(W_CALLS).length === 0 && !fs.existsSync(ORDER) && cr.history('proj').reviews.length === countBefore && cr.history('proj').reviews.every((x) => x.state === 'done'),
  'startup recovery never starts or resumes a review (no call, no new review)');
cr.inject({ ...base, project: { ...PROJECTS, proj: { ...PROJECTS.proj, enabled: false } } });
res = await START();
ok(res.statusCode === 403 && /switched off/.test(res.json().error) && lines(W_CALLS).length === 0, 'a switched-off project (enabled = false) cannot start → 403');
cr.inject(base);
res = await call(admin, 'GET', '/api/code-review/projects/proj/reviews');
ok(res.statusCode === 200 && res.json().reviews[0].id >= res.json().reviews.at(-1).id && 'confirmed' in res.json().reviews[0], 'history per project, newest first, with counts');

// ---------- audit: tickets at once, menu without Forgejo, odd file names, dumps ----------
{
  reset();
  queue(W_QUEUE, [{ findings: [{ file: 'lib/a.js', line: 9, title: 'Twice at once' }] }]);
  queue(C_QUEUE, [{ verdicts: { 1: 'unsure' } }]);
  const rid = (await START()).json().id; await wait();
  const before = forge.issues.length;
  const url = `/api/code-review/projects/proj/reviews/${rid}/findings/1/ticket`;
  const both = await Promise.all([call(admin, 'POST', url), call(admin, 'POST', url)]);
  ok(both.map((x) => x.statusCode).sort().join() === '200,409' && forge.issues.length === before + 1, '#569: two requests at once make one ticket, the second gets 409', both.map((x) => x.statusCode).join());
  const asked = forge.seen.length;
  res = await call(admin, 'GET', '/api/code-review/available');
  ok(res.statusCode === 200 && res.json().available === true && forge.seen.length === asked, '#572: the menu question asks Forgejo nothing', res.body.slice(0, 100));
  await call(admin, 'GET', '/api/code-review'); const once = forge.seen.length;
  await call(admin, 'GET', '/api/code-review');
  ok(forge.seen.length === once, '#572: the overview remembers the repository answer', String(forge.seen.length - once));
  ok((await call(alice, 'GET', '/api/code-review/available')).statusCode === 403, '#572: available stays admin only');
  put('lib/q"uote.js', 'const q = 1;\n'); put('lib/back\\slash.js', 'const b = 1;\n'); put('lib/plain.js', 'const p = 1;\n');
  gitc('add', '-A'); gitc('commit', '-qm', 'odd names');
  const odd = await src.selectGit(realG, 'HEAD~1', 'HEAD', src.excluder([]), src.DEFAULT_EXTENSIONS);
  const gone = odd.skipped.filter((x) => x.reason === 'no-diff').map((x) => x.path).sort();
  ok(odd.blocks.has('lib/plain.js') && gone.join() === ['lib/back\\slash.js', 'lib/q"uote.js'].sort().join(), '#573: a name git quotes is listed as skipped, not dropped', JSON.stringify(odd.skipped));
  const not = src.excluder([]);
  ok(['dump.sql', 'db/backup-2026.sql', 'x/prod_dump_1.sql', 'db.dump'].every((p) => not(p)) && !not('db/schema.sql'), '#574: SQL dumps and backups never go along; an ordinary .sql does');
}

ok(db.prepare("SELECT 1 FROM events WHERE text LIKE 'boss (code review %) created %'").get(), '#826 user in the history');
closeForgejo();
done();
