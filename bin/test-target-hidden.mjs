// Test for lib/target/analysis.js: the analysis must see every command that bash runs, however it is wrapped. Texts built
// from a grammar (quotes, $( ), ${ }, groups, comments, redirections, heredocs) hold the command "$M" exactly once. A
// real bash runs them in an empty temp folder with an empty PATH, where M names a function that notes that it ran; the
// analysis must then call the target uncertain ("command from $M") and never call the text a read.
// Usage: node bin/test-target-hidden.mjs [cases] [seed]
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: shell text, not a forgotten template
import './fixtures/env.mjs';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const t = await import('../lib/target.js');
const results = [];
function ok(passed, name, detail) {
  results.push(passed);
  console.log(`${passed ? 'OK  ' : 'FAIL'} ${name} — ${detail}`);
}

const CASES = Number(process.argv[2]) || 2000;
let state = (Number(process.argv[3]) || 188) * 104729;
const pick = (n) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; };
const one = (list) => list[pick(list.length)];
const many = (n, f) => Array.from({ length: pick(n + 1) }, f).join('');

const PLAIN = ['a', '1', '#', ' #', "\\'", '\\"', '\\\\', '\\\n', '{', '}', '}#', '{#', '\r#', '\u00a0#', '$$', '$', ']', '[', '=', '\\`', '\\$', '!', 'x ', ':', '^', '%'];
const IN_DOUBLE = ['a ', '#', ' # ', "'", "$'", ')', '(', '}', '{', '\\`', '\\"', '\\\\', ';', '\n', '<<E', '|', '$', '\\\n'];
const IN_SINGLE = ['a ', '#', ' # ', '"', '$(', '$(#', '${x:-',')', '}', '`', '\\', ';', '\n', '<<E'];
const IN_ANSI = ["\\'", 'a', '#', '"', '\\\\', '$('];
const REDIRECTION = ['<f', '2>&1', '>&2', '&>g', '>|g', '< f', '2>g '];
const doubleQuoted = (d) => `"${many(3, () => (d > 0 && pick(3) ? expansion(d - 1, true) : one(IN_DOUBLE)))}"`;
const expansion = (d, quoted) => one([
  () => `$(${list(d)})`, () => `$(${list(d)}\n)`, () => `\`${simple(0).replace(/[`\\]/g, '')}\``, () => '$((1+2))', () => '$((1<<2))', () => `$((${one(['1 #', '(1)+', '1+'])}$(${list(d)})))`, () => `$((${list(d)}) )`, () => `$((${list(d)}); ${list(d)})`, () => '${#x}',
  () => `\${x:-${quoted ? many(3, () => one(['a', '\\}', '\\"', ' #', "'", '"b c"', `$(${list(0)})`])) : word(d)}}`, () => "${x#'}'}", () => '${x%%[a-z]}',
  () => `$(case a in ${one(['a)', '(a)', 'b|a)'])} ${list(d)};; *) echo;; esac)`, () => `$(case a in a) echo;; esac; ${list(d)})`,
])();
const word = (d) => one([
  () => one(PLAIN), () => one(PLAIN), () => one(REDIRECTION), () => `'${many(3, () => one(IN_SINGLE))}'`, () => `$'${many(3, () => one(IN_ANSI))}'`,
  () => doubleQuoted(d), () => (d > 0 ? expansion(d - 1, false) : 'b'),
])();
const simple = (d) => `${one(['echo', 'printf'])} ${Array.from({ length: 1 + pick(3) }, () => word(d) + one([' ', ''])).join('')}`;
const heredoc = () => `cat ${one(['<<E', "<<'E'", '<<"E"', '<<-E', '<< E'])} ${one(['', '# x', '; $M z', '"\n"', '"\n"; $M z', '| cat # x'])}\n${many(2, () => one(['a\n', "it's\n", '"\n', '$M z\n', ')\n', '# x\n']))}E\necho`;
// The command as text that only becomes one later: for a shell, eval, a trap, or behind forms that hold brackets of their own.
const later = () => one([
  () => "/bin/bash -c '$M z'", () => "/bin/bash -ec 'echo a; $M z' x", () => "/bin/bash <<< '$M z'", () => "/bin/bash -s <<'E'\n$M z\nE\necho", () => "echo '$M z' | /bin/bash", () => "printf '$M z\\n' | cat | /bin/bash", () => "cat <<'E' | /bin/bash\n$M z\nE\necho",
  () => "eval '$M z'", () => 'eval "\\$M z"', () => "x='$M z'; eval \"$x\"", () => "trap '$M z' EXIT", () => ". /dev/stdin <<< '$M z'", () => "(cat; /bin/bash) <<< '$M z'", () => "{ /bin/bash; } <<'E'\n$M z\nE\necho",
  () => '[[ a =~ (a|b) && b < c ]] && $M z', () => '[[ a == b || a ]]; $M z', () => 'a=(b c); $M z', () => 'a=([0]=b [1]="(c"); $M z', () => 'case a in (a) $M z;; esac', () => 'case a in b|a) $M z;; esac', () => '(case a in a) echo;; esac; $M z)',
  () => 'for i in 1 2; do $M z; done', () => 'while $M z; do break; done', () => 'until ! $M z; do break; done', () => 'if echo; then echo; else echo; fi; $M z', () => 'echo a |& cat; $M z', () => 'x=${x}y; $M z', () => 'time -p $M z', () => 'exec 3>&1; $M z',
  () => "cat <<'E'F\nE\nEF\n$M z", () => 'cat <<E\\F\nE\nEF\n$M z', () => 'cat <<E\nE \ncat <<X\nE\n$M z\nX', () => 'cat <<-E\n\tE\n$M z', () => 'cat <<E\n\tE\n$M\nE\necho; echo', () => 'cat <<"E E"\nE\nE E\n$M z', () => 'cat <<E; $M z\nE\necho', () => 'cat <<$x\n$x\n$M z',
])();
const command = (d) => one([
  later, later, () => '$M z', () => 'x=1 $M z', () => '&>g $M z', () => '2>&1 $M z', () => simple(d), () => simple(d), () => simple(d), heredoc,
  () => `echo # ${many(3, () => one(IN_SINGLE)).replace(/\n/g, '')}\necho`, () => `echo${one(['<f', '>g', '&>g'])} a`,
  ...(d > 0 ? [() => `{ ${list(d - 1)}; }`, () => `(${list(d - 1)})${one(['', '# x\necho', ' >g'])}`, () => `cat ${one(['<(', '>('])}${list(d - 1)})${one(['', '#', ' #\n'])}`, () => `((${list(d - 1)}) )`, () => `((1 # \${#x}))`, () => `(($(${list(d - 1)})))`,() => `if echo; then ${list(d - 1)}; fi`] : []),
])();
const list = (d) => Array.from({ length: 1 + pick(3) }, () => command(d)).join(one(['; ', '\n', ' && ', ' | ', ' & ', ';']));

