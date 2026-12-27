#!/usr/bin/env node
// bin/new-version.mjs on a copy: the step from x.99 to a whole number, the cache name of the offline page, and that a
// run that cannot finish changes nothing (#729, #894).
// Usage: node bin/test-new-version.mjs   (temporary folders only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const BIN = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-version-'));
let n = 0;
/** @param {string} version @param {{ sw?: string | null, changelog?: string | null }} [files] */
function app(version, { sw = "const CACHE = 'steward-offline-0';\n", changelog = '# Changelog\n\n## old\n' } = {}) {
  const dir = path.join(root, `a${n++}`);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public'));
  fs.copyFileSync(path.join(BIN, 'new-version.mjs'), path.join(dir, 'bin', 'new-version.mjs'));
  fs.writeFileSync(path.join(dir, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x","version":"0.0.0"}\n');
  if (sw !== null) fs.writeFileSync(path.join(dir, 'public', 'sw.js'), sw);
  if (changelog !== null) fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog);
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  const state = () => JSON.stringify(['VERSION', 'package.json', 'public/sw.js', 'CHANGELOG.md'].map(read));
  return { read, state, run: (...a) => spawnSync(process.execPath, [path.join(dir, 'bin', 'new-version.mjs'), ...a], { encoding: 'utf8' }) };
}

for (const [from, to, semver] of [['1.99', '2.00', '2.0.0'], ['2.00', '2.01', '2.1.0'], ['2.09', '2.10', '2.10.0'], ['0.001', '0.10', '0.10.0'], ['9.99', '10.00', '10.0.0']]) {
  const a = app(from);
  const r = a.run('change');
  ok(r.status === 0 && a.read('VERSION') === `${to}\n` && JSON.parse(a.read('package.json')).version === semver, `${from} → ${to}`, r.stderr + a.read('VERSION'));
  ok(a.read('public/sw.js').includes(`'steward-offline-${to}'`) && a.read('CHANGELOG.md').includes(`## ${to} (`), `${to}: cache name and change log follow`);
}
/** @type {Array<[string, { sw?: string, changelog?: null }]>} */
const BROKEN = [['no change log', { changelog: null }], ['an offline page without a cache name', { sw: 'const NAME = 1;\n' }]];
for (const [what, options] of BROKEN) {
  const a = app('1.50', options);
  const before = a.state();
  const r = a.run('change');
  ok(r.status === 1 && a.state() === before && /nothing was changed/.test(r.stderr), `${what}: nothing is changed`, r.stderr.slice(0, 200));
}
const without = app('1.50', { sw: null });
ok(without.run('change').status === 0 && without.read('VERSION') === '1.51\n', 'without an offline page it just works');
ok(app('1.50').run().status === 1, 'a description is required');
fs.rmSync(root, { recursive: true, force: true });
done();
