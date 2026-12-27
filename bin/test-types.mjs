#!/usr/bin/env node
// Type check of all JavaScript sources (#251): TypeScript checkJs with the same options as `codecheck --only types`
// reports no error. A file with a deliberate type error must be reported, so that a broken setup cannot pass silently.
// tsc is not a dependency of the app: it is taken from TSC, the PATH or the usual places (its node_modules also holds
// @types/node). Without tsc the result is SKIP, never PASS (#467).
// optional: devtools
// Usage: node bin/test-types.mjs   (TSC=/path/to/tsc to choose the compiler)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { findTool } from './fixtures/devtools.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_CODE = 77;
const PRUNE = new Set(['node_modules', '.git', 'vendor', 'dist', 'coverage']);
const SOURCE = /\.(?:m|c)?js$/;
const SHOWN = 20;

// <node_modules>/typescript/bin/tsc → <node_modules>/@types, where codecheck also takes the Node types from.
const typeRootsOf = (tsc) => path.join(path.dirname(tsc), '..', '..', '@types');

function sourceFiles(dir, rel = '', out = []) {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) { if (!PRUNE.has(e.name)) sourceFiles(dir, r, out); } else if (e.isFile() && SOURCE.test(e.name)) out.push(r);
  }
  return out;
}

function typeErrors(tsc, cwd, files) {
  const args = [tsc, '--noEmit', '--allowJs', '--checkJs', '--skipLibCheck', '--target', 'es2022', '--module', 'nodenext',
    '--moduleResolution', 'nodenext', '--lib', 'es2022,dom,dom.iterable', '--types', 'node', '--typeRoots', typeRootsOf(tsc),
    '--pretty', 'false', ...files];
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, errors: `${r.stdout || ''}${r.stderr || ''}`.split('\n').filter((l) => / error TS\d+:/.test(l)) };
}

const tsc = findTool('tsc', 'TSC');
if (!tsc || !fs.existsSync(path.join(typeRootsOf(tsc), 'node'))) {
  console.log('SKIP tsc with @types/node not found (set TSC)');
  process.exit(SKIP_CODE);
}

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-types-'));
try {
  fs.writeFileSync(path.join(probeDir, 'probe.js'), "const el = document.getElementById('x');\nel.value = 'y';\n");
  const probe = typeErrors(tsc, probeDir, ['probe.js']);
  ok(probe.errors.length === 1 && /TS2339/.test(probe.errors[0]), 'the check reports a type error (HTMLElement has no value)', probe.errors.join(' | '));
} finally { fs.rmSync(probeDir, { recursive: true, force: true }); }

const files = sourceFiles(ROOT);
ok(files.length > 300, 'the sources are found', `${files.length} files`);
const all = typeErrors(tsc, ROOT, files);
ok(all.status === 0 && all.errors.length === 0, 'no type errors in server, lib, bin, deploy and public', `${all.errors.length} errors (exit ${all.status})${all.errors.length ? `: ${all.errors.slice(0, SHOWN).join(' | ')}` : ''}`);

console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
