// 1.24 proof script: plan lint (good and bad plan). Usage: node bin/test-plan-lint.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-'));
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const { lintText, lintMessage } = await import('../lib/workplan.js');
const item = (t, na, last = 'middel (~1 M) · subchat', m = 'lokaal (CT 116)') => `- [ ] ${t}\n${na == null ? '' : `  Na: ${na}\n`}${last == null ? '' : `  Last: ${last}\n`}${m == null ? '' : `  Machines: ${m}\n`}`;
const goodPlan = `# Werkplan: x\n\nctx\n\n${item('canary', 'geen')}${item('b', '1')}${item('c', '1, 2')}- [x] done already\n`;
ok(lintText(goodPlan).length === 0, 'good plan has no errors', lintMessage(lintText(goodPlan)));
const itemEn = (t, after, load = 'medium (~1 M) · subchat', m = 'local (CT 116) (read)') => `- [ ] ${t}\n  After: ${after}\n  Load: ${load}\n  Machines: ${m}\n  Kind: code\n`;
const englishPlan = `# Work plan: x\n\nUnattended: yes\n\n${itemEn('a', 'none')}${itemEn('b', '1', 'small (~0.5 M) · bundle', 'none')}`;
ok(lintText(englishPlan).length === 0, 'a plan in the English keywords has no errors', lintMessage(lintText(englishPlan)));
ok(lintText(`# W\nUnattended: maybe\n${itemEn('a', 'none')}`).some((e) => /Unattended/.test(e.message)), 'an unclear Unattended value is a lint error');
const e1 = lintText(`# W\n${item('a', null)}`);
ok(e1.length === 1 && /Missing "After:"/.test(e1[0].message), 'missing Na');
const e2 = lintText(`# W\n${item('a', 'geen', null)}`);
ok(e2.length === 1 && /"Load:"/.test(e2[0].message), 'missing Last');
const e3 = lintText(`# W\n${item('a', 'geen', 'middel · subchat')}`);
ok(e3.length === 1 && /no estimate/.test(e3[0].message), 'Last without estimate');
const e4 = lintText(`# W\n${item('a', 'geen', undefined, null)}`);
ok(e4.length === 1 && /"Machines:"/.test(e4[0].message), 'missing Machines');
const e5 = lintText(`# W\n${item('a', '7')}${item('b', '2')}`);
ok(e5.some((e) => e.point === 1 && /does not exist/.test(e.message)) && e5.some((e) => e.point === 2 && /itself/.test(e.message)), 'nonexistent and self reference');
const e6 = lintText(`# W\n${item('a', '3')}${item('b', '1')}${item('c', '2')}${item('d', 'geen')}`);
ok(e6.map((e) => e.point).join() === '1,2,3' && e6.every((e) => /cycle/.test(e.message)), 'cycle 1→3→2→1 found, item 4 clean', lintMessage(e6));
// Audit 6a: what used to be read as something else, or disappeared, is a lint error now.
{
  const { parsePlan, afterNumbers } = await import('../lib/workplan/plan.js');
  const say = (t) => lintMessage(lintText(t));
  const four = (na) => `# W\n${item('a', 'geen')}${item('b', 'geen')}${item('c', 'geen')}${item('d', 'geen')}${item('e', na)}`;
  // #325: the written number is the place
  const numbered = `# W\n${item('1. a', 'geen')}${item('**1b.** b', '1')}${item('2) c', '2')}`;
  ok(/item 2: The item is written as "1b" but is number 2/.test(say(numbered)) && /item 3: The item is written as "2" but is number 3/.test(say(numbered)), '#325 a written number that is not the place', say(numbered));
  ok(lintText(`# W\n${item('1. a', 'geen')}${item('**2.** b', '1')}${item('3.5 GB to clean up', '2')}${item('4th disk', '3')}`).length === 0, '#325 the right numbers, and a number that is part of the text, are fine');
  // #383, #535: only item numbers and "none"
  for (const na of ['alle', 'alles hierboven', 'vorige', 'item two', '4-1', '1 t/m 4', '1 to 4', '1..4', 'punt 2 (duurt 3 min)', '1b', '1-99999999', '2,', '-1'])
    ok(lintText(four(na)).some((e) => e.point === 5 && /is not understood/.test(e.message)), `#383 "Na: ${na}" is refused`, say(four(na)));
  const forms = [['2, 3', '2,3'], ['1-4', '1,2,3,4'], ['1 – 3, 4', '1,2,3,4'], ['punt 2 en 4', '2,4'], ['punten 1, 2 en punt 3.', '1,2,3'], ['items 1 and 2', '1,2'], ['1, 2, en 3', '1,2,3'], ['2,3', '2,3'], ['geen', ''], ['none.', ''], ['-', '']];
  for (const [na, want] of forms) ok(parsePlan(four(na)).points[4].after?.join() === want && lintText(four(na)).length === 0, `#383 "Na: ${na}" is read as [${want}]`, say(four(na)));
  const t0 = Date.now();
  parsePlan(four('1-99999999'));
  afterNumbers('1 , '.repeat(200_000)); afterNumbers(`1${' '.repeat(200_000)}x`);
  ok(Date.now() - t0 < 500, '#535 a huge range or a long line costs nothing', `${Date.now() - t0} ms`);
  ok(lintText(four('1-900')).length === 5 + 1, '#535 a range past the end gives a few errors, not hundreds', String(lintText(four('1-900')).length));
  // #391: text that reaches no sub-chat
  const stray = `# W\n${item('a', 'geen')}\n## Rules for all items\nNEVER clean the database\n---\n<!-- note -->\n${item('b', '1')}`;
  ok(/Line 7 \("## Rules for all items"\) is not indented/.test(say(stray)) && /Line 8 \("NEVER clean/.test(say(stray)) && lintText(stray).length === 2, '#391 text and headings after the first item', say(stray));
  const long = `# W\n${'x'.repeat(24_100)}\n${item('a', 'geen')}`;
  ok(/The context above the first item has 24104 characters; only the first 24000/.test(say(long)), '#391 a context above the limit', say(long));
  ok(lintText(`${stray}${long}`.replaceAll('- [ ]', '- [x]')).length === 0, '#391 a finished plan is left alone');
  // #540: the first line must be unique, also against a ticked item
  const twins = `# W\n${item('Clean **up**', 'geen')}${item('other', 'geen')}${item('clean  up', '1')}`;
  ok(/item 1: The first line is the same as that of item 3/.test(say(twins)) && /item 3: .*item 1/.test(say(twins)) && lintText(twins).length === 2, '#540 two items with the same first line', say(twins));
  ok(/item 3: /.test(say(twins.replace('- [ ]', '- [x]'))), '#540 also when the other one is ticked');
  // #392: a check that may never run
  const { checkProblems } = await import('../lib/workplan/check-lint.js');
  ok(checkProblems({ check: null }).length === 0 && checkProblems({ check: { command: 'rm -rf /tmp/x', machine: null }, machines: [] }).length === 2, '#392 every reason that is certain already');
  const check = (c, m) => say(`# W\n${item('a', 'geen', undefined, m)}  Check: ${c}\n`);
  ok(/not in the Machines line/.test(check('test -f /etc/hostname', 'geen')), '#392 a check on a machine that the item does not name', check('test -f /etc/hostname', 'geen'));
  ok(/not a read-only command/.test(check('systemctl restart nginx @pve', 'pve')), '#392 a check that changes something', check('systemctl restart nginx @pve', 'pve'));
  ok(check('test -f /etc/hostname @pve', 'pve') === '', '#392 a reading check on another machine is no error', check('test -f /etc/hostname @pve', 'pve'));
}
ok(lintText('# W\nnothing').length === 1, 'plan without items');
// #114 Worktree header, #115 Check line
ok(lintText(`# W\nWorktree: /srv/repo\n${itemEn('a', 'none')}`).length === 0, '#114 a good Worktree header lints clean');
ok(lintText(`# W\nWorktree: ../repo\n${itemEn('a', 'none')}`).some((e) => /Worktree/.test(e.message)), '#114 a relative or ".." Worktree path is a lint error');
ok(lintText(`# W\n${itemEn('a', 'none')}  Check: test -f /x @${'local (CT 116)'}\n`).length === 0, '#115 a Check line lints clean');
ok(lintText(`# W\n${itemEn('a', 'none')}  Check:\n`).some((e) => /no command/.test(e.message)), '#115 a Check line without command is a lint error');
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
