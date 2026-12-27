#!/usr/bin/env node
// The test gate of a delivery (#464): the runner and steward-lever compute the same hash of a tree, a stamp exists only
// for that exact content, and the lever's own functions refuse a changed tree.
// Usage: node bin/test-gate.mjs   (temporary folders only; needs no root)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { counter } from './fixtures/harness.mjs';
import { treeHash, writeStamp } from './fixtures/gate.mjs';

const { ok, done } = counter();
const lever = fs.readFileSync(new URL('../deploy/steward-lever', import.meta.url), 'utf8');
const functions = lever.split('\n').filter((l) => /^(tree_hash|gate_note)\(\)/.test(l)).join('\n');
const bash = (script, ...args) => { try { return execFileSync('bash', ['-c', `set -o pipefail; RU=x; runuser() { [ "$1 $2 $3" = '-u x --' ] || return 9; shift 3; "$@"; }\n${functions}\n${script}`, 'x', ...args], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } }).trim(); } catch { return null; } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-gate-test-'));
const tree = path.join(dir, 'tree'), stamps = path.join(dir, 'gate');
for (const f of ['b.js', 'a/a.js', 'a/Z name.js', 'node_modules/x.js', '.git/HEAD']) {
  fs.mkdirSync(path.dirname(path.join(tree, f)), { recursive: true });
  fs.writeFileSync(path.join(tree, f), f);
}
const before = treeHash(tree);
ok(/^[0-9a-f]{64}$/.test(before) && bash('tree_hash "$1"', tree) === before, 'runner and lever compute the same tree hash');
fs.writeFileSync(path.join(tree, 'node_modules', 'x.js'), 'other');
ok(treeHash(tree) === before, 'node_modules and .git do not count');
ok(writeStamp(before, 'browser tests run', stamps) !== null || process.env.STEWARD_GATE_DIR === undefined, 'writeStamp answers');
process.env.STEWARD_GATE_DIR = stamps;
writeStamp(before, 'browser tests run');
ok(bash('gate_note "$1" "$2"', stamps, before)?.includes('browser tests run'), 'the lever finds the stamp of the tested tree');
fs.writeFileSync(path.join(tree, 'b.js'), 'changed after the tests');
const after = treeHash(tree);
ok(after !== before && bash('gate_note "$1" "$2"', stamps, after) === null, 'a tree changed after the run has no stamp');
for (let i = 0; i < 25; i++) writeStamp(String(i).padStart(64, '0'), 'x');
ok(fs.readdirSync(stamps).length === 20, 'old stamps are cleaned up');
ok(/die "no green test run for this tree/.test(lever) && lever.indexOf('gate_note "$DATA/gate"') < lever.indexOf('if [ "$MODE" = check ]'), 'the gate is also part of --check');

fs.rmSync(dir, { recursive: true, force: true });
done();
