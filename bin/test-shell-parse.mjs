// Test for lib/target/shell.js and lib/target/shell-scan.js: parse() must give exactly the words bash gives a command,
// for every text it does not mark as different. Random texts are run by a real bash in an empty temp folder with an
// empty PATH; the only commands in them are functions that print their arguments, so nothing else can run.
// Usage: node bin/test-shell-parse.mjs [cases] [seed]
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: shell text, not a forgotten template
import './fixtures/env.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const { parse, splitHeredocs, substitutions } = await import('../lib/target/shell.js');
const { docCommands } = await import('../lib/target/shell-scan.js');

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const count = { OK: 0, FAIL: 0 };
function ok(passed, name, detail = '') {
  const verdict = passed ? 'OK' : 'FAIL';
  count[verdict]++;
  console.log([verdict.padEnd(4), name, detail && `— ${detail}`].filter(Boolean).join(' '));
}
const words = (cmd) => { const p = parse(cmd); return p.map((x) => [...x]); };
const flags = (cmd) => {
  const p = parse(cmd);
  return [p.open === 'unknown' ? p.open : p.open && 'open', p.odd && 'odd', p.comment && 'comment', ...p.map((w) => w.expands && `expands ${w.expands}`)].filter(Boolean).join(' ');
};

// [text, words per part, flags]
/** @type {[string, string[][], string][]} */
const TABLE = [
  ['a "b c" \'d e\' f\\ g', [['a', 'b c', 'd e', 'f g']], ''],
  ['a|b||c&&d;e&f\ng', [['a'], ['b'], ['c'], ['d'], ['e'], ['f'], ['g']], ''],
  ['a "\\-x" "\\"" "\\\\" "\\$x" "b\\|c"', [['a', '\\-x', '"', '\\', '$x', 'b\\|c']], ''],
  ['a "-b\\\nk" -d\\\ne', [['a', '-bk', '-de']], ''],
  ['a "x$" x$ "x$|y" \'$x\'', [['a', 'x$', 'x$', 'x$|y', '$x']], ''],
  ['a # b\nk #d', [['a'], ['k']], 'comment'],
  ['a b#c \\#d', [['a', 'b#c', '#d']], ''],
  ['a "b" ""', [['a', 'b', '']], ''],
  // Braces: a group only where a command can start, otherwise ordinary characters.
  ['{ a b; c; }', [['a', 'b'], ['c']], 'odd'],
  ['if a; then { b; }; fi', [['if', 'a'], ['then'], ['b'], ['fi']], 'odd'],
  ['f() { a; }', [['f'], ['a']], 'odd'],
  ['function f { a; }', [['function', 'f'], ['a']], 'odd'],
  ['a }# b', [['a', '}#', 'b']], 'odd'],
  ['a { b', [['a', '{', 'b']], 'odd'],
  ["a '{' b", [['a', '{', 'b']], ''],
  ['a x{} -I{}', [['a', 'x{}', '-I{}']], 'odd'],
  // Only blank and tab separate words.
  ['a\tb', [['a', 'b']], ''],
  ['a\r# b', [['a\r#', 'b']], 'odd'],
  ['a\u00a0# b', [['a\u00a0#', 'b']], 'odd'],
  ['a "\u00a0"', [['a', '\u00a0']], ''],
  // Expansions stay one piece and are marked.
  ['a $x b "$1"c "$@"; d $?', [['a', '$x', 'b', '$1c', '$@'], ['d', '$?']], 'expands 1,3,4 expands 1'],
  ['a $(b "c d" # )\n) e', [['a', '$(b "c d" # )\n)', 'e']], 'odd'],
  ['a "$(b ") # "; c)" d', [['a', '$(b ") # "; c)', 'd']], 'odd'],
  ['a ${x:-1 #} b', [['a', '${x:-1 #}', 'b']], 'odd'],
  ["a \"$(cat <<'E'\nit's ) \"\nE\n)\" b", [['a', "$(cat <<'E'\nit's ) \"\nE\n)", 'b']], 'odd'],
  ['a $(case x in x) b;; (y) c;; esac; d) e', [['a', '$(case x in x) b;; (y) c;; esac; d)', 'e']], 'odd'],
  ['a "${x:-\'}" b "${x#\'}\'}" c', [['a', "${x:-'}", 'b', "${x#'}'}", 'c']], 'odd'],
  ['a `b \\`c\\`` d',[['a', '`b \\`c\\``', 'd']], 'odd'],
  ["a $$'\\' b", [['a', '$$\\', 'b']], 'expands 1'],
  ["a \"$'\" b \"'\"", [['a', "$'", 'b', "'"]], ''],
  ["$'\\x61b\\143' $'a\\'b' $'x\\0y'z", [['abc', "a'b", 'xz']], 'odd'],
  ['$"a" b', [['a', 'b']], 'odd'],
  ['a "$\\\nx"', [['a', '$x']], 'odd expands 1'],
  // Redirections are words of their own.
  ['a<b c>d 2>&1 e2>f "2">g', [['a', '<b', 'c', '>d', '2>&1', 'e2', '>f', '2', '>g']], ''],
  ['a &>b c &>>d >|e >& f <&3 g', [['a', '&>b', 'c', '&>>d', '>|e', '>&', 'f', '<&3', 'g']], ''],
  ['a&&>b c', [['a'], ['>b', 'c']], ''],
  ["a '<b' \\>c", [['a', '<b', '>c']], ''],
  ['a <(b; c)#d e >(f)', [['a', '<(b; c)#d', 'e', '>(f)']], 'odd'],
  // Not closed, or a form that cannot be followed.
  ['a <(b', [['a', '<'], ['b']], 'open odd'],
  ['((a <<E) )', [['a', '<<E']], 'unknown odd'],
  ['a "b', [['a', 'b']], 'open'],
  ['a $(b', [['a', '$'], ['b']], 'open odd'],
  ['a ${ b; } c', [['a', '${', 'b'], ['c']], 'unknown odd'],
  ['a $(b <<$(x)) c', [['a', '$'], ['b', '<<$'], ['x'], ['c']], 'unknown odd'],
  // Arithmetic, or a group in a group: it depends on how the brackets close.
  ['((a # 1)) & b', [['(('], ['b']], 'odd'],
  ['((a); b) # c', [['a'], ['b']], 'odd comment'],
  ['for ((i=0;i<3;i++)); do a; done', [['for', '(('], ['do', 'a'], ['done']], 'odd'],
  ['a $((b # 1)) $((c); d # )\n) e', [['a', '$((b # 1))', '$((c); d # )\n)', 'e']], 'odd'],
  ['a b\\', [['a', 'b\\']], 'odd'],
];
for (const [text, parts, flag] of TABLE) {
  ok(eq(words(text), parts) && flags(text) === flag, JSON.stringify(text), eq(words(text), parts) ? flags(text) : JSON.stringify(words(text)));
}
ok(eq(substitutions('x$(a (b) c)y`d \\`e\\``${ f;}'), ['a (b) c', 'd `e`', ' f;}']), 'substitutions: every kind, nested backticks unescaped', JSON.stringify(substitutions('x$(a (b) c)y`d \\`e\\``${ f;}')));
const commands = (cmd) => parse(cmd).flatMap((w) => w.commands ?? []);
ok(eq(commands("a '$(#'\"$(b \"$(c)\")\" ${x:-$(d)} `e \\`f\\`` \"`g \\\"h\\\"`\" '$(i)'"), ['b "$(c)"', 'd', 'e `f`', 'g "h"']), 'commands: the outermost real ones, no quoted text', JSON.stringify(commands("a '$(#'\"$(b \"$(c)\")\" ${x:-$(d)} `e \\`f\\`` \"`g \\\"h\\\"`\" '$(i)'")));
ok(eq(docCommands("it's $(a 'b') \\$(#$(c\n) ${x:-`d`}"), ["a 'b'", 'c\n', 'd']), 'docCommands: quotes mean nothing in a heredoc, an escape does', JSON.stringify(docCommands("it's $(a 'b') \\$(#$(c\n) ${x:-`d`}")));
ok(eq(substitutions('$(a "b'), ['a "b']), 'substitutions: an unclosed one counts to the end');
ok(eq(splitHeredocs('cat <<E \\<<F\nx\nE\ny').docs.map((d) => d.content), ['x']) && splitHeredocs('cat \\<<E\nx\nE').docs.length === 0, 'splitHeredocs: an escaped << is no heredoc');
const two = splitHeredocs('cat <<A <<B\n1\nA\n2\nB\nend');
ok(/^cat <<%[\w-]{36}-\d+ {2}<<%[\w-]{36}-\d+ \nend$/.test(two.bare) && eq(two.docs.map((d) => d.content), ['1', '2']) && splitHeredocs('cat <<A\nx').bare === 'cat <<A\nx', 'splitHeredocs: two on one line, and none without an end word');

