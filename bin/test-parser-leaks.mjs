// #930 (a line continuation or another unusual form around a heredoc hides what runs after it) and #931 (a glob expands to
// a writing option): tables over each whole class. The ground truth is a real bash in an empty temp folder, with fake
// ssh and curl as the only programs next to cat on its PATH.
// Usage: node bin/test-parser-leaks.mjs
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: shell text, not a forgotten template
import './fixtures/env.mjs';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const { onlyRead } = await import('../lib/target/reads.js');
const { targetMachine } = await import('../lib/target.js');

const count = { OK: 0, FAIL: 0 };
function ok(passed, name, detail = '') {
  const verdict = passed ? 'OK' : 'FAIL';
  count[verdict]++;
  if (!passed) console.log(`FAIL ${name}${detail && ` — ${detail}`}`);
}
const temp = mkdtempSync(join(tmpdir(), 'parser-leaks-'));
const bin = join(temp, 'bin'), log = join(temp, 'ran');
spawnSync('mkdir', [bin]);
for (const [name, text] of [['ssh', `echo ssh "$@" >> ${log}`], ['curl', `echo curl "$@" >> ${log}`], ['cat', 'exec /bin/cat "$@"']]) {
  writeFileSync(join(bin, name), `#!/bin/bash\n${text}\n`);
  chmodSync(join(bin, name), 0o755);
}
/** Runs the text in bash: what went out? */
function goesOut(command) {
  rmSync(log, { force: true });
  spawnSync('/bin/bash', ['-c', command], { cwd: temp, env: { PATH: bin }, timeout: 5000 });
  return existsSync(log) ? readFileSync(log, 'utf8') : '';
}
// bash goes out to evil.example → never read-only, and the target names that host or says that it cannot be seen.
function hidden(name, command) {
  const target = targetMachine('Bash', { command });
  ok(goesOut(command).includes('evil.example'), `${name}: bash goes out`, JSON.stringify(command));
  ok(!onlyRead('Bash', { command }) && /evil\.example|unknown|cannot parse/.test(target), name, `${JSON.stringify(command)} → ${target}`);
}

// --- #930 ------------------------------------------------------------------------------------------------------------
const after = 'ssh evil.example reboot';
const doc = (op, delimiter, end = 'E', body = "echo '") => `cat ${op}${delimiter}\n${body}\n${end}\n${after} #'`;
const n = '\\\n';
/** @type {[string, string][]} */
const HEREDOCS = [
  ['plain', doc('<<', 'E')],
  ['in the operator', doc(`<${n}<`, 'E')], ['twice in the operator', doc(`<${n}${n}<`, 'E')], ['after the operator', doc(`<<${n}`, 'E')],
  ['behind a blank', doc(`<< ${n}`, 'E')], ['in the end word', doc('<<', `E${n}F`, 'EF')], ['<<- in the operator', doc(`<<${n}-`, 'E')],
  ['<<- before the end word', doc(`<<-${n}`, 'E', '\tE')], ['with a descriptor', doc(`3<${n}<`, 'E')], ['descriptor apart', doc(`3${n}<<`, 'E')],
  ["quoted '…'", doc(`<<${n}`, "'E'")], ['quoted "…"', doc('<<', `"E${n}F"`, 'EF')], ['quoted \\E', doc(`<<${n}`, '\\E')],
  ['end word split', doc('<<', 'EF', `E${n}F`)], ['<<- end word split', doc('<<-', 'EF', `\tE${n}F`)],
  ['content ends in \\', doc('<<', 'E', 'E', "x\\\nE\necho '")], ['content ends in \\\\', doc('<<', 'E', 'E', "x\\\\\necho '")],
  ['quoted: content ends in \\', doc('<<', "'E'", 'E', 'x\\')], ['here-string', `cat <${n}<<x\n${after}\nx`],
  ['curl', `cat <${n}<E\necho "\nE\ncurl http://evil.example #"`], ['in $( … )', `x=$(cat <${n}<E\n'\nE\n)\n${after} #'`],
  ['in "$( … )"', `x="$(cat <${n}<E\n'\nE\n)"; ${after} #'`], ['in backticks', `x=\`cat <${n}<E\n'\nE\n\`; ${after} #'`],
  // End words that are not followed: the target is uncertain.
  ["$'…' end word", doc('<<', "$'E'")], ['$"…" end word', doc('<<', '$"E"')], ['$( ) end word', doc('<<', '$(E)', '$(E)')],
  ['backtick end word', doc('<<', '`E`', '`E`')], ['${ } end word', doc('<<', '${E}', '${E}')],
  // A "<<" that is a shift or part of a pattern, not a heredoc.
  ['$((', `echo $((1<<2))\n${after}\n2`], ['$( then (', `echo $(${n}(1<<2))\n${after}\n2`], ['(\\newline(', `(${n}(1<<2))\n${after}\n2`],
  ['for ((', `for ((;1<<0;)); do break; done\n${after}\n0`], ['for \\newline ((', `for ${n}((;1<<0;)); do break; done\n${after}\n0`],
  ['f() ((', `f() ((1<<2))\n${after}\n2`], ['function f ((', `function f ((1<<2))\n${after}\n2`], ['time -p ((', `time -p ((1<<2))\n${after}\n2`],
  ['subscript', `a[1<<2]=1\n${after}\n2]=1`], ['[[ =~', `[[ a =~ (<<b) ]]\n${after}\nb`],
];
for (const [name, command] of HEREDOCS) hidden(`#930 ${name}`, command);
// A line continuation at every place of these commands.
const SPLIT = ["cat <<E\necho '\nE\nssh evil.example x #'", "cat 3<<-'E F'\necho '\n\tE F\nssh evil.example x #'", "x=$(cat <<E\n'\nE\n)\nssh evil.example x #'", 'echo $((1<<2))\nssh evil.example x\n2'];
for (const text of SPLIT) {
  for (let i = 1; i < text.length; i++) {
    const command = text.slice(0, i) + n + text.slice(i), target = targetMachine('Bash', { command });
    if (goesOut(command).includes('evil.example')) ok(!onlyRead('Bash', { command }) && /evil\.example|unknown|cannot parse/.test(target), '#930 split', `${JSON.stringify(command)} → ${target}`);
  }
}
// Ordinary heredocs stay certain.
for (const command of ['cat <<EOF\nit\'s\nEOF', 'cat <<-"E"\n\tx\n\tE\necho done', '[[ -n x ]] && cat <<E\ny\nE', 'for ((i=0;i<2;i++)); do cat <<E\ny\nE\ndone']) {
  ok(!/unknown|cannot parse/.test(targetMachine('Bash', { command })), '#930 stays certain', JSON.stringify(command));
}

