// Tests of the building blocks of the target analysis: lib/target/options.js, prefixes.js, text-programs.js, git-calls.js,
// local-work.js, labels.js and outbound.js. What they add up to is tested in bin/test-target-goes.mjs.
// Usage: node bin/test-target-parts.mjs
import './fixtures/env.mjs';
import dns from 'node:dns';
import { counter } from './fixtures/harness.mjs';

process.env.STEWARD_RDNS = 'true';
dns.promises.Resolver.prototype.reverse = async () => ['pve.example.lan']; // a device that calls itself pve

const { SPEC, hasOption, readOptions, valuesOf } = await import('../lib/target/options.js');
const { readPrefixes, skipPrefixes } = await import('../lib/target/prefixes.js');
const { awkProgram, inputText, isTextProgram, programText, sedProgram } = await import('../lib/target/text-programs.js');
const { gitCalls } = await import('../lib/target/git-calls.js');
const { choosesProgram, harmless, writesFile } = await import('../lib/target/local-work.js');
const { hostOf, webRequest } = await import('../lib/target/outbound.js');
const { parse, sshShare, takeRedirections } = await import('../lib/target/shell.js');
const { ok, done } = counter();
const same = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), name, JSON.stringify(got));

// ---- options.js ----
const flat = (r) => [r.options.map((o) => (o.value === null ? o.name : `${o.name}=${o.value}`)).join(' '), r.words.join(' ')];
same(flat(readOptions(['-ab', 'x', '-cd', 'e', 'f'], { value: 'bd' })), ['a b=x c d=e', 'f'], 'bundles: the first letter with a value ends the bundle');
same(flat(readOptions(['-bx', 'y', '-a'], { value: 'b' })), ['b=x', 'y -a'], 'a glued value; without permute the options end at the first word');
same(flat(readOptions(['y', '-a', '--', '-b'], { permute: true })), ['a', 'y -b'], 'permute, and "--" ends the options');
same(flat(readOptions(['--out', 'f', '--in=g', '--flag', 'w'], { long: ['output', 'in'], abbreviated: true, permute: true })), ['output=f in=g flag', 'w'], 'long options, abbreviated');
same(flat(readOptions(['--out', 'f'], { long: ['output'] })), ['out', 'f'], 'no abbreviation where the program takes none');
same(flat(readOptions(['-ix', '-i', 'y'], { glued: 'i' })), ['i=x i', 'y'], 'a value that can only be glued');
ok(readOptions(['-z'], { flags: 'a' }).unknown && !readOptions(['-a'], { flags: 'a' }).unknown && readOptions(['--x'], { longFlags: ['y'] }).unknown && !readOptions(['-z'], {}).unknown, 'an option outside the table is reported when the table is complete');
const curl = readOptions(['-oxH', 'http://a/', '--form-escape', 'b', '-d', 'c'], SPEC.curl);
ok(valuesOf(curl, 'o')[0] === 'xH' && curl.words.join() === 'http://a/,b' && hasOption(curl, 'form-escape') && valuesOf(curl, 'd')[0] === 'c', 'the curl table: a flag never takes the next word');

// ---- prefixes.js ----
for (const [words, at] of /** @type {[string, number][]} */ ([['sudo -n x', 2], ['sudo -u r x', 3], ['nice -n 5 x', 3], ['nice 5 x', 2], ['timeout 5 x', 2], ['timeout -s KILL 5 x', 4], ['A=1 env -i B=2 x', 4], ['command -v x', 3], ['xargs -I {} x', 3], ['xargs -i x', 2], ['x sudo', 0], ['>f x', 1], ['> f x', 2], ['sudo -l', 2], ['then ! time -p x', 4], ['taskset -c 1 x', 3], ['chrt -f 5 x', 3], ['if x', 1]])) {
  ok(skipPrefixes(words.split(' ')) === at, `the command in "${words}" is word ${at}`, String(skipPrefixes(words.split(' '))));
}
ok(readPrefixes(['sudo', '--odd', 'x']).unknown && !readPrefixes(['sudo', '-n', 'x']).unknown && readPrefixes(Array(100).fill('env')).unknown, 'an unknown option, and far too many prefixes, are reported');
same(readPrefixes(['A=1', 'B+=2', 'x', 'C=3']).assignments, ['A=1', 'B+=2'], 'the assignments in front');

