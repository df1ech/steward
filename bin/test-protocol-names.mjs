// Protocol values that crossed over to English: new writes use the English name, and wherever an older writer can
// still send the Dutch one (a steward command of the previous release, an older copy of a remote script, a bookmarked
// address, the root helper) the reader takes both.
// Usage: node bin/test-protocol-names.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

// --- internal socket: the notice action ---
const { startIntern, sendIntern } = await import('../lib/restart.js');
const got = [];
const intern = await startIntern({ notice: (v) => { got.push(v.text); } }, { checkMs: 3_600_000 });
ok((await sendIntern({ kind: 'notice', conversation: 'c1', text: 'new' })).ok === true, 'the notice action answers');
ok((await sendIntern({ kind: 'melding', conversation: 'c1', text: 'old' })).ok === true, 'the old action name of the previous release reaches the notice action');
ok(got.join() === 'new,old', 'both notices arrived', got.join());
const unknown = await sendIntern({ kind: 'toString' });
ok(unknown.ok === false && unknown.error === 'unknown kind', 'a name that is no action is refused (also an Object.prototype name)', JSON.stringify(unknown));
await intern.close?.();
ok(/^ {2}notice: \(/m.test(read('server.js')) && !/^ {2}melding: \(/m.test(read('server.js')), 'server.js registers the action as notice');
ok(read('bin/steward.js').includes("sendIntern({ kind: 'notice',") && !read('bin/steward.js').includes("kind: 'melding'"), 'the steward command sends notice');
// The root helper steward-start-watcher passes --wachter; the command must keep understanding it.
ok(/a === '--watcher' \|\| a === '--wachter'/.test(read('bin/steward.js')), 'steward restart takes --watcher and the helper\'s --wachter');

// --- fallback: English remote output, the parser reads both ---
const F = await import('../lib/fallback.js');
for (const [out, want] of [['NONE none of the files exists', 'none of the files exists'], ['ERROR tar failed', 'tar failed'],
  ['GEEN opslag x is 90% vol', 'opslag x is 90% vol'], ['FOUT tar mislukt', 'tar mislukt']]) {
  ok(F.lastLines({ stdout: `REMOVED steward-1\n${out}\n`, error: '', code: 4 }) === want, `the reason of "${out.split(' ')[0]}" loses its marker`, F.lastLines({ stdout: out, error: '', code: 4 }));
}
const snapshot = read('bin/fallback-snapshot.sh'), fallbackSrc = read('lib/fallback.js');
const echoes = [...`${snapshot}\n${fallbackSrc}`.matchAll(/echo "([A-Z]+) /g)].map((m) => m[1]);
ok(echoes.length >= 8 && echoes.every((w) => ['OK', 'NONE', 'ERROR', 'REMOVED', 'WARNING'].includes(w)), 'the remote scripts answer with OK/NONE/ERROR/REMOVED/WARNING', [...new Set(echoes)].join(' '));
ok(!/\b(mislukt|bestaat|ongeldig|opslag|bestond)\b/.test(snapshot.replace(/^#.*$/gm, '')), 'fallback-snapshot.sh has no Dutch output left');
ok(F.skipsLocal('/etc/a.conf.before-steward-120000-ab12') && F.skipsLocal('/etc/a.conf.voor-steward-120000-ab12'), 'a copy of an earlier fallback (.before- and the old .voor-) is not copied again');
ok(!F.skipsLocal('/etc/a.conf') && !F.skipsLocal('/etc/before-x.conf'), 'an ordinary file is copied');

// --- work plan panel: bookmarked addresses with the Dutch box names ---
const panel = read('public/js/workplans.js');
ok(/const OLD_BOX = \{ bewerk: 'edit', verschil: 'difference' \};/.test(panel) && panel.includes('const box = OLD_BOX[part] || part;'), 'a bookmarked #plan/bewerk opens the edit box');

console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
