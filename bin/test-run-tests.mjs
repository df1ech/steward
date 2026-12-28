#!/usr/bin/env node
// The test runner (bin/run-tests.mjs) on a folder of fake test files: a failure, a timeout and (with
// STEWARD_REQUIRE_BROWSER=1) a skip make it exit 1; exit 77 and the browser mark count as skipped; --fast leaves the
// browser tests out; every file gets its own fresh data folder that is removed afterwards.
// Usage: node bin/test-run-tests.mjs   (temporary folder only, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-tests.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tests-test-'));
const seen = path.join(dir, 'seen');
fs.mkdirSync(seen);

const write = (name, body) => fs.writeFileSync(path.join(dir, name), body);
write('test-pass.mjs', 'console.log("3 OK, 0 FAIL");\n');
write('test-fail.mjs', 'for (let i = 0; i < 30; i++) console.log("line " + i);\nconsole.log("1 OK, 1 FAIL");\nprocess.exit(1);\n');
write('test-skip.mjs', 'console.log("SKIP not here");\nprocess.exit(77);\n');
write('test-slow.mjs', 'setTimeout(() => {}, 60000);\n');
write('test-browser.mjs', '// requires: playwright\nconsole.log("browser ran");\n');
// Records the data folder and socket it got, so the test can check they are fresh, distinct and removed afterwards.
const recorder = (n) => `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(path.join(seen, n))}, JSON.stringify({ data: process.env.STEWARD_DATA, sock: process.env.STEWARD_PERMISSION, exists: fs.existsSync(process.env.STEWARD_DATA), empty: fs.readdirSync(process.env.STEWARD_DATA).length === 0 }));\nconsole.log("recorded");\n`;
write('test-data-a.mjs', recorder('a'));
write('test-data-b.mjs', recorder('b'));
write('not-a-test.mjs', 'process.exit(1);\n');
write('test-silent.mjs', 'process.exit(0);\n');
write('test-says-fail.mjs', 'console.log("FAIL something");\n');
// A grandchild that outlives its test: the runner may not wait for it, and it must be stopped.
const sleeper = (file) => `spawn('sleep', ['30'], { stdio: ['ignore', 'inherit', 'inherit'] }); fs.writeFileSync(${JSON.stringify(path.join(seen, 'PID'))}.replace('PID', ${JSON.stringify(file)}), String(c.pid));`;
const grandchild = (file, after) => `import fs from 'node:fs';\nimport { spawn } from 'node:child_process';\nconst c = ${sleeper(file)}\nconsole.log('started');\n${after}\n`;
write('test-leaves-child.mjs', grandchild('left', 'c.unref();'));
write('test-hangs-child.mjs', grandchild('hung', 'setTimeout(() => {}, 60000);'));
write('test-own-limit.mjs', '// timeout: 20\nsetTimeout(() => console.log("late but fine"), 3000);\n');
write('test-home.mjs', `import fs from 'node:fs';\nimport os from 'node:os';\nfs.writeFileSync(${JSON.stringify(path.join(seen, 'home'))}, JSON.stringify({ home: os.homedir(), tmp: os.tmpdir(), chat: process.env.STEWARD_CONVERSATION ?? null }));\nconsole.log('seen');\n`);

function run(args, env = {}) {
  const begin = Date.now();
  const r = spawnSync(process.execPath, [RUNNER, '--dir', dir, '--timeout', '2', ...args], { encoding: 'utf8', env: { ...process.env, STEWARD_REQUIRE_BROWSER: '', ...env } });
  const status = Object.fromEntries([...r.stdout.matchAll(/^(PASS|FAIL|SKIP|TIMEOUT)\s+(\S+)/gm)].map((m) => [m[2], m[1]]));
  return { code: r.status, out: r.stdout, status, ms: Date.now() - begin };
}

const all = run([]);
ok(all.code === 1, 'a failing or hanging file makes the runner exit 1', `code ${all.code}`);
ok(all.status['test-pass.mjs'] === 'PASS', 'exit 0 is PASS');
ok(all.status['test-fail.mjs'] === 'FAIL', 'exit 1 is FAIL');
ok(all.status['test-skip.mjs'] === 'SKIP', 'exit 77 is SKIP');
ok(all.status['test-slow.mjs'] === 'TIMEOUT', 'a file over the timeout is killed and reported as TIMEOUT');
ok(!('not-a-test.mjs' in all.status), 'only test-*.mjs files are run');
ok(all.out.includes('line 29') && !all.out.includes('line 5\n'), 'a failure shows the last 20 lines of its output, not all of it');
ok(/\d+ passed, 5 failed, \d+ skipped/.test(all.out), 'the summary counts the failures', all.out.trim().split('\n').pop());

