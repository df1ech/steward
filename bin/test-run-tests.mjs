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

fs.rmSync(dir, { recursive: true, force: true });
done();
