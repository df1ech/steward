// Test for lib/target/variables.js: a variable only has a value when bash certainly has that value too. Texts built from
// assignments, && and ||, groups, loops, functions, pipes and cd hold the command `probe <words>`. A real bash runs them in
// a temp folder and prints the words probe gets; wherever shellStates() is certain, those must be exactly the words.
// Usage: node bin/test-target-variables.mjs [cases] [seed]
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: shell text, not a forgotten template
import './fixtures/env.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { counter } from './fixtures/harness.mjs';

const { parse } = await import('../lib/target/shell.js');
const { expandWords, fillVars, firstVariable, loopVariable, resolvePath, shellStates, withValue } = await import('../lib/target/variables.js');
const { ok, done } = counter();

// The words of `probe` as the analysis sees them: a list per value of a loop variable; null where a variable stays.
function probes(text, cwd) {
  const parts = parse(text), stateAt = shellStates(parts, text, { isLocal: true, outer: /** @type {any} */ ({ value: () => undefined, cwd }) }), found = [];
  parts.forEach((w, k) => {
    const state = stateAt(k), at = w.indexOf('probe');
    if (at < 0) return;
    const loop = loopVariable(w, state);
    const ways = (loop ? loop[1].map((v) => withValue(state, loop[0], v)) : [state]).map((s) => expandWords(w, s).slice(at + 1));
    found.push({ ways: ways.some((words) => words.some((x) => x.includes('$'))) ? null : ways.map((x) => x.join('|')), cwd: state.cwd });
  });
  return found;
}

// ---- fixed cases ----
const certain = (text) => probes(text, '/')[0]?.ways?.join(' / ') ?? 'unknown';
const CASES = {
  'H=pve; probe $H': 'pve', 'H=pve\nprobe root@$H x': 'root@pve|x', 'export H=pve; probe $H': 'pve', 'declare -x H=pve; probe $H': 'pve', 'H=pve; probe ${H}.lan': 'pve.lan', 'A=1 B=2; probe $A$B': '12',
  'H=pve; X=root@$H; probe $X': 'root@pve', 'O="-p 22"; probe $O pve': '-p|22|pve', 'O="-p 22"; probe "$O" pve': '-p 22|pve', 'O=; probe $O pve': 'pve', 'O=; probe "$O" pve': '|pve', 'cd / && H=pve && probe $H': 'pve', 'cd / && H=pve; probe $H': 'pve',
  'for h in a b; do probe $h; done': 'a / b', 'for h in a b; do :; done; for h in c; do probe $h; done': 'c', 'if x; then H=pve; probe $H; fi': 'pve', '(H=pve; probe $H)': 'pve', 'x || true; H=pve; probe $H': 'pve', '{ H=pve; probe $H; }': 'pve',
  // Another value, or none, is possible.
  'H=pfsense; probe $H; H=pve': 'unknown', 'H=pve; H+=.evil.example; probe $H': 'unknown', 'H=pve; declare H=evil; probe $H': 'unknown', 'false && H=pve; probe $H': 'unknown', 'true || H=pve; probe $H': 'unknown', 'probe $H x; H=pve': 'unknown', '(H=pve); probe $H': 'unknown',
  'H=pve | cat; probe $H': 'unknown', 'H=pve & probe $H': 'unknown', 'f() { H=pve; }; probe $H': 'unknown', 'if x; then H=pve; fi; probe $H': 'unknown', 'H=pve; read H; probe $H': 'unknown', 'H=pve; unset H; probe $H': 'unknown', 'H=pve; for H in evil; do :; done; probe $H': 'unknown',
  'H=pve; printf -v H evil; probe $H': 'unknown', 'H=pve; : ${H:=x}; probe $H': 'unknown', 'H=pve; ((H = 5)); probe $H': 'unknown', 'H=pve; let H++; probe $H': 'unknown', 'H=pve; . ./other.sh; probe $H': 'unknown', 'H=pve; eval "$x"; probe $H': 'unknown', 'H=pve x; probe $H': 'unknown',
  'H=(evil pve); probe $H': 'unknown', 'case x in a) H=pve;; b) probe $H;; esac': 'unknown', 'while x; do probe $H; H=pve; done': 'unknown', "H=pve; probe '$H'": 'unknown', "H='$X'; X=pve; probe $H": 'unknown', 'IFS=.; H=a.b; probe $H': 'unknown', 'H=evil; H2=pve; probe ${H}2': 'evil2',
  'for h in $(x); do probe $h; done': 'unknown', 'for h in a b; do h=c; probe $h; done': 'unknown', 'for h in a; do :; done; probe $h': 'unknown', 'x && H=pve || probe $H': 'unknown', 'cd /none-such && H=pve; probe $H': 'unknown', 'cd / && H=pve & probe $H': 'unknown', 'cd / && H=pve && probe $H &': 'pve', 'x || H=pve && probe $H': 'unknown',
};
for (const [text, want] of Object.entries(CASES)) ok(certain(text) === want, `${text.replace(/\n/g, ' ⏎ ')} → ${want}`, certain(text));