ok(all.status['test-silent.mjs'] === 'FAIL', 'a file without any output is FAIL');
ok(all.status['test-says-fail.mjs'] === 'FAIL', 'a FAIL line is FAIL even with exit 0');
ok(all.status['test-leaves-child.mjs'] === 'PASS', 'a test that leaves a child behind is judged by its own exit', all.status['test-leaves-child.mjs']);
ok(all.status['test-hangs-child.mjs'] === 'TIMEOUT', 'a hanging test with a child is a TIMEOUT');
ok(all.status['test-own-limit.mjs'] === 'PASS', 'a "// timeout:" line raises the limit of that file');
ok(all.ms < 20000, 'the run does not wait for grandchildren', `${all.ms} ms`);
const alive = (n) => { try { process.kill(Number(fs.readFileSync(path.join(seen, n), 'utf8')), 0); return !/\) Z /.test(fs.readFileSync(`/proc/${fs.readFileSync(path.join(seen, n), 'utf8')}/stat`, 'utf8')); } catch { return false; } };
ok(!alive('left') && !alive('hung'), 'the grandchildren are stopped');
const home = JSON.parse(fs.readFileSync(path.join(seen, 'home'), 'utf8'));
ok(home.home !== os.userInfo().homedir && home.home.includes('steward-run-tests-') && home.tmp.includes('steward-run-tests-') && home.chat === null, 'own HOME and TMPDIR, no conversation id', JSON.stringify(home));
ok(!fs.existsSync(home.home), 'the home folder is removed afterwards');
ok(run(['--fsat']).code === 2, 'an unknown option is refused');
ok(run(['pass', 'no-such-name']).code === 1, 'every name must match a file');

const a = JSON.parse(fs.readFileSync(path.join(seen, 'a'), 'utf8'));
const b = JSON.parse(fs.readFileSync(path.join(seen, 'b'), 'utf8'));
ok(a.exists && a.empty && b.exists && b.empty, 'each file gets an existing, empty data folder');
ok(a.data !== b.data && a.sock !== b.sock, 'two files never share a data folder or a socket path');
ok(a.data.startsWith(os.tmpdir()) && a.sock.startsWith(os.tmpdir()), 'data folder and sockets are temporary, never the production paths');
ok(!fs.existsSync(a.data) && !fs.existsSync(b.data), 'the data folders are removed afterwards');

const fast = run(['--fast', 'pass', 'browser', 'skip']);
ok(fast.code === 0, 'passes and skips only: exit 0', `code ${fast.code}`);
ok(fast.status['test-browser.mjs'] === 'SKIP' && !fast.out.includes('browser ran'), '--fast does not run a file with the playwright mark');
ok(!('test-fail.mjs' in fast.status), 'name arguments select files');

const strict = run(['pass', 'skip'], { STEWARD_REQUIRE_BROWSER: '1' });
ok(strict.code === 1, 'STEWARD_REQUIRE_BROWSER=1 turns a skip into a failure', `code ${strict.code}`);

const none = run(['no-such-name']);
ok(none.code === 1, 'no matching file is an error, not a silent pass');

