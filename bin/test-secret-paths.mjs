// The credentials the service manager hands to the server are never "only reading", however the path is written, and the
// ordinary read commands around them stay free (lib/target/secret-paths.js, #302, #747). A table over the forms: links, wildcards,
// the view of another process, a cd before it, redirections, options with a file, folders above it.
// Usage: node bin/test-secret-paths.mjs   (temporary folders; nothing is executed but bash to compare the wildcards)
import './fixtures/env.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = fs.realpathSync(tempData('secret-paths'));
const RUN = path.join(tmp, 'run'), DIR = path.join(RUN, 'credentials', 'x.service'), HOME = path.join(tmp, 'home');
Object.assign(process.env, { CREDENTIALS_DIRECTORY: DIR, STEWARD_HOME: HOME, STEWARD_WORKDIR: HOME, STEWARD_RDNS: 'false' });
for (const d of [DIR, path.join(RUN, 'other'), path.join(HOME, 'lib')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(DIR, 'ha-token'), 'x');
fs.writeFileSync(path.join(RUN, 'other', 'note'), 'x');
fs.symlinkSync(RUN, path.join(tmp, 'var'));

const { ok, done } = counter();
const t = await import('../lib/target.js');
const { matches } = await import('../lib/target/disk-paths.js');
const { SECRETS, readsSecrets } = await import('../lib/target/secret-paths.js');
const { config } = await import('../lib/config.js');
const SELF = config.self.name, FILE = `${DIR}/ha-token`, UP = '../'.repeat(20).slice(0, -1);
const short = (s) => JSON.stringify(s).replaceAll(tmp, '<tmp>').slice(1, 120);

/** @type {Record<string, string[]>} */
const SECRET = {
  'as it is': [`cat ${FILE}`, `cat "${FILE}"`, `head -c 20 ${FILE}`, `ls ${DIR}`, `ls -la ${DIR}/`, `test -f ${FILE}`, `stat ${FILE}`, `jq . ${FILE}`, `diff ${FILE} /dev/null`, `cat /etc/hosts ${FILE}`, `ls | cat - ${FILE}`,
    'cat /run/credentials/steward.service/ha-token', 'ls /run/credentials/steward.service'],
  'dots and slashes': [`cat ${RUN}/./credentials//x.service/ha-token`, `cat ${RUN}/other/../credentials/x.service/ha-token`, `cat ${UP}${FILE}`, `cat ~/${UP}${FILE}`, `cat ~+/${UP}${FILE}`],
  'a link on the way': [`cat ${tmp}/var/credentials/x.service/ha-token`, `ls ${tmp}/var/credentials/x.service`, `cat ${tmp}/v?r/credentials/x.service/ha-token`],
  'a wildcard': [`cat ${RUN}/cred*/x.service/ha-token`, `cat ${RUN}/*/*/*`, `cat ${tmp}/*/*/*/*`, `cat ${RUN}/[c]redentials/x.service/ha-token`, `cat ${RUN}/[!o]*/*/*`, `cat ${RUN}/[[:alpha:]]*/x.service/h*`, `cat ${DIR}/*`, `cat ${DIR}/ha-toke?`, `echo ${DIR}/*`],
  'the view of a process': [`cat /proc/self/root${FILE}`, `cat /proc/1/root${FILE}`, `cat /proc/self/cwd/${UP}${FILE}`, `cat /proc/self/r??t${FILE}`, `cat /proc/*/root${FILE}`, `cat /proc/thread-self/root${FILE}`, `cat /dev/fd/../root${FILE}`, 'grep -r x /proc/self/'],
  'a folder it went to': [`cd ${RUN} && cat credentials/x.service/ha-token`, `cd ${DIR}; cat ha-token`, `cd ${DIR}; cat *`, `cd ${RUN}; (cd /tmp; ls); cat credentials/x.service/ha-token`, `cd ${RUN}; cat $PWD/credentials/x.service/ha-token`, `cd ${RUN}; cd /tmp; cat ~-/credentials/x.service/ha-token`],
  'a redirection': [`cat < ${FILE}`, `cat <${FILE}`, `cat 0<${FILE}`, `cat < ${RUN}/cred*/x.service/ha-token`, `echo x < ${FILE}`],
  'a file for an option': [`date -f${FILE}`, `date -f ${FILE}`, `date --file=${FILE}`, `grep -f ${FILE} /etc/hosts`, `grep -of${FILE} /etc/hosts`, `grep --file=${FILE} x`, `wc --files0-from=${FILE}`, `file -f ${FILE}`],
  'a variable': [`cat ${RUN}/$nope/credentials/x.service/ha-token`, `cat ${RUN}/cred$nope*/x.service/ha-token`, `cat ${RUN}/cred\${nope}entials/x.service/ha-token`, `cat $HOME/${UP}${FILE}`, `echo ${RUN}; cat $_/credentials/x.service/ha-token`, `ls ${RUN}; cat "\${_}/credentials"`],
  'every file below a folder': [`grep -r . ${RUN}`, `grep -rn foo ${tmp}`, `grep -R . ${RUN}`, `grep --recursive . ${RUN}`, `grep --directories=recurse . ${RUN}`, `egrep -r . ${RUN}`, `rg . ${RUN}`, `diff -r ${RUN} /x`, `cd ${RUN} && grep -r .`, `cd ${RUN} && rg x`, `cd ${RUN} && grep -rn x .`],
  'more names than are looked at': [`cat /${'*/*/'.repeat(3)}*`],
};
for (const [why, commands] of Object.entries(SECRET)) for (const command of commands) {
  ok(!t.onlyRead('Bash', { command }) && !t.onlyReadOnMachine('Bash', { command }) && !t.onlyRead('Monitor', { command }), `not reading, ${why}: ${short(command)}`);
}
// A path that is wide enough to skip looking at every name still finds them, and does not take long.
for (const command of ['cat /*/*/*/*', `cat ${tmp}/*/*/*/*/../ha-token`, 'cat /*/*/*/*/r??t/x/y', 'cat /*/*/*/../../run/credentials/x']) {
  const start = performance.now(), read = t.onlyRead('Bash', { command });
  ok(!read && performance.now() - start < 3000, `a wide pattern: ${short(command)}`, `${(performance.now() - start).toFixed(0)} ms`);
}
// Long words and many words stay quick, and a file behind a long row of option letters is still found.
ok(!t.onlyRead('Bash', { command: `grep -${'h'.repeat(300)}f${FILE} x` }), 'a file behind 300 option letters');
for (const [what, command] of [['one long option', `cat -${'a'.repeat(100_000)}`], ['one long word', `cat ${'a/'.repeat(50_000)}`], ['a long pattern', `cat ${'*a'.repeat(50_000)}`], ['many words', `cat ${Array.from({ length: 10_000 }, (_, i) => `f${i}`).join(' ')}`], ['many options', `cat ${Array.from({ length: 5_000 }, (_, i) => `-x${i}`).join(' ')}`]]) {
  const start = performance.now();
  t.onlyRead('Bash', { command });
  ok(performance.now() - start < 1500, `${what} takes no time`, `${(performance.now() - start).toFixed(0)} ms`);
}
// The label knows where a cd ends; the strict read check above asks for every folder it went to.
const ELSEWHERE = [`cd ${RUN}; cd /tmp; cat ~-/credentials/x.service/ha-token`];
for (const command of Object.values(SECRET).flat().filter((c) => !ELSEWHERE.includes(c))) {
  ok(t.targetMachine('Bash', { command }).split(' + ').includes(t.OWN_STATE), `no rule fits: ${short(command)}`, t.targetMachine('Bash', { command }));
}
for (const command of [`perl -pe 's/(x)/ $_ $1/' f`, `git commit -m "about \`$_\` and /run/credentials"`.replaceAll('`', ''), `cd ${HOME}/lib && grep -rn x ..`]) {
  ok(!t.targetMachine('Bash', { command }).includes(t.OWN_STATE), `a text with $_ in it, or .. from another folder: ${short(command)}`, t.targetMachine('Bash', { command }));
}
for (const command of [`cp ${FILE} /tmp/x`, `python3 -c "print(open('${FILE}').read())"`, `base64 ${RUN}/cred*/x.service/ha-token`, `awk 1 < ${FILE}`, `tar cf /tmp/x ${DIR}`, `constructor ${FILE}`, `toString ${DIR}`, `bash -c "cat ${FILE}"`]) {
  ok(t.targetMachine('Bash', { command }).split(' + ').includes(t.OWN_STATE), `no rule fits another program: ${short(command)}`, t.targetMachine('Bash', { command }));
}

// What must stay free: the folders around it, names only, texts that mention it, and everyday reading.
const FREE = [`ls ${RUN}`, `ls -la ${tmp}`, `ls -R ${RUN}/other`, 'ls /', 'ls /run', 'ls -la /run/systemd', `find ${tmp} -name x`, 'find / -name x', `du -sh ${RUN}`, `tree ${RUN}`, `stat ${RUN}`, `cat ${RUN}/other/note`, `cat ${tmp}/*/other/note`, `grep -r x ${RUN}/other`,
  `grep -rn "${DIR}" lib`, `grep -n '${FILE}' lib/a.js`, `grep -rn --include=*.js -A3 "/run/credentials" lib`, `rg -n /run/credentials lib`, `echo "see ${FILE}"`, `printf '%s\\n' ${FILE}`, `basename ${FILE}`,
  'cat /etc/hosts', 'cat /proc/cpuinfo', 'cat /proc/self/status', 'cat /proc/meminfo /proc/loadavg', 'ls -l /proc/self/cwd', 'readlink /proc/1/root', 'cat /proc/*/cmdline', 'grep -c x /proc/net/tcp',
  'grep -rn foo lib', 'grep -rn "foo" /etc /opt', 'grep -rn foo', 'rg foo lib', 'rg foo', 'cd /tmp && ls', 'cd /opt/x && grep -rn foo .', 'diff -r lib /opt/x/lib', 'cat "$HOME/x"', 'cat ~/x', 'cat ~nobody/x', 'cat /dev/stdin', 'cat < /dev/null', 'cat a[1].txt "a*b"',
  'ls /usr/bin/*', 'cat lib/*.js', 'grep -v "a $_ b" f', `cd ${HOME}/lib && grep -rn x ../lib`, 'cat */*.md', `cat ${'a'.repeat(5000)}`, 'jq ".a[] | .b" f.json', 'grep constructor f', 'echo __proto__ $toString', "grep -E '^(/run|/etc)/' f", 'journalctl -u steward -n 20', 'git log --oneline -3', 'git diff HEAD~1 -- lib/x.js'];
for (const command of FREE) ok(t.onlyRead('Bash', { command }) && t.onlyReadOnMachine('Bash', { command }) && !t.targetMachine('Bash', { command }).includes(t.OWN_STATE), `stays free: ${short(command)}`, t.targetMachine('Bash', { command }));
ok(t.onlyReadOnMachine('Bash', { command: 'ssh workstation cat /run/credentials/a.service/b' }), 'another machine has its own rule');

/** @type {[string, object, boolean][]} [tool, input, reads freely] */
const TOOLS = [['Read', { file_path: FILE }, false], ['Read', { file_path: `${tmp}/var/credentials/x.service/ha-token` }, false], ['Read', { file_path: `/proc/self/root${FILE}` }, false], ['Read', { file_path: `${UP}${FILE}` }, false], ['NotebookRead', { notebook_path: FILE }, false],
  ['Grep', { pattern: '.', path: DIR }, false], ['Grep', { pattern: '.', path: RUN }, false], ['Grep', { pattern: '.', path: '/' }, false], ['Glob', { pattern: '*', path: DIR }, false], ['LS', { path: DIR }, false],
  ['Grep', { pattern: DIR }, true], ['Grep', { pattern: '.', path: '/etc' }, true], ['Glob', { pattern: '**/*.js', path: tmp }, true], ['LS', { path: RUN }, true], ['Read', { file_path: '/etc/hosts' }, true], ['Read', { file_path: 'pages/[id].js' }, true], ['Read', {}, true], ['WebSearch', { query: DIR }, true]];
for (const [tool, input, free] of TOOLS) {
  ok(t.onlyRead(tool, input) === free, `${tool} ${short(input)}: ${free ? 'reading' : 'never only reading'}`);
  if (tool !== 'WebSearch') ok((t.targetMachine(tool, input) === SELF) === free, '… and the label says the same', t.targetMachine(tool, input));
}

// The wildcards find everything that bash finds (more is fine: then it asks).
{
  const dir = path.join(tmp, 'names');
  const names = ['a', 'ab', 'abc', 'credentials', '.hid', 'a]b', 'a-b', '^x', '!x', 'x.y', '[z]', 'aXbXc', 'é1', '😀1'];
  fs.mkdirSync(dir);
  for (const n of names) fs.writeFileSync(path.join(dir, n), '');
  for (const p of ['*', 'a*', '*b*', '?', '??', '[ab]*', '[!a]*', '[^a]*', 'c[r]ed*', '.h?d', '[]a]*', 'a[]]b', '[!]]*', 'a[-]b', '[a-c]*', '*X*X*', '[[:alpha:]]*', '[z', '*[z]*', 'é?', '?1', '[😀]1', '[a[]*', '[!b[]*', '[c-a]*', '**', '*.*']) {
    const found = execFileSync('bash', ['-c', `cd "$1" && shopt -s nullglob && printf '%s\\n' ${p}`, 'x', dir], { encoding: 'utf8' }).split('\n').filter((n) => names.includes(n));
    ok(found.every((n) => matches(n, p)), `wildcard ${p} finds what bash finds`, found.filter((n) => !matches(n, p)).join(' '));
  }
  ok(!matches('b', 'a*') && !matches('.hid', '*') && !matches('ab', '?') && !matches('b', '[!b]'), 'and not everything');
  const start = performance.now();
  matches('a'.repeat(255), `${'*a'.repeat(120)}*b`);
  ok(performance.now() - start < 100, 'a pattern full of * takes no time', `${(performance.now() - start).toFixed(1)} ms`);
}
ok(SECRETS.includes('/run/credentials') && SECRETS.includes(DIR) && readsSecrets('cat', [FILE]) && !readsSecrets('cat', ['/etc/hosts']), 'the folder systemd names counts next to the usual one');
done();