// The same words as a real bash.
const CASES = Number(process.argv[2]) || 1500;
const SEED = Number(process.argv[3]) || 188;
const PIECES = ['a', 'b', '-c', 'd', '1', '2', ' ', ' ', ' ', '\t', '\n', "'", "'", '"', '"', '\\', '\\', '\\\n', '#', '$', '{', '}', ';', '|', '&', '(', ')', '=', '!', '~x', '.', ',', ':', '%', '^', ']', '+', '/', '\r', '\u00a0', '<', '&>', '2>&1', '$\'', '$"', '\\x41'];
function random(seed) { let x = seed; return (n) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x >>> 8) % n; }; }
const pick = random(SEED);
const texts = [];
const SILENT = /^([.:!]$|%|\w+\+?=)|\//; // builtins, a job, an assignment and a path show no words
let marked = 0;
while (texts.length < CASES) {
  const text = `p ${Array.from({ length: 2 + pick(9) }, () => PIECES[pick(PIECES.length)]).join('')}`;
  const p = parse(text);
  if (p.open || p.odd || p.some((w) => w.expands)) marked++;
  else if (!/[<>]/.test(text) && !p.some((w) => SILENT.test(w[0]))) texts.push(text); // a redirection would need files
}
// Commands other than p print through command_not_found_handle; each command writes its number of words and the words.
const dir = mkdtempSync(join(tmpdir(), 'steward-shell-parse-'));
try {
  const show = 'show() { printf "%s\\0" "$#" "$@" >> "$OUT"; }; p() { show p "$@"; }; command_not_found_handle() { show "$@"; }';
  const run = `${show}\nn=0\nwhile IFS= read -r -d "" text; do n=$((n+1)); OUT=${dir}/$n; : > "$OUT"; ( cd ${dir}/empty; PATH=/nonexistent; eval "$text" ) >/dev/null 2>${dir}/$n.err </dev/null; wait; done < ${dir}/texts\n`;
  const { mkdirSync, readFileSync } = await import('node:fs');
  mkdirSync(join(dir, 'empty'));
  writeFileSync(join(dir, 'texts'), texts.map((x) => `${x}\0`).join(''));
  // timeout(1) kills the whole process group (a timeout on spawnSync leaves subshells behind); FUNCNEST stops a self-calling function.
  const r = spawnSync('/usr/bin/timeout', ['--signal=KILL', '100', '/bin/bash', '--norc', '--noprofile', '-c', run], { env: { PATH: '/nonexistent', LC_ALL: 'C.UTF-8', HOME: '/nonexistent', FUNCNEST: '5' }, encoding: 'utf8' });
  ok(r.status === 0, 'bash ran all texts', String(r.error ?? r.stderr).slice(0, 200));
  let compared = 0, refused = 0;
  const differ = [];
  texts.forEach((text, k) => {
    const err = readFileSync(join(dir, `${k + 1}.err`), 'utf8');
    if (/syntax error|unexpected|numeric argument|event not found/.test(err)) { refused++; return; } // bash runs nothing or only a part
    const list = readFileSync(join(dir, String(k + 1)), 'utf8').split('\0').slice(0, -1);
    const real = [];
    for (let i = 0; i < list.length; i += Number(list[i]) + 1) real.push(list.slice(i + 1, i + 1 + Number(list[i])));
    // && and || skip commands, and background jobs and pipes finish in any order: each one that ran must be one of ours.
    const mine = words(text).map((w) => JSON.stringify(w));
    compared++;
    if (!real.every((w) => mine.includes(JSON.stringify(w))) || (!/[|&]/.test(text) && real.length !== mine.length)) differ.push({ text, real, mine });
  });
  ok(differ.length === 0, `${compared} random texts: the same words as bash (${marked} marked as different,${refused} refused by bash)`, differ.slice(0, 5).map((x) => JSON.stringify(x)).join('\n'));
  ok(compared > CASES / 3, 'enough texts were compared', String(compared));
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`\n${count.OK} OK, ${count.FAIL} FAIL`);
process.exit(count.FAIL ? 1 : 0);