// ---- text-programs.js ----
const about = ({ commands, hidden, writes }) => `${commands.join(' ¦ ')}${hidden ? ' HIDDEN' : ''}${writes ? ' WRITES' : ''}`;
const SED = { 'p': '', '1,5p;$d': '', 's/a/b/g': '', 's/[/]/x/;s/[]/]/x/': '', 's,a,b,;s|c|d|I2p': '', 's/[[:space:]/]/x/': '', '/a\\/b/,/c/s//x/': '', '\\,a,d': '', 'y/abc/def/;p': '', '1~2!d': '', '/x/{s/a/b/;n;ba}': '', ':a;N;$!ba;s/\\n/ /g': '', 'a\\\ntext e\np': '', 'a text; e x': '', 'r e x': '', '#e x': '',
  '1e ssh x': 'ssh x', '/x/{s/a/b/;e id\n}': 'id', '$!{$!N;e id': 'id', 'a\\\ntext\ne id': 'id', 'e': ' HIDDEN', 's/a/b/e': ' HIDDEN', 's/a/b/ge;p': ' HIDDEN', 's,a,b,e': ' HIDDEN', 's/[/]/x/e': ' HIDDEN', 's/a': ' HIDDEN', 'k': ' HIDDEN', 's/a/b/w f': ' WRITES', 'w f': ' WRITES', 'w /dev/stdout': '' };
for (const [script, want] of Object.entries(SED)) ok(about(sedProgram(script)) === want, `sed ${JSON.stringify(script)}`, about(sedProgram(script)));
const AWK = { '{print $1}': '', '/a|b/ {print}': '', '$1 ~ /x|y/ || /z/ {n++} END {print n/2, a/b}': '', '{print "a|b"} # | "x"': '', '{if (a || b) print > "/dev/stderr"}': '', '$1 > 5': '', 'BEGIN{system("id")}': 'id', '{"id" | getline x}': 'id', '{print | "sort"}': 'sort', '{print $1 |& "cat"}': 'cat',
  'BEGIN{system("a" $1)}': ' HIDDEN', '{system($0)}': ' HIDDEN', '{x | getline}': ' HIDDEN', '{"a" b | getline}': ' HIDDEN', '{print | ("x" y)}': ' HIDDEN', '{print | "x" y}': ' HIDDEN', '@load "x"': ' HIDDEN', '{print > "f"}': ' WRITES', '{printf "%s", $1 >> f}': ' WRITES', 'BEGIN{system("a \\"b\\" c")}': 'a "b" c' };
for (const [script, want] of Object.entries(AWK)) ok(about(awkProgram(script)) === want, `awk ${JSON.stringify(script)}`, about(awkProgram(script)));
same(awkProgram('BEGIN{getline < "/inet/tcp/0/evil.example/80"}').hosts, ['evil.example'], 'awk: a network file names a host');
const none = () => null;
ok(about(programText('sed', ['-n', '-e', ':a', '-e', '$!{N;ba', '-e', '}', 'f'], none)) === '' && about(programText('sed', ['-f', 'x', 'f'], none)) === ' HIDDEN' && about(programText('sed', ['-f', 'x'], () => 'e id')) === 'id' && about(programText('sed', ['-i.bak', 's/a/b/', 'f'], none)) === ' WRITES', 'sed: -e lines are one script, -f is read, -i writes');
ok(about(programText('sed', ['$X'], none)) === ' HIDDEN' && about(programText('sed', ['-n', '$n,$((n+3))p'], none)) === '' && about(programText('sed', ['s/a/$X/'], none)) === '', 'sed: a variable in a script is fine, a script that is a variable is not');
for (const [c, text, want] of [['sqlite3', '.shell id', 'id'], ['sqlite3', '.system id\nselect 1;', 'id'], ['sqlite3', '.import "|id" t', 'id'], ['sqlite3', "select 'a';\n.mode list", ''], ['mysql', '\\! id', 'id'], ['mysql', 'system id', 'id'], ['mysql', 'select system from t', ''], ['psql', '\\! id', 'id'], ['psql', "copy t from program 'id'", 'id'], ['gdb', 'shell id', 'id'],
  ['ed', 'r !id', 'id'], ['ftp', '!id', 'id'], ['crontab', '*/5 * * * * id x', 'id x'], ['crontab', '@daily id', 'id'], ['crontab', '# x\nMAILTO=a', ''], ['ls', '!id', '']]) ok(about(inputText(c, text)) === want, `input of ${c}: ${JSON.stringify(text)}`, about(inputText(c, text)));
ok(about(programText('vim', ['-c', ':!id', 'f'], none)) === 'id' && about(programText('vim', ['+!id'], none)) === 'id' && about(programText('sqlite3', ['x.db', '.shell id'], none)) === 'id' && about(programText('crontab', ['f'], none)) === ' HIDDEN' && about(programText('crontab', ['-l'], none)) === '', 'commands in the arguments of vim, sqlite3 and crontab');
ok(isTextProgram('gawk') && isTextProgram('mariadb') && !isTextProgram('cat'), 'isTextProgram');