const texts = [];
while (texts.length < CASES) { const text = list(2 + pick(2)); if (text.split('$M').length === 2) texts.push(text); } // exactly once
const dir = mkdtempSync(join(tmpdir(), 'steward-target-hidden-'));
try {
  mkdirSync(join(dir, 'work'));
  writeFileSync(join(dir, 'work', 'f'), '');
  writeFileSync(join(dir, 'texts'), texts.map((x) => `${x}\0`).join(''));
  const run = `mark() { : > "$RAN"; }; cat() { while IFS= read -r l || [ -n "$l" ]; do echo "$l"; done; }; command_not_found_handle() { :; }; M=mark; export M; export -f mark; n=0
while IFS= read -r -d "" text; do n=$((n+1)); export RAN=${dir}/$n; ( cd ${dir}/work; PATH=/nonexistent; eval "$text" ) >/dev/null 2>&1 </dev/null; wait; done < ${dir}/texts`;
  // timeout(1) kills the whole process group (a timeout on spawnSync leaves subshells behind); FUNCNEST stops a self-calling function.
  const r = spawnSync('/usr/bin/timeout', ['--signal=KILL', '100', '/bin/bash', '--norc', '--noprofile', '-c', run], { env: { PATH: '/nonexistent', LC_ALL: 'C.UTF-8', FUNCNEST: '5' } });
  ok(r.status === 0, 'bash ran all texts', String(r.error ?? r.stderr).slice(0, 200));
  const ran = texts.filter((_, k) => existsSync(join(dir, String(k + 1))));
  ok(ran.length > CASES / 2, 'the command ran in most of the texts', `${ran.length} of ${CASES}`);
  const show = (list0) => `${list0.length} missed ${list0.sort((a, b) => a.length - b.length).slice(0, 5).map((x) => JSON.stringify(x)).join('  ')}`;
  const certain = ran.filter((command0) => !t.isUncertain(t.targetMachine('Bash', { command: command0 })));
  ok(certain.length === 0, 'the target analysis saw the command in each of them', show(certain));
  const reads = ran.filter((command0) => t.onlyReadOnMachine('Bash', { command: command0 }));
  ok(reads.length === 0, 'none of them counts as reading', show(reads));
} finally { rmSync(dir, { recursive: true, force: true }); }
const failed = results.filter((passed) => !passed).length;
console.log(`\n${results.length - failed} OK, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
