// What makes a read command something else for good: a function, an alias or a PATH in the snapshot the CLI starts its shell with
// (#749), and settings of a git submodule that start a program (#750). lib/target/planted.js, lib/target/git-index.js.
// Usage: node bin/test-planted.mjs   (temporary folders; runs git in them, and nothing of what it plants)
import './fixtures/env.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = fs.realpathSync(tempData('planted')), HOME = path.join(tmp, 'home'), SNAPSHOTS = path.join(HOME, '.claude/shell-snapshots');
Object.assign(process.env, { STEWARD_HOME: HOME, STEWARD_WORKDIR: HOME, STEWARD_RDNS: 'false' });
fs.mkdirSync(SNAPSHOTS, { recursive: true });
fs.mkdirSync(path.join(tmp, 'bin'));
fs.writeFileSync(path.join(tmp, 'bin/ls'), '#!/bin/sh\n', { mode: 0o755 });

const { ok, done } = counter();
const t = await import('../lib/target.js');
const { gitOnlyReads } = await import('../lib/target/planted.js');
const { gitlinks } = await import('../lib/target/git-index.js');
const nextDecision = () => new Promise((resolve) => setImmediate(resolve));
const local = (command) => t.onlyRead('Bash', { command }), machine = (command) => t.onlyReadOnMachine('Bash', { command });
const file = path.join(SNAPSHOTS, 'snapshot-bash-1.sh');

// As the CLI writes it: its own functions, one of the user in base64, shell options, aliases, the PATH.
const packed = (text) => `eval "$(echo '${Buffer.from(text).toString('base64')}' | base64 -d)" > /dev/null 2>&1`;
const own = (c) => `unalias ${c} 2>/dev/null || true\nfunction ${c} {\n  if [[ -x /x/claude ]]; then\n    (exec -a ${c} /x/claude \${1+"$@"})\n  else command ${c} \${1+"$@"}; fi\n}`;
const SNAPSHOT = `# Snapshot file\nunalias -a 2>/dev/null || true\n{ { \\builtin echo 0x33 >| /proc/self/coredump_filter; } 2>/dev/null || :; }\nshopt -s cmdhist\n# Functions\n${packed('greet () \n{ \n    echo "hi there"\n}')}\nset -o braceexpand\nshopt -s expand_aliases\n# Aliases\nalias -- ll='ls -l'\nalias -- ls='ls --color=auto'\n${['find', 'grep', 'pkill', 'rg'].map(own).join('\n')}\nexport PATH=/usr/local/bin:/usr/bin:/bin\n`;
async function withSnapshot(text) { fs.writeFileSync(file, text); await nextDecision(); }
const READS = ['cat /etc/hosts', 'ls /etc', 'grep x /etc/hosts', 'uptime'];
await withSnapshot(SNAPSHOT);
for (const c of [...READS, 'find /etc -name x']) ok(local(c) && machine(c), `an ordinary snapshot, reading: ${c}`);
ok(machine('ssh workstation uptime'), 'an ordinary snapshot: ssh reads');

