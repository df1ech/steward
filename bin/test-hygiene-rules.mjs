// The rules of bin/test-code-hygiene.mjs on a probe tree: history comments (dates, chat quotes, item numbers, version
// stamps) are found in JS, CSS, shell and unit files; ordinary comments are not. Usage: node bin/test-hygiene-rules.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { counter } from './fixtures/harness.mjs';
import { scan } from './test-code-hygiene.mjs';
const { ok, done } = counter();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hygiene-'));
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
put('lib/a.js', ['// Changed on 20' + '26-12-21 after a report', '// As the user said (user 20' + '26-12-18)', '// The panel (item 1' + '1) shows plans', '// Cache since 1.' + '23 for speed', '// Plain: a cache for speed, 1.5 s timeout', 'export const x = 1;'].join('\n'));
put('public/s.css', ['/* 0.' + '99 (item 4): wide buttons */', '/* Buttons: wide enough for a thumb */', '.a { font: .8rem/1.45 x; }'].join('\n'));
put('deploy/tool', ['#!/bin/sh', '# /usr/local/sbin/tool (root:root 0755, 1.' + '23). Does things.', '# Plain shell comment', 'echo hi'].join('\n'));
put('deploy/x.service', ['# x.service (1.' + '23, from deploy/)', '[Service]'].join('\n'));
const hits = scan(dir)['history-comment'];
const at = (f) => (hits[f] || []).map((h) => h.line);
ok(JSON.stringify(at('lib/a.js')) === '[1,2,3,4]', 'JS: date, chat quote, item number, "since <version>"; not a plain number', JSON.stringify(at('lib/a.js')));
ok(JSON.stringify(at('public/s.css')) === '[1]', 'CSS: a version prefix, not an ordinary comment', JSON.stringify(at('public/s.css')));
ok(JSON.stringify(at('deploy/tool')) === '[2]' && JSON.stringify(at('deploy/x.service')) === '[1]', 'shell and unit files: a version in parentheses', JSON.stringify(hits));
// A test that fetches a real site (#727), and an assertion that cannot fail (#889).
const site = 'https://' + 'site.org/';
put('bin/test-net.mjs', [`await webFetch('${site}');`, "await fetch('http://127.0.0.1:1/');", `await denies(webFetch('${site}'), 'refused');`].join('\n'));
put('bin/test-switched.mjs', `if (process.env.STEWARD_TEST_INTERNET === '1') await fetch('${site}');`);
put('bin/test-vacuous.mjs', ['x || true', 'x || process.env.A === undefined', 'row.n >= 0', 'row.n >= 1'].map((c) => `ok(${c}, 'a');`).join('\n'));
const all = scan(dir);
ok(JSON.stringify(Object.keys(all['network-in-test'])) === '["bin/test-net.mjs"]' && all['network-in-test']['bin/test-net.mjs'].length === 1, 'only the unguarded public fetch is reported', JSON.stringify(all['network-in-test']));
ok(all['vacuous-assertion']['bin/test-vacuous.mjs']?.map((h) => h.line).join() === '1,2,3', 'the three shapes of an assertion that cannot fail', JSON.stringify(all['vacuous-assertion']));
fs.rmSync(dir, { recursive: true, force: true });
done();
