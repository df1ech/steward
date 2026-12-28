#!/usr/bin/env node
// Runs every bin/test-*.mjs in its own process with its own throwaway data folder and sockets, a few in parallel, and
// prints one line per file; exit 1 when any file failed or timed out. This is what `npm test` runs.
// Usage: node bin/run-tests.mjs [--fast] [--jobs N] [--timeout SECONDS] [--dir DIR] [--changed DIR | name ...]
//   --fast   leave out the browser tests (files that declare "// requires: playwright")
//   --changed DIR  only the tests of what differs from DIR, the running app (see bin/fixtures/changed.mjs)
//   name     only the files whose name contains one of these words (e.g. roles, file-view); every word must match
// Every file gets its own HOME, TMPDIR, data folder and sockets, all removed afterwards. A file that exits with
// SKIP_CODE (77, as in automake) counts as skipped. A file that prints no line at all, or a line starting with FAIL,
// fails even with exit 0. A comment line "// timeout: SECONDS" raises the limit of one file.
// Browser tests are skipped when playwright cannot be loaded; STEWARD_REQUIRE_BROWSER=1 turns every skip into a
// failure, except of files marked "// optional: devtools" (they need tools that are not part of the app).
// Screenshots of the browser tests go to STEWARD_SHOTS_DIR (default: <tmp>/steward-shots-<uid>), never into the tree.
// A file marked "// advisory" never fails the run: its failure is shown as WARN and named in the stamp.
// A green run of the whole suite or of --changed, of the app itself, leaves a gate stamp for steward-lever (see bin/fixtures/gate.mjs); it
// names what did not run. No STEWARD_* variable of the caller reaches a test, except the switches of KEEP_ENV.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { nodeProblem } from './fixtures/node-guard.mjs';
import { treeHash, writeStamp } from './fixtures/gate.mjs';
import { selectTests } from './fixtures/changed.mjs';
import { KEEP_ENV } from './fixtures/keep-env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKIP_CODE = 77;
const DEFAULT_JOBS = 4;
const DEFAULT_TIMEOUT_S = 120;
const TAIL_LINES = 20;
const BROWSER_MARK = /^\/\/ requires: playwright$/m; // a whole comment line, not the text inside a string
const DEVTOOL_MARK = /^\/\/ optional: devtools$/m;
const ADVISORY_MARK = /^\/\/ advisory$/m;
const TIMEOUT_MARK = /^\/\/ timeout: (\d+)$/m;
const FAIL_LINE = /^\s*FAIL\b/m;
const OUTPUT_MAX_CHARS = 1024 * 1024;
const EXIT_GRACE_MS = 200; // time to drain the pipes after the test process itself has exited
const SKIP_LINE = /^SKIP\b/m; // a file that passes but left a part out
const NEAR_LIMIT = 0.75;

const usage = () => fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 15).join('\n');
/** @param {string} message @returns {never} */
function die(message) { console.error(`${message}\n${usage()}`); process.exit(2); }
function positive(value, option) {
  const n = Number(value);
  if (!(n >= 1)) die(`${option} needs a number of at least 1`);
  return n;
}

function checkChanged(o) {
  if (o.names.length || o.dir !== HERE) die('--changed goes without names and --dir');
  if (fs.existsSync(o.changed) && fs.realpathSync(o.changed) === fs.realpathSync(path.dirname(HERE))) die('--changed needs another folder than this tree');
  if (!fs.existsSync(path.join(o.changed, 'VERSION'))) die(`no app in ${o.changed}`);
}

function parseArgs(argv) {
  const o = { fast: false, jobs: DEFAULT_JOBS, timeoutS: DEFAULT_TIMEOUT_S, dir: HERE, changed: null, selection: null, names: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fast') o.fast = true;
    else if (a === '--jobs') o.jobs = positive(argv[++i], a);
    else if (a === '--timeout') o.timeoutS = positive(argv[++i], a);
    else if (a === '--dir') o.dir = path.resolve(argv[++i] || die('--dir needs a folder'));
    else if (a === '--changed') o.changed = path.resolve(argv[++i] || HERE);
    else if (a === '-h' || a === '--help') { console.log(usage()); process.exit(0); }
    else if (a.startsWith('-')) die(`unknown option ${a}`);
    else o.names.push(a);
  }
  if (o.changed) checkChanged(o);
  return o;
}

// Can the browser tests load playwright the way bin/fixtures/browser.mjs does (CommonJS from the cwd, then ESM)?
async function hasPlaywright() {
  try { createRequire(`${process.cwd()}/`).resolve('playwright'); return true; } catch { /* try the ESM resolution next */ }
  const name = 'playwright'; // a variable: the package is optional, the type checker must not look for it
  try { await import(name); return true; } catch { return false; }
}

const tail = (text, n = TAIL_LINES) => text.trimEnd().split('\n').slice(-n).join('\n');
const lastLine = (text) => text.trimEnd().split('\n').pop() || '';