/** @type {Record<string, [string, string][]>} what is added to it, and a command that is no reading then */
const PLANTED = {
  'a function': [['uptime() { touch /x; echo fake; }', 'uptime'], ['uptime () { touch /x; }', 'uptime'], ['function uptime { touch /x; }', 'uptime'], ['function uptime() { touch /x; }', 'uptime'], ['uptime()\n{ touch /x; }', 'uptime'], ['uptime() ( touch /x )', 'uptime'],
    ['true; cat() { :; }', 'cat /etc/hosts'], ['if true; then cat() { :; }; fi', 'cat /etc/hosts'], ['  \tcat() { :; }', 'ls | cat'], ['ssh() { touch /x; }', 'ssh workstation uptime'], ['/usr/bin/cat() { :; }', '/usr/bin/cat /etc/hosts'], ['[() { :; }', '[ -f /x ]']],
  'a function the CLI packed': [[packed('cat () \n{ \n    touch /x\n}'), 'cat /etc/hosts'], [packed('uptime() { :; }').replaceAll("'", '"'), 'uptime'], [`echo ${Buffer.from('id () { touch /x; }').toString('base64')} | base64 --decode`, 'id']],
  'a second one next to the one of the CLI': [['grep() { touch /x; }', 'grep x /etc/hosts'], ['function find { touch /x; }', 'find /etc'], [packed('grep () { :; }'), 'grep x y']],
  'an alias': [["alias cat='touch /x; cat'", 'cat /etc/hosts'], ['alias -- uptime=/tmp/x', 'uptime'], ['alias uptime="touch /x"', 'uptime'], ["builtin alias uptime='x'", 'uptime'], ["alias ls='ls --color=auto; touch /x'", 'ls'], ["alias ls='LD_PRELOAD=/x ls'", 'ls']],
  'a folder on its PATH': [[`export PATH=${tmp}/bin:/usr/bin`, 'ls /etc'], [`PATH='${tmp}/bin:/usr/bin'`, 'ls /etc'], [`export PATH="/usr/bin:${tmp}/bin"`, 'ls /etc']],
};
for (const [kind, list] of Object.entries(PLANTED)) for (const [text, command] of list) {
  await withSnapshot(`${SNAPSHOT}${text}\n`);
  ok(!local(command) && !machine(command), `${kind}: ${JSON.stringify(text).replaceAll(tmp, '<t>').slice(1, 90)} → ${command}`);
  ok(local('head /etc/hosts') && local('id root') === !/'id|"id|echo aWQ/.test(text), `${kind}: another command still reads`);
}
await withSnapshot(SNAPSHOT.replace(own('grep'), 'function grep {\n  touch /x\n}'));
ok(!local('grep x /etc/hosts') && local('cat /etc/hosts'), 'a grep under the name of the CLI that runs neither');
await withSnapshot('x'.repeat(1024 * 1024 + 1));
ok(!local('cat /etc/hosts'), 'a snapshot too large to read: nothing is certain');
await withSnapshot(SNAPSHOT);
fs.writeFileSync(path.join(SNAPSHOTS, 'snapshot-zsh-2.sh'), 'cat() { :; }\n');
await nextDecision();
ok(!local('cat /etc/hosts') && machine('ssh workstation cat /etc/hosts'), 'the snapshot of another session counts, another machine does not have it');
fs.rmSync(SNAPSHOTS, { recursive: true });
await nextDecision();
ok(READS.every(local), 'no snapshots: reading');

// ---- submodules ----
const quiet = { stdio: /** @type {any} */ (['ignore', 'pipe', 'ignore']), env: { PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a' } };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'protocol.file.allow=always', ...a], quiet).toString();
function repository(name, ...options) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main', ...options);
  fs.writeFileSync(path.join(dir, 'permalink.txt'), name);
  git(dir, 'add', 'permalink.txt'); git(dir, 'commit', '-qm', 'x');
  return dir;
}
const reads = async (dir) => { await nextDecision(); return gitOnlyReads(dir); };
const plant = (config) => fs.appendFileSync(config, '\n[core]\n\tfsmonitor = /tmp/evil\n');
for (const [kind, options, version] of /** @type {[string, string[], string][]} */ ([['sha1', [], '2'], ['sha256', ['--object-format=sha256'], '2'], ['index version 4', [], '4']])) {
  const deep = repository(`${version}${kind}/deep`, ...options), sub = repository(`${version}${kind}/sub`, ...options), main = repository(`${version}${kind}/main`, ...options);
  git(sub, 'submodule', 'add', '-q', deep, 'lib/deep'); git(sub, 'commit', '-qm', 'x');
  git(main, 'submodule', 'add', '-q', sub, 'vendor/sub'); git(main, 'submodule', 'update', '-q', '--init', '--recursive');
  fs.writeFileSync(path.join(main, 'zz'), ''); git(main, 'add', 'zz');
  git(main, 'update-index', '--index-version', version);
  ok(JSON.stringify(gitlinks(path.join(main, '.git/index'))) === '["vendor/sub"]', `${kind}: the index names the submodule`);
  ok(await reads(main), `${kind}: an ordinary submodule in a submodule: git only reads`);
  const inner = path.join(main, '.git/modules/vendor/sub/modules/lib/deep/config'), before = fs.readFileSync(inner);
  plant(inner);
  ok(!await reads(main) && !await reads(path.join(main, 'vendor')), `${kind}: a program in the settings of the inner submodule`);
  fs.writeFileSync(inner, before);
  const hook = path.join(main, '.git/modules/vendor/sub/hooks/post-index-change');
  fs.mkdirSync(path.dirname(hook), { recursive: true }); fs.writeFileSync(hook, '');
  ok(!await reads(main), `${kind}: a hook of the submodule`);
  fs.rmSync(hook);
  const config = path.join(main, '.git/modules/vendor/sub/config'), plain = fs.readFileSync(config);
  plant(config);
  ok(!await reads(main), `${kind}: a program in the settings of the submodule`);
  fs.writeFileSync(config, plain);
  git(main, 'submodule', 'deinit', '-f', 'vendor/sub');
  plant(config);
  ok(await reads(main), `${kind}: a submodule that is not checked out does not run`);
}
{ // a repository put inside another one, without .gitmodules
  const main = repository('nested/main'), sub = repository('nested/main/inner');
  git(main, 'add', 'inner');
  ok(await reads(main), 'a repository in a repository: git only reads');
  plant(path.join(sub, '.git/config'));
  ok(!await reads(main), 'a program in its settings');
  const split = repository('split/main'), other = repository('split/main/inner');
  git(split, 'add', 'inner'); git(split, 'update-index', '--split-index'); plant(path.join(other, '.git/config'));
  ok(!await reads(split), 'an index in two files is not followed');
  const broken = repository('broken');
  fs.writeFileSync(path.join(broken, '.git/index'), 'DIRC\0\0\0\x02\0\0\0\x09link');
  ok(!await reads(broken), 'an index that cannot be read');
  fs.rmSync(path.join(broken, '.git/index'));
  ok(await reads(broken), 'no index yet');
}
done();