const folder = (text) => { const cwd = probes(text, undefined)[0]?.cwd; return cwd === undefined ? 'none' : cwd === null ? 'unknown' : cwd; };
const FOLDERS = { 'probe': 'none', 'cd /; probe': '/', 'cd /usr; cd bin; probe': '/usr/bin', 'cd /usr && probe': '/usr', '(cd /usr; probe)': '/usr', '(cd /usr); probe': 'none', 'cd /; (cd /usr); probe': '/', 'cd $X; probe': 'unknown', 'cd -; probe': 'unknown', 'D=/usr; cd "$D"/bin; probe': '/usr/bin',
  'false && cd /usr; probe': 'unknown', 'if x; then cd /usr; fi; probe': 'unknown', 'cd /usr | x; probe': 'none', 'cd /usr && x & probe': 'unknown', 'cd /usr || probe': 'unknown', 'for d in a b; do cd ..; probe; done': 'unknown', 'for d in a b; do cd /usr; probe; done': '/usr', 'cd / && for d in a; do x; done & probe': 'unknown', 'cd / && (x & y); probe': '/', 'cd / & (probe)': 'unknown', 'cd /usr || (probe)': 'unknown', 'for i in a b; do x\ny & cd usr\nz; done; case b in b) probe;; esac': 'unknown', 'cd / | { probe; }': 'none', 'x | { cd /; probe; }': '/', 'x | while cd /; do probe; done': 'unknown', 'cd / && (x) & (probe)': 'unknown', 'cd / || cd /usr && probe': 'unknown', 'while x; do probe; cd ..; done': 'unknown', 'f() { probe; }; cd /usr; f': 'unknown', 'cd /usr; f() { probe; }; f': '/usr', 'pushd /usr; probe': '/usr', 'pushd /usr; popd; probe': 'unknown', 'cd /usr/../etc; probe': '/etc' };
for (const [text, want] of Object.entries(FOLDERS)) ok(folder(text) === want, `folder: ${text} → ${want}`, folder(text));
ok(fillVars('$a ${b} $c', /** @type {any} */ ({ value: (n) => ({ a: '1', b: '2' })[n] })) === '1 2 $c' && firstVariable('x${H}') === '$H' && firstVariable('x') === null, 'fillVars and firstVariable');
ok(resolvePath('x/../y', '/a') === '/a/y' && resolvePath('/x', null) === '/x' && resolvePath('x', null) === null, 'resolvePath');