// ---- git-calls.js ----
const git = (text) => { const g = gitCalls(text.split(' ')); return `${g.commands.join(' ¦ ')}|${g.hosts.join()}|${g.hidden ? 'hidden' : ''}`; };
const GIT = { 'status': '||', 'push origin main:x': '||', 'push pve:x.git main': '|pve|', 'clone a@pve:x.git d': '|pve|', 'clone /srv/x.git': '||', 'fetch origin a:b': '||', 'remote add o pve:x': '|pve|', '-c core.sshCommand=x push': 'x||', '-c alias.a=!x a': 'x||', '-c alias.a=log a': '||', '-c core.pager=cat log': '||', '-c http.proxy=x fetch': '||hidden', '-c core.hooksPath=/x push': '||',
  'config core.sshCommand x': 'x||', 'config user.name x': '||', 'config --global url.x.insteadOf y': '||hidden', 'clone ext::x y': 'x||hidden', 'ls-remote --upload-pack=x pve:y': 'x|pve|', 'rebase -x id main': 'id||', 'submodule foreach id': 'id||', 'bisect run id': 'id||', 'commit -m a:b': '||', '-c user.email=a@b.c commit': '||' };
for (const [text, want] of Object.entries(GIT)) ok(git(text) === want, `git ${text}`, git(text));

// ---- local-work.js ----
const words = (text) => takeRedirections(parse(text)[0]).words;
for (const text of ['A=1', 'cd /x', 'ls -la', 'grep x f', 'echo a', 'sleep 5', 'sudo cat f', 'done', 'sed -n 1p f', "awk '{print $1}' f", 'if [ -f x ]', 'export A=1', 'sort f', 'read -r x', 'timeout 5 cat f']) ok(harmless(words(text)), `only reads: ${text}`);
for (const text of ['rm x', 'touch x', 'PATH=/x', 'export LD_PRELOAD=x', 'sed -i s/a/b/ f', "awk '{print > \"f\"}' f", 'sort -o x f', 'python3 x.py', 'make', 'tee f', 'mapfile -C x', 'find . -delete', 'sudo rm x', './cat f']) ok(!harmless(words(text)), `does something here: ${text}`);
ok(writesFile({ op: '>' }, '/x') && writesFile({ op: '>>' }, 'x') && !writesFile({ op: '>' }, '/dev/null') && !writesFile({ op: '>&' }, '1') && !writesFile({ op: '<' }, 'x') && choosesProgram('PATH=x') && !choosesProgram('MYPATH=x'), 'writesFile and choosesProgram');

// ---- shell.js: ssh, outbound.js: URLs ----
const ssh = (text) => { const { host, rest, jumps, hidden, local } = sshShare(text.split(' ')); return `${host}|${rest.join(' ')}|${jumps.join()}|${hidden ? 'hidden' : ''}${local ? 'local' : ''}`; };
const SSH = { 'h': 'h|||', 'h ls -la': 'h|ls -la||', '-p 22 h -l x ls -p': 'h|ls -p||', 'h -- -o x': 'h|-o x||', '-L a:1:b:2 h': 'h|||local', 'h -J j,k ls': 'h|ls|j,k|', '-W w:22 h': 'h||w:22|', 'h -oProxyCommand=x ls': 'h|ls||hidden', '-S none h': 'h|||', '-S /x h': 'h|||hidden', '-F /dev/null h': 'h|||', '-tt h ls': 'h|ls||' };
for (const [text, want] of Object.entries(SSH)) ok(ssh(text) === want, `ssh ${text}`, ssh(text));
for (const [url, host] of Object.entries({ 'http://a/b': 'a', 'http://u:p@a:80/': 'a', 'http://a#@b/': 'a', 'http://a?@b/': 'a', 'http:/a/': 'a', 'http:///a/': 'a', 'a.b/c': 'a.b', 'a:80': 'a', 'https://[::1]:8/': '[::1]', 'HTTP://A': 'A' })) ok(hostOf(url) === host, `host of ${url}`, hostOf(url));
const w = webRequest('curl', ['--unix-socket', '/x', 'http://a/', '--next', 'http://b/']);
ok(!w.socket && w.urls.length === 2 && webRequest('curl', ['--unix-socket', '/x', 'http://a/']).socket && webRequest('curl', ['-O', 'x']).writes && !webRequest('wget', ['-qO-', 'x']).writes && webRequest('wget', ['x']).writes, 'webRequest');

// ---- labels.js: a name from reverse DNS is only shown, next to the address (steward #499) ----
{
  const { foreignHost, labels, newFindings } = await import('../lib/target/labels.js');
  const { targetMachine, targetName } = await import('../lib/target.js');
  const LAN = [10, 20, 30, 40].join('.'), command = `ssh root@${LAN} reboot`, acc = newFindings(); // no machine has this address
  labels({ ...acc, o: [['lan', LAN]] }); // asks for the name; the answer is there a moment later
  await new Promise((resolve) => setTimeout(resolve, 20));
  foreignHost(LAN, acc);
  ok(acc.m.size === 0 && acc.unknown && labels(acc).join() === `${LAN} pve (not in list)`, 'the address never becomes the machine its name points at', labels(acc).join());
  ok(targetName(targetMachine('Bash', { command })) === `${LAN} pve`, 'the dialog shows the address first', targetName(targetMachine('Bash', { command })));
}
done();
