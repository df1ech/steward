// Proof script for #250: steward-lever newer() treats 1.74.0 as equal to 1.74. Usage: node bin/test-lever-newer.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../deploy/steward-lever', import.meta.url), 'utf8').split('\n').filter((l) => /^(norm|newer|semver_of)\(\)/.test(l)).join('\n');
const newer = (a, b) => { try { execFileSync('bash', ['-c', `${src}\nnewer "$1" "$2"`, 'x', a, b]); return true; } catch { return false; } };
let bad = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) bad++; };
ok(!newer('1.74', '1.74.0'), '1.74 -> 1.74.0 is not newer');
ok(!newer('1.74.0', '1.74'), '1.74.0 -> 1.74 is not newer');
ok(!newer('1.74', '1.74'), 'equal version is not newer');
ok(newer('1.99', '2.00'), '1.99 -> 2.00 is newer');
ok(!newer('2.00', '1.99'), '2.00 -> 1.99 is not newer');
ok(newer('1.74', '1.75'), '1.74 -> 1.75 is newer');
ok(newer('1.74.0', '1.75'), '1.74.0 -> 1.75 is newer');
// package.json holds the semver form that bin/new-version.mjs makes; the helper has to recognise it, also with a zero.
const semver = (v) => execFileSync('bash', ['-c', `${src}\nsemver_of "$1"`, 'x', v]).toString();
for (const [v, want] of [['1.99', '1.99.0'], ['2.00', '2.0.0'], ['2.09', '2.9.0'], ['2.10', '2.10.0'], ['2.08.1', '2.8.1']]) ok(semver(v) === want, `${v} is ${semver(v)} in package.json`);
process.exit(bad ? 1 : 0);