// ---- random texts against bash ----
const COUNT = Number(process.argv[2]) || 3000;
let seed = (Number(process.argv[3]) || 189) * 7919;
const pick = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const one = (list) => list[pick(list.length)];
const name = () => one(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']);
const value = () => one(['v1', 'v2', '', '"v3 v4"', '"v5  v6"', `$${name()}`, `"$${name()}"`, `"x$${name()}"`, `\${${name()}}y`, `'$${name()}'`, `\\$${name()}`, 'v7']);
const probe = () => `probe ${Array.from({ length: 1 + pick(3) }, () => one([() => `$${name()}`, () => `"$${name()}"`, () => `\${${name()}}z`, () => 'k', () => `-$${name()}`, () => `"$${name()}"$${name()}`])()).join(' ')}`;
const set = () => `${name()}=${value()}`;
const simple = () => one([set, set, set, set, probe, probe, probe, () => 'true', () => 'false', () => `cd ${one(['d1', '..', '"$PWD"', 'd1/d2', '/'])}`, () => `${name()}+=${value()}`, () => `unset ${name()}`, () => `export ${set()}`, () => `${set()} true`, () => `${set()} ${probe()}`, () => `read ${name()} <<< r`, () => `local ${name()}`, () => `: "\${${name()}:=q}"`, () => `declare ${set()}`, () => `eval ${one(["'A=e'", '"$B"', 'true'])}`, () => `${name()}=(w1 w2)`, () => `printf -v ${name()} p`, () => `probe {$A,k}"$B" {a,b}$C`, () => `probe {a,$B}x {k}$A`, () => (pick(6) ? 'true' : one([`n=${name()}; printf -v "$n" q`, `declare -n ref=${name()}; ref=z`, `n=${name()}; read "$n" <<< q`])), () => `((${name()}=7))`])();
const command = (d) => (d > 0 && pick(4) === 0 ? one([() => `(${list(d - 1)})`, () => `{ ${list(d - 1)}; }`, () => `if ${one(['true', 'false'])}; then ${list(d - 1)}; else ${list(d - 1)}; fi`, () => `for ${name()} in ${one(['l1 l2', `$${name()} l3`, '', '"l4 l5" l6'])}; do ${list(d - 1)}; done`,
  () => `for I in x y; do for I in ${name() === 'A' ? 'v1' : 'v2 v3'}; do ${list(d - 1)}; done; probe $I; done`, () => `if ${one(['true', 'false'])}; then 'fi'; ${list(d - 1)}; fi`, () => `(case b in a) 'esac';; b) ${list(d - 1)};; esac)`,
  () => `f() { ${list(d - 1).replace(/(^|[\s;&|({])f(?![\w=(])/g, '$1true')}; }`, () => 'f', () => `case ${one(['a', 'b'])} in a) ${list(d - 1)};; b) ${list(d - 1)};; esac`, () => `x=$(${list(d - 1)})`])() : simple());
const list = (d) => { let text = command(d); for (let n = pick(5); n > 0; n--) text += one(['; ', '; ', '\n', ' && ', ' || ', ' | ', ' & ']) + command(d); return text; };
const texts = [];
while (texts.length < COUNT) { const text = list(2); if (text.includes('probe') && !/x=\$\([\s\S]*probe/.test(text)) texts.push(text); }
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'steward-target-variables-')));
try {
  mkdirSync(join(dir, 'work', 'd1', 'd2'), { recursive: true });
  writeFileSync(join(dir, 'texts'), texts.map((x) => `${x}\0`).join(''));
  // probe writes its words, joined with |, and the folder; a text that bash refuses prints nothing.
  const run = `f() { :; }; unset A B C D E F G H I; n=0
while IFS= read -r -d "" text; do n=$((n+1)); ( cd ${dir}/work; probe() { local IFS='|'; builtin printf '%s\\t%s\\t%s\\n' "$n" "$*" "$PWD" >&9; }; eval "$text" ) 9>&3 >/dev/null 2>&1 </dev/null; wait; done < ${dir}/texts 3> ${dir}/out`;
  // timeout(1) kills the whole process group (a timeout on spawnSync leaves subshells behind); FUNCNEST stops a self-calling random function.
  const r = spawnSync('/usr/bin/timeout', ['--signal=KILL', '40', '/bin/bash', '--norc', '--noprofile', '-c', run], { env: { PATH: '/nonexistent', LC_ALL: 'C.UTF-8', HOME: '/', FUNCNEST: '5' } });
  ok(r.status === 0, 'bash ran all texts', String(r.error ?? r.stderr).slice(0, 200));
  const ran = new Map();
  for (const line of readFileSync(join(dir, 'out'), 'utf8').split('\n').filter(Boolean)) { const [n, words, cwd] = line.split('\t'); ran.set(Number(n), [...(ran.get(Number(n)) ?? []), { words, cwd }]); }
  const wrong = [], wrongFolder = [];
  let sure = 0, all = 0, sureFolder = 0;
  texts.forEach((text, i) => {
    const seen = probes(text, join(dir, 'work')), actual = ran.get(i + 1) ?? [];
    all += seen.length;
    sure += seen.filter((p) => p.ways).length;
    sureFolder += seen.filter((p) => p.cwd).length;
    // Which probe printed which line is not known, so only texts where every probe is certain are compared.
    if (seen.every((p) => p.ways)) { const possible = new Set(seen.flatMap((p) => p.ways)); const odd = actual.find((a) => !possible.has(a.words)); if (odd) wrong.push(`${JSON.stringify(text)} bash: ${odd.words} here: ${[...possible]}`); }
    if (seen.every((p) => p.cwd && existsSync(p.cwd))) { const possible = new Set(seen.map((p) => p.cwd)); const odd = actual.find((a) => !possible.has(a.cwd)); if (odd) wrongFolder.push(`${JSON.stringify(text)} bash: ${odd.cwd} here: ${[...possible]}`); }
  });
  const shortest = (l) => l.sort((a, b) => a.length - b.length).slice(0, 4).join('\n     ');
  ok(ran.size > COUNT / 3, 'enough texts reached a probe', `${ran.size} of ${COUNT}`);
  ok(COUNT < 1000 || sure > COUNT / 20, 'enough values are certain', `${sure} of ${all}, folder ${sureFolder}`);
  ok(wrong.length === 0, 'wherever a value is certain, bash has the same', `${wrong.length} wrong\n     ${shortest(wrong)}`);
  ok(wrongFolder.length === 0, 'wherever the folder is certain, bash is there', `${wrongFolder.length} wrong\n     ${shortest(wrongFolder)}`);
} finally { rmSync(dir, { recursive: true, force: true }); }
done();