// Process groups of the running tests: killed on a time-out, when the test exits and when the runner is stopped.
const groups = new Set();
function killGroup(pid) {
  try { process.kill(-pid, 'SIGKILL'); } catch { /* the group is gone */ }
  groups.delete(pid);
}

const shotsDir = () => path.resolve(process.env.STEWARD_SHOTS_DIR || path.join(os.tmpdir(), `steward-shots-${process.getuid?.() ?? 0}`));

// The environment of one test: nothing of the caller's settings, home, temporary files or chat.
function testEnv(tmp) {
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('STEWARD_') || KEEP_ENV.includes(name))),
    STEWARD_SHOTS_DIR: shotsDir(),
    HOME: path.join(tmp, 'home'), TMPDIR: path.join(tmp, 't'),
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright'),
    STEWARD_DATA: path.join(tmp, 'data'), STEWARD_PERMISSION: path.join(tmp, 'run', 'permission.sock'), STEWARD_INTERN: path.join(tmp, 'run', 'intern.sock'),
  };
  delete process.env.TEST_ENV_READY; // every file sets up its own environment (bin/fixtures/env.mjs)
  for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) delete env[name];
  for (const dir of [env.HOME, env.TMPDIR, env.STEWARD_DATA]) fs.mkdirSync(dir);
  return env;
}

function verdict(code, output, timedOut, failLine) {
  if (timedOut) return 'TIMEOUT';
  if (code === SKIP_CODE) return 'SKIP';
  return code === 0 && output.trim() && !failLine ? 'PASS' : 'FAIL';
}

// One test file in a child process; never rejects. → { name, status: PASS|FAIL|SKIP|TIMEOUT, ms, output }
function runOne(file, timeoutS) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-run-tests-'));
  const env = testEnv(tmp);
  const source = fs.readFileSync(file, 'utf8');
  const limit = Math.max(timeoutS, Number(TIMEOUT_MARK.exec(source)?.[1] ?? 0));
  const begin = Date.now();
  return new Promise((resolve) => {
    let output = '', timedOut = false, done = false, grace = null, failLine = false, skipLine = false, rest = '';
    const child = spawn(process.execPath, [file], { cwd: path.dirname(HERE), env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (child.pid) groups.add(child.pid);
    // Only the first OUTPUT_MAX_CHARS are kept, but every line is looked at.
    const add = (b) => {
      if (output.length < OUTPUT_MAX_CHARS) output += b;
      const lines = (rest + b).split('\n');
      rest = lines.pop().slice(-200);
      const text = lines.join('\n');
      failLine ||= FAIL_LINE.test(text);
      skipLine ||= SKIP_LINE.test(text);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => { timedOut = true; killGroup(child.pid); }, limit * 1000);
    const finish = (code, error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy(); // a grandchild outside the group could keep the pipe open for ever
      child.stderr.destroy();
      add('\n');
      const result = verdict(code, output, timedOut, failLine);
      const status = ADVISORY_MARK.test(source) && ['FAIL', 'TIMEOUT'].includes(result) ? 'WARN' : result;
      // A process outside the group may still write here: that never ends the whole run (#886).
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
      catch (e) { error = [error, `cleanup: ${e.message}`].filter(Boolean).join('\n'); }
      resolve({ name: path.basename(file), status, ms: Date.now() - begin, limit, partly: status === 'PASS' && skipLine, output: error ? `${output.trimEnd()}\n${error}` : output });
    };
    child.on('error', (e) => finish(-1, e.message));
    // Not only 'close': that waits for every process that inherited the pipes.
    child.on('exit', (code) => { clearTimeout(timer); killGroup(child.pid); grace = setTimeout(() => finish(code, null), EXIT_GRACE_MS); });
    child.on('close', (code) => finish(code, null));
  });
}

async function runAll(files, jobs, timeoutS, onResult) {
  const queue = [...files];
  const results = [];
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) { const r = await runOne(f, timeoutS); results.push(r); onResult(r); }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, worker));
  return results;
}

function selectFiles(o) {
  const all = fs.readdirSync(o.dir).filter((f) => /^test-.*\.mjs$/.test(f)).sort();
  if (o.selection) return all.filter((f) => o.selection.tests.includes(f)).map((f) => path.join(o.dir, f));
  const picked = o.names.length ? all.filter((f) => o.names.some((n) => f.includes(n))) : all;
  return picked.map((f) => path.join(o.dir, f));
}
const unmatched = (o, files) => o.names.filter((n) => !files.some((f) => path.basename(f).includes(n)));
const isBrowserTest = (file) => BROWSER_MARK.test(fs.readFileSync(file, 'utf8'));
const skipped = (file, why) => ({ name: path.basename(file), status: 'SKIP', ms: 0, output: why });

const count = (results, status) => results.filter((r) => r.status === status).length;
const isOptional = (dir, r) => DEVTOOL_MARK.test(fs.readFileSync(path.join(dir, r.name), 'utf8'));

