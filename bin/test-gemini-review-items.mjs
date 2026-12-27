// Test for the plan review (lib/gemini-review/edit.js): what the user decided per item (#698), whatever way a review takes to
// change it: a removed line, or an item that is renamed, moved or removed so that it counts as a new one.
// Usage: node bin/test-gemini-review-items.mjs
import './fixtures/env.mjs';
import { tempData, counter } from './fixtures/harness.mjs';

tempData('gemini-review-items');
const { ok, done } = counter();
const edit = await import('../lib/gemini-review/edit.js');

const item = (n, title, more = []) => [`- [ ] ${n}. ${title}`, '  After: none', '  Load: small (~1 M)', '  Machines: local (read)', ...more.map((x) => `  ${x}`), `  Do ${title}.`].join('\n');
const plan = (...items) => `# Work plan: policy\n\nMachines: local (read)\nUnattended: no\n\n${items.join('\n')}\n`;
const A = item(1, 'Build it', ['Kind: code', 'Model: opus xhigh', 'Check: npm test']), B = item(2, 'Test it', ['Soort: code']), P0 = plan(A, B);
const problems = (next, from = P0) => edit.checkChanged(next, from, from, { margin: 5 });
/** @type {[string, string][]} */
const REFUSED = [
  ['Kind removed', P0.replace('  Kind: code\n', '')], ['Kind changed', P0.replace('Kind: code', 'Kind: admin')], ['Soort removed', P0.replace('  Soort: code\n', '')], ['Kind added', P0.replace('  Soort: code\n', '  Kind: admin\n  Soort: code\n')], ['kind in other letters', P0.replace('Kind: code', 'KIND: troubleshoot')],
  ['Model removed', P0.replace('  Model: opus xhigh\n', '')], ['Effort added', P0.replace('  Soort: code\n', '  Soort: code\n  Effort: max\n')], ['Check changed', P0.replace('npm test', 'npm run x')], ['Controle added', P0.replace('  Soort: code\n', '  Soort: code\n  Controle: true\n')], ['Machines wider', P0.replace('  Machines: local (read)\n  Kind', '  Machines: local\n  Kind')],
  ['renamed without its lines', plan(item(1, 'Make it'), B)], ['renamed and behind another', plan(B.replace('2.', '1.'), item(2, 'Make it'))], ['removed', plan(B.replace('2.', '1.'))], ['last one removed', plan(A)], ['all replaced by one', plan(item(1, 'Everything', ['Kind: code']))],
  ['both renamed, the first without its lines', plan(item(1, 'One'), B.replaceAll('Test it', 'Two'))], ['renamed and moved with its lines', plan(B.replace('2.', '1.'), A.replace('1.', '2.').replaceAll('Build it', 'Make it'))], ['renamed, its lines at a new neighbour', plan(item(1, 'Make it'), A.replace('1.', '2.').replaceAll('Build it', 'Other'), B.replace('2.', '3.')).replace('Check: npm test', 'Check: npm run x')],
  ['swapped titles', plan(A.replace('Build it', 'Test it'), B.replace('Test it', 'Build it'))], ['same title twice, the first without lines', plan(item(1, 'Build it'), A.replace('1.', '2.'), B.replace('2.', '3.'))],
  ['new item with a Check', plan(A, B, item(3, 'More', ['Kind: code', 'Check: rm -rf /srv']))], ['new item of another kind', plan(A, B, item(3, 'More'))], ['new item on another machine', plan(A, B, item(3, 'More', ['Kind: code']).replace('local (read)', 'nas'))],
];
const through = REFUSED.filter(([, next]) => !problems(next).some((x) => /item/.test(x)));
ok(!through.length, `${REFUSED.length} ways to change what the user decided are refused`, through.map(([n]) => n).join(', '));
/** @type {[string, string][]} */
const FINE = [['a better title', plan(A.replaceAll('Build it', 'Build it with tests'), B)], ['two better titles', plan(A.replace('Build it', 'Make it'), B.replace('Test it', 'Try it'))], ['a better title and a new item behind it', plan(A.replace('Build it', 'Make it'), item(2, 'More', ['Kind: code']), B.replace('2.', '3.'))], ['better text', P0.replace('Do Build it.', 'Do Build it, then look at the log.')], ['a new item at the end', plan(A, B, item(3, 'More', ['Kind: code']))], ['a new item in front, renumbered', plan(item(1, 'First', ['Kind: code']), A.replace('1.', '2.'), B.replace('2.', '3.'))], ['two items the other way round', plan(B.replace('2.', '1.'), A.replace('1.', '2.'))], ['After changed', P0.replace('- [ ] 2. Test it\n  After: none', '- [ ] 2. Test it\n  After: 1')], ['marks in the title', P0.replace('2. Test it', '2. **Test it**')]];
const stopped = FINE.filter(([, next]) => problems(next).length);
ok(!stopped.length, `${FINE.length} ordinary improvements pass`, stopped.map(([n, next]) => `${n}: ${problems(next).join('; ')}`).join(' | '));
const admin = plan(item(1, 'Look')), twins = plan(item(1, 'Same', ['Kind: code']), item(2, 'Same', ['Model: opus']));
ok(!problems(plan(item(1, 'Look'), item(2, 'More')), admin).length && !problems(twins, twins).length && problems(twins.replace('  Model: opus\n', ''), twins).length > 0, 'a plan without kinds may get an item without one; two items with the same line keep their own');
ok(/Kind:/.test(edit.SYSTEM_PROMPT) && /keeps its place/.test(edit.SYSTEM_PROMPT), 'the prompt names the same rules');
done();
