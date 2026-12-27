// 1.25 proof script: shell quoting of ssh arguments. Usage: node bin/test-shq.mjs
import './fixtures/env.mjs';
import { execFileSync } from 'node:child_process';
import { shq } from '../lib/shell-quote.js';
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const nasty = ['a b', "it's", '$(touch /tmp/shq-pwned)', '`touch /tmp/shq-pwned`', 'x; touch /tmp/shq-pwned', '"q"', '\\', '-n', '', "'; touch /tmp/shq-pwned; '", 'a\nb'];
for (const v of nasty) {
  const out = execFileSync('sh', ['-c', `printf %s ${shq(v)}`]).toString();
  ok(out === v, `round trip through sh: ${JSON.stringify(v)}`);
}
// the same via a second shell level, as ssh + 'sudo sh -c' does
for (const v of nasty) {
  const inner = `printf %s ${shq(v)}`;
  ok(execFileSync('sh', ['-c', `sh -c ${shq(inner)}`]).toString() === v, `nested sh -c: ${JSON.stringify(v)}`);
}
ok(execFileSync('sh', ['-c', 'ls /tmp/shq-pwned 2>&1; true']).toString().includes('No such'), 'no injected command ran');
let threw = false; try { shq('a\0b'); } catch { threw = true; }
ok(threw, 'NUL byte refused');
// a name with space/quote/$(...) is also refused by the existing regex (second layer)
ok(!/^steward-\d{8}-\d{6}\.tar\.gz$/.test("steward-1 $(id).tar.gz"), 'backup name regex refuses it');
const PATH_OK = /^\/[\w.@+/-]+$/;
ok(!PATH_OK.test('/config/a b') && !PATH_OK.test("/config/a'b") && !PATH_OK.test('/config/$(id)'), 'PATH_OK refuses space, quote and $()');
console.log(`\n${good} OK, ${bad} FAIL`); process.exit(bad ? 1 : 0);