// ---------- the gate stamp, in a throwaway copy of the runner (#726, #729, #887) ----------
const BIN = path.dirname(fileURLToPath(import.meta.url));
const tree = path.join(dir, 'tree'), gate = path.join(dir, 'gate'), shots = path.join(dir, 'shots');
fs.mkdirSync(path.join(tree, 'bin'), { recursive: true });
fs.cpSync(path.join(BIN, 'fixtures'), path.join(tree, 'bin', 'fixtures'), { recursive: true });
fs.copyFileSync(RUNNER, path.join(tree, 'bin', 'run-tests.mjs'));
fs.writeFileSync(path.join(tree, 'package.json'), '{"type":"module"}\n');
const inTree = (files) => {
  for (const f of fs.readdirSync(path.join(tree, 'bin'))) if (/^test-/.test(f)) fs.rmSync(path.join(tree, 'bin', f));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(tree, 'bin', name), body);
  fs.rmSync(gate, { recursive: true, force: true });
};
const gated = (args = []) => {
  fs.rmSync(gate, { recursive: true, force: true });
  const r = spawnSync(process.execPath, [path.join(tree, 'bin', 'run-tests.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, STEWARD_REQUIRE_BROWSER: '', STEWARD_GATE_DIR: gate, STEWARD_SHOTS_DIR: shots } });
  const stamps = fs.existsSync(gate) ? fs.readdirSync(gate) : [];
  return { code: r.status, out: r.stdout, note: stamps.length ? fs.readFileSync(path.join(gate, stamps[0]), 'utf8') : null };
};
const BROWSER_FIXTURE = JSON.stringify(path.join(BIN, 'fixtures', 'browser.mjs'));
const green = 'console.log("1 OK, 0 FAIL");\n';
inTree({ 'test-green.mjs': green, 'test-shot.mjs': `import fs from 'node:fs';\nimport { shotPath } from ${BROWSER_FIXTURE};\nfs.writeFileSync(shotPath('a.png'), 'x');\n${green}` });
let g = gated();
ok(g.code === 0 && /browser tests run/.test(g.note || '') && fs.existsSync(path.join(shots, 'a.png')), 'a green run with a screenshot leaves a stamp, the screenshot is outside the tree', g.out.slice(-200));
ok(gated(['green']).note === null, 'a run of single files leaves no stamp');
inTree({ 'test-green.mjs': green, 'test-red.mjs': 'console.log("0 OK, 1 FAIL");\nprocess.exit(1);\n' });
g = gated();
ok(g.code === 1 && g.note === null, 'a red run leaves no stamp');
inTree({ 'test-writes.mjs': `import fs from 'node:fs';\nfs.writeFileSync('left.txt', String(Date.now()));\n${green}` });
g = gated();
ok(g.code === 0 && g.note === null && /tree changed/.test(g.out), 'no stamp when the tree changed during the run', g.out.slice(-200));
fs.rmSync(path.join(tree, 'left.txt'));
inTree({ 'test-green.mjs': green, 'test-away.mjs': 'console.log("SKIP no tool");\nprocess.exit(77);\n', 'test-half.mjs': `console.log("SKIP one part");\n${green}`, 'test-screen.mjs': `// requires: playwright\n${green}` });
g = gated(['--fast']);
ok(/browser tests NOT RUN; NOT RUN: test-away\.mjs; partly: test-half\.mjs/.test(g.note || ''), 'the stamp names what did not run, in whole files and in part', g.note || g.out.slice(-300));
ok(/PARTLY[^\n]*test-half\.mjs/.test(g.out), 'the summary names a partly skipped file');
inTree({ 'test-green.mjs': green, 'test-advice.mjs': '// advisory\nconsole.log("FAIL old text");\nprocess.exit(1);\n' });
g = gated();
ok(g.code === 0 && /WARN +test-advice/.test(g.out) && /advisory failed: test-advice\.mjs/.test(g.note || ''), 'an advisory test warns, does not block and is named in the stamp', g.note || g.out.slice(-300));

// ---------- --changed: only the tests of a change ----------
const live = path.join(dir, 'live');
const put = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
inTree({ 'test-code-hygiene.mjs': green, 'test-one.mjs': `// lib/one.js\n${green}`, 'test-user.mjs': `// lib/user.js\n${green}`, 'test-other.mjs': green });
for (const [name, text] of Object.entries({ VERSION: '1.00\n', 'README.md': 'a', 'lib/one.js': '1', 'lib/inner.js': '1', 'lib/user.js': "import './inner.js';", 'lib/lost.js': '1', 'public/sw.js': "const CACHE = 'steward-offline-1.00';\n" })) put(tree, name, text);
fs.cpSync(tree, live, { recursive: true });
const ran = (r) => [...r.out.matchAll(/^PASS +test-(\S+)\.mjs/gm)].map((m) => m[1]).sort().join();
const change = (name, text) => { const file = path.join(tree, name), old = fs.existsSync(file) ? fs.readFileSync(file) : null; put(tree, name, text); const r = gated(['--changed', live]); if (old) fs.writeFileSync(file, old); else fs.rmSync(file); return r; };
put(tree, 'VERSION', '1.01\n'); put(tree, 'public/sw.js', "const CACHE = 'steward-offline-1.01';\n"); put(tree, 'package.json', '{\n  "version": "1.1.0",\n  "type": "module"\n}\n'); put(live, 'package.json', '{\n  "version": "1.0.0",\n  "type": "module"\n}\n');
g = change('README.md', 'b');
ok(ran(g) === 'code-hygiene' && /only the 1 tests of this change; no browser tests needed/.test(g.note || ''), 'a text change with a new version runs only the quick checks and leaves a stamp', g.note || g.out);
ok(ran(change('lib/one.js', '2')) === 'code-hygiene,one', 'a code change adds the tests that name the file');
ok(ran(change('lib/inner.js', '2')) === 'code-hygiene,user', 'a file that no test names gets the tests of its users');
ok(/no test for: lib\/lost\.js/.test(change('lib/lost.js', '2').note || ''), 'the stamp names a changed file without any test');
ok(ran(change('bin/fixtures/extra.mjs', '2')) === 'code-hygiene,one,other,user', 'a changed fixture runs the whole suite');
ok(gated(['--changed', live, 'one']).code === 2 && gated(['--changed', path.join(dir, 'nowhere')]).code === 2, '--changed refuses names and a folder without an app');
ok(gated(['--changed']).code === 2 && gated(['--changed', tree]).code === 2, '--changed never compares the tree with itself');
const inBin = fs.readdirSync(BIN).filter((f) => /^test-.*\.mjs$/.test(f) && f !== 'test-run-tests.mjs');
const intoTree = inBin.filter((f) => /(path:\s*|(writeFileSync|appendFileSync|mkdirSync)\()['`]shots\b/.test(fs.readFileSync(path.join(BIN, f), 'utf8')));
ok(!intoTree.length, 'no test writes screenshots into the tree', intoTree.join(', '));

// ---------- a closed environment (#888) ----------
const LEAKS = { STEWARD_WORKPLANS: '/nonexistent/plans', STEWARD_MEMORY: '/nonexistent/memory', STEWARD_HOME: '/nonexistent/home', STEWARD_CONVERSATION: 'c' };
const report = `console.log(JSON.stringify({ leaked: ${JSON.stringify(Object.keys(LEAKS))}.filter((n) => process.env[n] !== undefined), home: (await import('node:os')).homedir() }));\n`;
write('test-env.mjs', `${report}process.exit(1);\n`);
const inside = run(['env'], LEAKS);
ok(/"leaked":\[\]/.test(inside.out), 'no STEWARD_* setting of the caller reaches a test', inside.out.slice(-300));
const alone = path.join(dir, 'alone.mjs');
fs.writeFileSync(alone, `import ${JSON.stringify(path.join(BIN, 'fixtures', 'env.mjs'))};\n${report}`);
const own = /** @type {NodeJS.ProcessEnv} */ ({ ...process.env, ...LEAKS, HOME: os.userInfo().homedir });
delete own.TEST_ENV_READY;
const single = JSON.parse(spawnSync(process.execPath, [alone], { encoding: 'utf8', env: own }).stdout || '{}');
ok(single.leaked?.length === 0 && single.home !== os.userInfo().homedir, 'a test started on its own drops them too and has a throwaway home', JSON.stringify(single));
ok(!fs.existsSync(single.home || dir), 'that home folder is removed afterwards');

// ---------- leftovers, long output, limits, empty runs (#886, #889, #731) ----------
// A folder that cannot be emptied stands for a process that keeps writing there.
write('test-locked.mjs', `import fs from 'node:fs';\nimport os from 'node:os';\nconst d = os.tmpdir() + '/locked';\nfs.mkdirSync(d);\nfs.writeFileSync(d + '/x', 'x');\nfs.chmodSync(d, 0o500);\nfs.writeFileSync(${JSON.stringify(path.join(seen, 'locked'))}, d);\n${green}`);
const locked = run(['locked', 'pass']);
ok(locked.status['test-locked.mjs'] === 'PASS' && locked.status['test-pass.mjs'] === 'PASS' && /2 passed/.test(locked.out), 'a folder that cannot be removed does not end the run', locked.out.slice(-300));
if (fs.existsSync(path.join(seen, 'locked'))) {
  const d = fs.readFileSync(path.join(seen, 'locked'), 'utf8');
  if (fs.existsSync(d)) { fs.chmodSync(d, 0o700); fs.rmSync(path.dirname(path.dirname(d)), { recursive: true, force: true }); }
}
write('test-late-fail.mjs', 'process.stdout.write("x".repeat(1100000) + "\\n");\nconsole.log("FAIL after one megabyte");\n');
ok(run(['late-fail']).status['test-late-fail.mjs'] === 'FAIL', 'a FAIL line after the first megabyte counts');
write('test-near.mjs', 'setTimeout(() => console.log("done"), 1700);\n');
ok(/test-near\.mjs.*near its limit of 2 s/.test(run(['near']).out), 'a file close to its limit is marked');
const HARNESS = (f) => JSON.stringify(path.join(BIN, 'fixtures', f));
write('test-none.mjs', `import { counter } from ${HARNESS('harness.mjs')};\ncounter().done();\n`);
write('test-none-ui.mjs', `import { reporter } from ${HARNESS('browser.mjs')};\nreporter().finish();\n`);
const none0 = run(['none']);
ok(none0.status['test-none.mjs'] === 'FAIL' && none0.status['test-none-ui.mjs'] === 'FAIL', 'zero checks is not a pass', JSON.stringify(none0.status));

fs.rmSync(dir, { recursive: true, force: true });
done();
