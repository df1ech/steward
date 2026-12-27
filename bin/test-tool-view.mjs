#!/usr/bin/env node
// Unit tests of the tool view logic (#134-#137): ANSI runs, word marks of a diff, search-hit parsing, numbered Read
// output, result summaries and durations. Pure functions, no DOM.
import './fixtures/env.mjs';
import { ansiRuns, stripAnsi } from '../public/js/ansi.js';
import { wordMarks } from '../public/js/diff-words.js';
import { bashPattern, parseHits } from '../public/js/hits-parse.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { editContext } from '../lib/agent/messages.js';
import { childEnv } from '../lib/cli.js';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${!c && extra ? ` — ${extra}` : ''}`); };
const J = JSON.stringify;

// ANSI
const runs = ansiRuns('\x1b[1;31mred bold\x1b[0m plain \x1b[92mbright\x1b[39m\x1b[2K end');
ok(runs.length === 4 && runs[0].fg === 1 && runs[0].bold && runs[1].fg === null && !runs[1].bold && runs[2].fg === 10 && runs[3].text === ' end', 'ansiRuns: colours, bold, reset, bright', J(runs));
ok(stripAnsi('a\x1b[0mb\x1b]0;title\x07c\x1b[2Kd') === 'abcd', 'stripAnsi drops SGR, OSC and other CSI sequences');
ok(!stripAnsi('\x1b[38;5;196mx\x1b[0m').includes('[0m') && stripAnsi('\x1b[38;5;196mx\x1b[38;2;1;2;3my') === 'xy', '256 and true colour are consumed');
ok(ansiRuns('<b>x</b>')[0].text === '<b>x</b>', 'markup in output stays text');
ok(ansiRuns('').length === 0, 'empty output has no runs');

// word marks
const m = wordMarks('const color = "red";', 'const color = "blue";');
ok(m && J(m.a.filter((p) => p[1]).map((p) => p[0])) === '["red"]' && J(m.b.filter((p) => p[1]).map((p) => p[0])) === '["blue"]', 'wordMarks marks only the changed word', J(m));
ok(wordMarks('alpha beta gamma', 'one two three') === null, 'wordMarks: unrelated lines get no marks');
ok(wordMarks('x '.repeat(400), 'y '.repeat(400)) === null, 'wordMarks: very long lines are skipped');

// search hits
const g = parseHits('/a/b.js:3:foo bar\n/a/b.js:9:foo\n/a/c.js:1:x');
ok(g && g.length === 2 && g[0].rows.length === 2 && g[0].rows[0].line === 3 && g[0].rows[0].text === 'foo bar', 'parseHits groups path:line:text per file', J(g));
ok(J(parseHits('/a/b.js\n/a/c.js')) === '[{"path":"/a/b.js","rows":[]},{"path":"/a/c.js","rows":[]}]', 'parseHits: a path list (Glob)');
ok(parseHits('Some prose about what happened.\nNothing here.') === null, 'parseHits: prose is not a result');
ok(parseHits('') === null, 'parseHits: empty');
ok(bashPattern("rg -n 'needle' /opt") === 'needle' && bashPattern('grep -rn foo .') === 'foo' && bashPattern('cat x | grep y') === null && bashPattern('ls') === null, 'bashPattern finds the pattern of a plain search only');

// Repairs after the hand test: where Edit sits in its file (#137, issue 169) and colour in the CLI environment (#135, issue 171).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-repair-'));
const file = path.join(dir, 'big.txt');
fs.writeFileSync(file, Array.from({ length: 100 }, (_, i) => `line ${i + 1}: alpha beta gamma delta`).join('\n') + '\n');
const edited = editContext('Edit', { file_path: file, old_string: 'line 50: alpha beta gamma delta', new_string: 'line 50: alpha BETA gamma delta' });
ok(edited?.start === 50 && edited.before.length === 10 && edited.before[9] === 'line 49: alpha beta gamma delta' && edited.after[0] === 'line 51: alpha beta gamma delta', 'editContext: start line and surrounding lines', J(edited));
const multi = editContext('Edit', { file_path: file, old_string: 'line 2: alpha beta gamma delta\nline 3: alpha beta gamma delta', new_string: 'x' });
ok(multi?.start === 2 && multi.before.length === 1 && multi.after[0].startsWith('line 4:'), 'editContext: multi-line old_string, short head', J(multi));
ok(editContext('Edit', { file_path: file, old_string: 'not in the file', new_string: 'x' }) === undefined, 'editContext: unknown text records nothing');
ok(editContext('Edit', { file_path: path.join(dir, 'gone.txt'), old_string: 'a', new_string: 'b' }) === undefined && editContext('Edit', { file_path: 'relative.txt', old_string: 'a', new_string: 'b' }) === undefined, 'editContext: missing or relative file records nothing');
const multiEdit = editContext('MultiEdit', { file_path: file, edits: [{ old_string: 'line 10: alpha', new_string: 'line 10:\nextra\nlines alpha' }, { old_string: 'line 20: alpha', new_string: 'z' }] });
ok(Array.isArray(multiEdit) && multiEdit[0].start === 10 && multiEdit[1].start === 22, 'MultiEdit: each edit is located after the earlier ones', J(multiEdit?.map((x) => x?.start)));
ok(editContext('Write', { file_path: file, content: 'x' }) === undefined && editContext('Bash', { command: 'ls' }) === undefined, 'editContext: only Edit and MultiEdit');
fs.rmSync(dir, { recursive: true, force: true });

// colour: GNU ls prints nothing coloured without a terminal unless COLORTERM or TERM says so
const cliEnv = childEnv({ PATH: process.env.PATH }, { HOME: '/x' });
ok(cliEnv.COLORTERM === 'truecolor' && cliEnv.HOME === '/x', 'childEnv adds COLORTERM', J(cliEnv));
ok(childEnv({ COLORTERM: '24bit' }).COLORTERM === '24bit' && childEnv({}, { COLORTERM: 'x' }).COLORTERM === 'x', 'childEnv: an existing or explicit value wins');
let ls = '';
try { ls = execFileSync('ls', ['-d', '--color=always', '/etc'], { env: { PATH: process.env.PATH, ...cliEnv }, encoding: 'utf8' }); } catch { /* no ls */ }
ok(ls.includes('\x1b['), 'ls --color=always coloured in the CLI environment (no TERM)', J(ls));
console.log(`${good} ok, ${bad} failed`); process.exit(bad ? 1 : 0);