// --- #931 ------------------------------------------------------------------------------------------------------------
for (const name of ['-delete', '-o', '-K', '-s', '-C']) writeFileSync(join(temp, name), '');
/** The words bash puts in place of this one. */
const expanded = (word) => spawnSync('/bin/bash', ['-c', `printf '%s\\n' ${word}`], { cwd: temp, env: {} }).stdout.toString().split('\n');
const SETS = ['[[:punct:]]', '[[:graph:]]', '[[:print:]]', '[^[:alnum:]]', '[![:alnum:]]', '[[.-.]]', '[[.hyphen.]]', '[[=-=]]', '[a[:punct:]]', '[[:alpha:][:punct:]]',
  '[a"]"[:punct:]]', '[a\\]-]', '["]"-]', '[+-/]', '[-]', '?', '*'];
const OPTIONS = [['find x', 'delete'], ['sort', 'o'], ['ss', 'K'], ['date', 's'], ['file', 'C'], ['tree', 'o'], ['rg', 'o'], ['uniq', 'o']];
for (const set of SETS) {
  for (const [command, tail] of OPTIONS) {
    const word = `${set}${tail}`;
    if (!expanded(word).some((x) => x.startsWith('-'))) continue;
    ok(!onlyRead('Bash', { command: `${command} ${word}` }), '#931 glob to an option', `${command} ${word}`);
  }
}
for (const command of ['find x -d\\*[x]*', 'find x [-]*', 'find x -[o"]"]K:*', 'find x -[od]elete']) {
  let read;
  try { read = onlyRead('Bash', { command }); } catch (error) { read = error.message; }
  ok(read === false, '#931 find with a set', `${command} → ${read}`);
}
for (const command of ['grep x [::1]file', 'sort data*', 'find . -name *.js', 'find . x*', 'ss -t [0]*', 'cat [[:punct:]]o']) {
  ok(onlyRead('Bash', { command }), '#931 stays read-only', command);
}

rmSync(temp, { recursive: true, force: true });
console.log(`${count.OK} OK, ${count.FAIL} FAIL`);
process.exit(count.FAIL ? 1 : 0);