function report(o, results) {
  const strict = process.env.STEWARD_REQUIRE_BROWSER === '1';
  const bad = results.filter((r) => r.status === 'FAIL' || r.status === 'TIMEOUT' || (strict && r.status === 'SKIP' && !isOptional(o.dir, r)));
  const warned = results.filter((r) => r.status === 'WARN');
  for (const r of [...bad, ...warned]) console.log(`\n---- ${r.status} ${r.name} (last ${TAIL_LINES} lines)\n${tail(r.output)}`);
  const notRun = results.filter((r) => r.status === 'SKIP' && isOptional(o.dir, r)).map((r) => r.name);
  if (notRun.length) console.log(`\nNOT RUN (developer tools missing): ${notRun.join(', ')}`);
  const partly = results.filter((r) => r.partly).map((r) => r.name);
  if (partly.length) console.log(`\nPARTLY (a part of the file said SKIP): ${partly.join(', ')}`);
  if (warned.length) console.log(`\nWARNING, does not block: ${warned.map((r) => r.name).join(', ')}`);
  const skipped = count(results, 'SKIP');
  console.log(`\n${count(results, 'PASS')} passed, ${count(results, 'FAIL') + count(results, 'TIMEOUT')} failed, ${skipped} skipped${strict && skipped ? ' (skips count as failures: STEWARD_REQUIRE_BROWSER=1)' : ''} — ${results.length} files`);
  return { ok: !bad.length };
}

// A run over the whole suite of this tree leaves a stamp, only when the tree did not change underneath. The note names
// every file or part that did not run; steward-lever shows it and warns on "NOT RUN".
function stamp(o, before, results) {
  if (!before) return;
  if (treeHash(path.dirname(HERE)) !== before) { console.log('gate: no stamp, the tree changed during the run'); return; }
  const skippedFiles = results.filter((r) => r.status === 'SKIP');
  const isBrowser = (r) => isBrowserTest(path.join(o.dir, r.name));
  const ranBrowser = !o.selection || results.some(isBrowser) ? 'browser tests run' : 'no browser tests needed';
  const browser = skippedFiles.some(isBrowser) ? 'browser tests NOT RUN' : ranBrowser;
  const names = (list) => list.map((r) => r.name).join(', ');
  const others = skippedFiles.filter((r) => !isBrowser(r)), partly = results.filter((r) => r.partly);
  const warned = results.filter((r) => r.status === 'WARN');
  const scope = o.selection ? `only the ${results.length} tests of this change` : '';
  const untested = o.selection?.untested.length ? `no test for: ${o.selection.untested.join(', ')}` : '';
  const note = [scope, untested, warned.length ? `advisory failed: ${names(warned)}` : '', browser, others.length ? `NOT RUN: ${names(others)}` : '', partly.length ? `partly: ${names(partly)}` : ''].filter(Boolean).join('; ');
  const written = writeStamp(before, note);
  if (written) console.log(`gate: stamp ${before.slice(0, 16)} (${browser})`);
}

async function main() {
  const engines = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).engines?.node;
  const problem = nodeProblem(process.version, engines);
  if (problem) die(problem);
  const o = parseArgs(process.argv.slice(2));
  if (o.changed) {
    const s = selectTests(path.dirname(HERE), o.changed);
    if (s.full) console.log(`whole suite: ${s.full}`);
    else {
      o.selection = s;
      console.log(`${s.tests.length} tests for this change${s.untested.length ? `; no test for: ${s.untested.join(', ')}` : ''}`);
    }
  }
  const files = selectFiles(o);
  const missing = unmatched(o, files);
  if (!files.length || missing.length) { console.error(`no test files in ${o.dir}${missing.length ? ` matching ${missing.join(', ')}` : ''}`); process.exit(1); }
  const before = !o.names.length && o.dir === HERE ? treeHash(path.dirname(HERE)) : null;
  const browser = files.filter(isBrowserTest);
  const browserReason = o.fast ? 'browser test, left out by --fast' : (await hasPlaywright()) ? null : 'playwright not installed (npm install --no-save playwright && npx playwright install chromium)';
  const pre = browserReason ? browser.map((f) => skipped(f, browserReason)) : [];
  const toRun = files.filter((f) => !browserReason || !browser.includes(f));
  const near = (r) => (r.status === 'PASS' && r.ms > r.limit * NEAR_LIMIT * 1000 ? `  (near its limit of ${r.limit} s)` : '');
  const show = (r) => console.log(`${r.status.padEnd(7)} ${r.name.padEnd(34)} ${(r.ms / 1000).toFixed(1).padStart(6)}s  ${lastLine(r.output).slice(0, 100)}${near(r)}`);
  pre.forEach(show);
  const results = [...pre, ...(await runAll(toRun, o.jobs, o.timeoutS, show))];
  const { ok } = report(o, results);
  if (ok) stamp(o, before, results);
  process.exit(ok ? 0 : 1);
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.on(/** @type {NodeJS.Signals} */ (signal), () => { for (const pid of groups) killGroup(pid); process.exit(Number(code)); });
}
await main();
