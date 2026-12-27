// Proof script for #128: the numbered TUI choices in the terminal tab (public/js/terminal-prompts.js, pure part).
// Usage: node bin/test-terminal-prompts.mjs
import './fixtures/env.mjs';
import { bottomLines, findChoices, SCAN_LINES } from '../public/js/terminal-prompts.js';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const labels = (x) => x.map((c) => `${c.n}:${c.label}`).join('|');

const claude = ['╭──────────────╮', '│ Bash command │', '│   ls -la     │', '│ Do you want to proceed?', '│ ❯ 1. Yes', "│   2. Yes, and don't ask again for ls commands", '│   3. No, and tell Claude what to do differently (esc)', '╰──────────────╯'];
let r = findChoices(claude);
ok(r.length === 3 && r[0].label === 'Yes' && r[2].n === 3, 'Claude Code permission prompt gives three buttons', labels(r));
ok(r.every((c) => c.label.length <= 40), 'labels are cut to 40 characters');
ok(findChoices(['Do you trust this folder?', '  1) Yes, proceed', '  2) No, exit', '', 'Enter to confirm · Esc to exit']).length === 2, 'brackets, an empty line and one hint line below are fine');
ok(findChoices(['Plan:', '1. Read the code', '2. Write the test', '3. Commit', 'I will now start.', 'Reading lib/a.js', 'Done reading.', 'Next step running.', '> ']).length === 0,
  'a numbered list with more than three lines of text below is old output, no buttons');
ok(findChoices(['1. only one']).length === 0, 'a single numbered line is no choice');
ok(findChoices(['2. Two', '3. Three']).length === 0, 'a list that does not start at 1 is no choice');
ok(findChoices(['1. a', '3. c']).length === 0, 'a gap in the numbers breaks the list');
r = findChoices(['1. old a', '2. old b', 'text', '1. Yes', '2. No']);
ok(labels(r) === '1:Yes|2:No', 'the last list wins', labels(r));
r = findChoices(['❯ 1. A very long option that wraps', '     onto a second line', '  2. No']);
ok(r.length === 2, 'a wrapped option line in between does not break the list', labels(r));
const many = Array.from({ length: SCAN_LINES + 5 }, (_, i) => (i < 3 ? `${i + 1}. far away` : 'x'));
ok(findChoices(many).length === 0, `only the bottom ${SCAN_LINES} lines count`);
ok(findChoices(null).length === 0 && findChoices([undefined, null]).length === 0, 'no lines or junk gives nothing');
// A fake xterm: 40 rows, the prompt right after clearing the screen (top rows), the cursor on the row below it.
const screen = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', ''];
const fakeTerm = { rows: 40, buffer: { active: { baseY: 0, cursorY: 3, getLine: (i) => ({ translateToString: () => screen[i] ?? '' }) } } };
ok(findChoices(bottomLines(fakeTerm)).length === 2, 'a prompt near the top of a cleared screen is found (lines up to the cursor)');
console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
