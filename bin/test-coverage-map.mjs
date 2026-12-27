#!/usr/bin/env node
// Coverage guard: every module in lib/ is named (as lib/<path>) and every script in bin/ (by its file name) by at least one
// bin/test-*.mjs, or is listed with a reason in bin/coverage-allowlist.json. The allowlist may only shrink: an entry whose module now has a test, or that
// no longer exists, fails the guard until it is removed, so the gap cannot quietly reopen.
// Also: a test that a reason names must exist, the tests in GUARDS must exist, and .gitignore may not match a source
// file (a delivery drops such a file without a word; that is how the test of the backup content was lost, #340).
// Usage: node bin/test-coverage-map.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.join(path.dirname(BIN), 'lib');
const ALLOWLIST = path.join(BIN, 'coverage-allowlist.json');

const modules = fs.readdirSync(LIB, { recursive: true, encoding: 'utf8' }).filter((f) => /\.m?js$/.test(f)).map((f) => f.split(path.sep).join('/')).sort();
// Without comments: a mention in a comment is no test (#633). A // after a colon or quote (a URL) stays.
const noComments = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n').replace(/\s\/\/\s.*$/gm, '');
const tests = fs.readdirSync(BIN).filter((f) => /^test-.*\.mjs$/.test(f)).map((f) => noComments(fs.readFileSync(path.join(BIN, f), 'utf8')));
const named = (m) => tests.some((t) => t.includes(`lib/${m}`));
const allow = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8'))).filter(([k]) => k !== '_'));

// Tests that are the only guard of something no other test would miss.
const GUARDS = { 'test-backup-content': 'no password hashes, sessions or keys in a backup', 'test-mask': 'secrets in text that is shown or sent out' };

const problems = [];
const exists = (test) => fs.existsSync(path.join(BIN, `${test}.mjs`));
for (const [test, what] of Object.entries(GUARDS)) if (!exists(test)) problems.push(`bin/${test}.mjs is gone; it guards: ${what}`);
for (const m of modules) if (!named(m) && !Object.hasOwn(allow, m)) problems.push(`lib/${m}: no test names it; add bin/test-<name>.mjs (or, with a reason, an entry in ${path.basename(ALLOWLIST)})`);
// The scripts beside the tests: a command, hook or helper without any test is the same gap (#729).
const scripts = fs.readdirSync(BIN).filter((f) => /\.(m?js|sh)$/.test(f) && !f.startsWith('test-'));
for (const s of scripts) if (!tests.some((t) => t.includes(s)) && !Object.hasOwn(allow, `bin/${s}`)) problems.push(`bin/${s}: no test names it`);
for (const [m, why] of Object.entries(allow)) {
  if (m.startsWith('bin/')) {
    if (!scripts.includes(m.slice(4))) problems.push(`${path.basename(ALLOWLIST)}: ${m} does not exist any more; remove the entry`);
  } else if (!modules.includes(m)) problems.push(`${path.basename(ALLOWLIST)}: ${m} does not exist any more; remove the entry`);
  else if (named(m)) problems.push(`${path.basename(ALLOWLIST)}: lib/${m} has a test now; remove the entry`);
  if (typeof why !== 'string' || why.trim().length < 10) problems.push(`${path.basename(ALLOWLIST)}: ${m} needs a reason`);
  for (const [test] of String(why).matchAll(/\btest-[a-z0-9-]+/g)) if (!exists(test)) problems.push(`${path.basename(ALLOWLIST)}: ${m} names ${test}, which does not exist`);
}
// Every file of the source tree against .gitignore, in an empty repository so it works without a .git of its own.
const ROOT = path.dirname(BIN);
const NOT_SOURCE = new Set(['node_modules', '.git', 'data', 'logs']);
const sources = fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => !NOT_SOURCE.has(e.name))
  .flatMap((e) => (e.isDirectory() ? fs.readdirSync(path.join(ROOT, e.name), { recursive: true, encoding: 'utf8' }).map((f) => path.join(e.name, f)) : [e.name]))
  .filter((f) => /\.(m?js|css|html|json|md|sh|py|toml|service|timer|svg|webmanifest)$/.test(f));
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ignore-check-'));
try {
  execFileSync('git', ['init', '-q', repo]);
  fs.copyFileSync(path.join(ROOT, '.gitignore'), path.join(repo, '.gitignore'));
  const r = spawnSync('git', ['-C', repo, 'check-ignore', '--no-index', '--stdin'], { input: `${sources.join('\n')}\n`, encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 1) problems.push(`git check-ignore failed: ${r.stderr}`); // 1 = nothing is ignored
  for (const f of r.stdout.split('\n').filter(Boolean)) problems.push(`${f}: .gitignore matches it, so a delivery would silently drop it`);
} finally { fs.rmSync(repo, { recursive: true, force: true }); }

const tested = modules.filter(named).length;
for (const p of problems) console.log(`FAIL ${p}`);
console.log(problems.length ? `\n${problems.length} problem(s)` : `OK: ${tested} of ${modules.length} lib modules named by a test, ${Object.keys(allow).length} on the allowlist with a reason`);
process.exit(problems.length ? 1 : 0);
