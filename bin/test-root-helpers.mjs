// The root helpers of deploy/, with the attacks they must withstand. steward-lever runs as root inside a user namespace
// (unshare -r: root there is the test user outside), so it really copies, swaps and commits, in a throwaway folder.
// Commands that need a second user or systemd (runuser, getent, systemctl, systemd-run, logger) are fakes first in PATH
// that write down what they were asked. Usage: node bin/test-root-helpers.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { counter } from './fixtures/harness.mjs';
import { treeHash, writeStamp } from './fixtures/gate.mjs';

const { ok, done } = counter();
const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'root-helpers-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const at = (...p) => path.join(tmp, ...p);
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); if (mode) fs.chmodSync(file, mode); return file; };
const read = (f) => fs.readFileSync(f, 'utf8');
const SYSTEM_PATH = '/usr/sbin:/usr/bin:/sbin:/bin';

// ---- the fakes ----
const FAKE = at('fake'), CALLS = at('calls');
const fake = (name, body) => write(path.join(FAKE, name), `#!/bin/sh\n${body}\n`, 0o755);
const called = () => { const l = fs.existsSync(CALLS) ? read(CALLS).split('\n').filter(Boolean) : []; fs.rmSync(CALLS, { force: true }); return l; };
fake('runuser', `[ "$1" = -u ] || exit 9\necho "runuser $2 $4" >> '${CALLS}'\nu=$2; shift 3\nBY=$u exec "$@"`);
fake('getent', `case "$2" in root|steward|alice) echo "$2:x:0:0::${at('home')}:/bin/sh";; *) exit 2;; esac`);
fake('logger', 'exit 0');
fake('systemctl', `[ "$1" = is-active ] && [ -e '${at('waiting')}' ]`);
fake('systemd-run', `echo "systemd-run $*" >> '${CALLS}'`);
// The owner of a path: from the file owners ("<path> <user>") when it is named there, else root.
fake('stat', `[ "$2" = %U ] || exec /usr/bin/stat "$@"\nfor p; do :; done\nu=$(sed -n "s#^$p ##p" '${at('owners')}' 2>/dev/null)\necho "\${u:-root}"`);
fs.mkdirSync(at('home'));

// A copy of a helper with its fixed places replaced; every replacement must hit.
function helper(file, changes, name = path.basename(file)) {
  let s = read(path.join(APP, 'deploy', file));
  for (const [a, b] of changes) { if (!s.includes(a)) throw new Error(`${file}: "${a}" not found`); s = s.replaceAll(a, b); }
  return write(at('helpers', name), s, 0o755);
}
const run = (cmd, args, { env = {}, input = '' } = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input, env: { PATH: `${FAKE}:${SYSTEM_PATH}`, HOME: at('home'), ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

// ---- steward-start-watcher and steward-cli: which user runs the app code (#337, #621) ----
{
  const ENV = write(at('env'), `STEWARD_NODE=${process.execPath}\n`);
  const watcher = helper('steward-start-watcher', [['/etc/steward/env', ENV], ['/usr/bin/systemd-run', path.join(FAKE, 'systemd-run')], ['/var/lib/steward', at('no-data')]]);
  let r = run(watcher, ['10', '-', '-']);
  let c = called().join('\n');
  ok(r.code === 0 && /--uid=steward --gid=steward /.test(c), 'watcher: without a database the unit still runs as steward', r.out + c.slice(0, 120));
  write(at('waiting'), '');
  r = run(watcher, ['10', 'abc', 'force']);
  ok(r.code === 3 && !called().some((l) => l.startsWith('systemd-run')), 'watcher: one that is already waiting gives exit 3 and starts nothing', String(r.code));
  fs.rmSync(at('waiting'));
  write(ENV, `STEWARD_NODE=${process.execPath}\nSTEWARD_USER=nosuch\n`);
  r = run(watcher, ['10', '-', '-']);
  ok(r.code === 1 && /no OS user nosuch/.test(r.out) && !called().length, 'watcher: an unknown user is refused, never root', r.out.trim());
  write(ENV, `STEWARD_NODE=${process.execPath}\nSTEWARD_USER=root\n`);
  r = run(watcher, ['10', '-', '-']);
  c = called().join('\n');
  ok(r.code === 0 && c.includes('systemd-run') && !c.includes('--uid'), 'watcher: as root only when /etc/steward/env says so');

  const print = write(at('print.sh'), `#!/bin/sh\necho "by \${BY:-root}"\n`, 0o755);
  fake('id', '[ "$1" = -u ] && echo 0 || echo root');
  const cli = helper('steward-cli', [['/etc/steward/env', ENV], ['/usr/sbin/runuser', path.join(FAKE, 'runuser')], ['/opt/steward/app/bin/steward.js', '']]);
  write(ENV, `STEWARD_NODE=${print}\n`);
  ok(run(cli, ['status']).out.trim() === 'by steward', 'cli: root runs the app code as steward, also without a database');
  write(ENV, `STEWARD_NODE=${print}\nSTEWARD_USER=nosuch\n`);
  r = run(cli, ['status']);
  ok(r.code === 1 && !/^by /m.test(r.out), 'cli: an unknown user is refused, never root', r.out.trim());
  write(ENV, `STEWARD_NODE=${print}\nSTEWARD_USER=root\n`);
  ok(run(cli, ['status']).out.trim() === 'by root', 'cli: as root only when it is asked for');
  fs.rmSync(path.join(FAKE, 'id'));
  called();
}

// ---- steward-fallback: who makes the copy (#339) ----
{
  const PATHS = [[`PATH=${SYSTEM_PATH}`, `PATH=${FAKE}:${SYSTEM_PATH}`]];
  const fallback = helper('helpers/steward-fallback', PATHS);
  fake('id', 'echo root');
  const work = at('work');
  write(path.join(work, 'sub/a.conf'), 'A');
  const file = path.join(work, 'sub/a.conf');
  const go = (label, p = file, env = {}) => { called(); const r = run(fallback, ['file', label, p], { env }); return { ...r, calls: called() }; };
  let r = go('l1');
  ok(r.code === 0 && !r.calls.length && read(r.out.trim().slice(3)) === 'A', 'fallback: a path that only root can change is copied directly', r.out.trim());
  write(at('owners'), `${work} alice\n`);
  r = go('l2');
  ok(r.code === 0 && r.calls.join() === 'runuser alice sh', 'fallback: a folder of someone else anywhere on the path → copied as that user', r.calls.join());
  fs.rmSync(at('owners'));
  r = go('l3', file, { SUDO_USER: 'steward' });
  ok(r.code === 0 && r.calls.at(-1) === 'runuser steward sh', 'fallback: a folder of root the caller may write in → copied as the caller', r.calls.join());
  fs.symlinkSync(path.join(work, 'sub'), path.join(work, 'link'));
  r = go('l4', path.join(work, 'link/a.conf'));
  ok(r.code === 0 && r.out.startsWith(`OK ${work}/sub/a.conf.before-l4-`), 'fallback: links on the way are resolved before the owner is checked', r.out.trim());
  // The swap from the audit: during the copy a folder becomes a link to elsewhere. The copy is still made as alice (the
  // fake runuser says which user every step had), so root writes nothing there.
  write(at('owners'), `${work} alice\n`);
  fs.mkdirSync(at('victim'));
  const hook = (body) => fake('tar', `case "$*" in *' -cf - '*) echo "tar as \${BY:-root}" >> '${CALLS}'; exec /usr/bin/tar --sort=name --checkpoint=1 --checkpoint-action=exec="${body}" "$@";; esac\nexec /usr/bin/tar "$@"`);
  write(at('swap-up'), `[ -L '${work}/sub' ] || { mv '${work}/sub' '${work}/sub.away'; ln -s '${at('victim')}' '${work}/sub'; }\n`);
  hook(`sh '${at('swap-up')}'`);
  r = go('l5', path.join(work, 'sub/a.conf'));
  ok(r.calls.includes('tar as alice') && !r.calls.includes('tar as root') && !fs.readdirSync(at('victim')).length, 'fallback: the folder above swapped during the copy → no root write', r.calls.join());
  fs.rmSync(at('owners'));

  // #719, the read side: whatever owns a folder inside the source (or the source itself in a sticky folder) swaps it for a
  // link to a private folder while the copy runs. Nothing of that folder may end up in the copy. Root copies here.
  const secret = at('private');
  write(path.join(secret, 'zz-file'), 'content of a private folder');
  write(at('swap-in'), `p=$(cat '${at('swap-what')}'); [ -L "$p" ] || { mv "$p" "$p.away"; ln -s '${secret}' "$p"; : > '${at('swapped')}'; }\n`);
  const leaked = (dir) => spawnSync('grep', ['-r', 'private folder', dir]).status === 0; // grep -r does not follow links
  for (const [what, swapped] of /** @type {[string, string][]} */ ([['a folder directly inside the source', 'zz'], ['a folder deeper inside', 'mid/zz'], ['the source folder itself', '']])) {
    const src = at('swap-src', what.replaceAll(' ', '-'), 'src');
    write(path.join(src, 'aa-big'), 'x'.repeat(4 << 20));
    write(path.join(src, swapped || 'zz', 'zz-file'), 'own');
    write(at('swap-what'), path.join(src, swapped));
    fs.rmSync(at('swapped'), { force: true });
    hook(`sh '${at('swap-in')}'`);
    r = go('s1', src);
    const t = `${src}.before-s1-`, made = fs.readdirSync(path.dirname(src)).filter((n) => path.join(path.dirname(src), n).startsWith(t)).map((n) => path.join(path.dirname(src), n));
    ok(fs.existsSync(at('swapped')) && made.every((m) => !leaked(m)) && !fs.readdirSync(path.dirname(src)).some((n) => n.startsWith('.steward-fallback.')), `fallback: ${what} swapped during the copy → nothing of the private folder in the copy`, `${r.out.trim()} swapped=${fs.existsSync(at('swapped'))}`);
  }
  fs.rmSync(path.join(FAKE, 'tar'));

  // What a copy keeps, by kind of source.
  const kinds = at('kinds');
  write(path.join(kinds, 'file'), 'F', 0o640);
  write(path.join(kinds, '-dash and space'), 'D');
  write(path.join(kinds, 'dir/deep/x'), 'X', 0o755);
  fs.chmodSync(path.join(kinds, 'dir'), 0o750);
  fs.symlinkSync('/etc/hostname', path.join(kinds, 'dir/out'));
  fs.symlinkSync('/etc/hostname', path.join(kinds, 'link'));
  fs.utimesSync(path.join(kinds, 'file'), 1e9, 1e9);
  const copyOf = (name) => { const x = go('k1', path.join(kinds, name)); return { code: x.code, to: x.out.trim().slice(3), out: x.out }; };
  let k = copyOf('file');
  ok(k.code === 0 && read(k.to) === 'F' && (fs.statSync(k.to).mode & 0o777) === 0o640 && fs.statSync(k.to).mtimeMs === 1e12, 'fallback: a file keeps content, mode and time', k.out.trim());
  k = copyOf('-dash and space');
  ok(k.code === 0 && read(k.to) === 'D', 'fallback: a name with a dash and a space', k.out.trim());
  k = copyOf('dir');
  ok(k.code === 0 && read(path.join(k.to, 'deep/x')) === 'X' && (fs.statSync(k.to).mode & 0o777) === 0o750 && fs.readlinkSync(path.join(k.to, 'out')) === '/etc/hostname', 'fallback: a folder with its modes and links', k.out.trim());
  k = copyOf('link');
  ok(k.code === 0 && fs.readlinkSync(k.to) === '/etc/hostname', 'fallback: a link as source is copied as a link', k.out.trim());
  for (const [exit, works] of /** @type {[number, boolean][]} */ ([[1, true], [2, false]])) {
    fake('tar', `case "$*" in *' -cf - '*) /usr/bin/tar "$@"; exit ${exit};; esac\nexec /usr/bin/tar "$@"`);
    k = copyOf('dir');
    ok((k.code === 0) === works && !fs.readdirSync(kinds).some((n) => n.startsWith('.steward-fallback.')), `fallback: tar ${works ? 'exit 1 (a file changed while read) is a copy' : 'exit 2 is an error'}`, k.out.trim());
  }
  fs.rmSync(path.join(FAKE, 'tar'));
  fs.rmSync(path.join(FAKE, 'id'));
}

// ---- steward-backup-root: put and prune as the owner (#456) ----
{
  const dir = at('received');
  fs.mkdirSync(dir);
  const CONF = write(at('target.conf'), `BACKUP_DIR=${dir}\nBACKUP_OWNER=alice\nBACKUP_KEEP=2\nBACKUP_KEEP_MIN=2\n`);
  const backup = helper('remote/steward-backup-root', [['/etc/default/steward-target', CONF]]);
  const name = (n) => `steward-2026010${n}-000000.tar.gz`;
  called();
  let r = run(backup, ['put', name(1)], { input: 'data' });
  ok(r.code === 0 && read(path.join(dir, name(1))) === 'data' && (fs.statSync(path.join(dir, name(1))).mode & 0o777) === 0o600 && r.out.includes(name(1)), 'backup put: stored with mode 600 and its checksum printed', r.out.trim());
  ok(called().map((l) => l.replace('runuser alice ', '')).join() === 'mktemp,sh,mv,sha256sum', 'backup put: every step on the folder runs as the owner');
  const sum = createHash('sha256').update('data').digest('hex');
  r = run(backup, ['put', name(1), sum], { input: 'data' });
  ok(r.code === 0 && called().map((l) => l.replace('runuser alice ', '')).join() === 'mktemp,sh,sha256sum,mv,cmp,rm,sha256sum', 'backup put with a checksum: compared before the rename, also as the owner (#411)', r.out.trim());
  r = run(backup, ['put', name(5), sum], { input: 'dat' });
  ok(r.code === 4 && fs.readdirSync(dir).join() === name(1) && called().every((l) => l.startsWith('runuser alice')), 'backup put with a checksum: a cut-off upload gets no name and leaves nothing behind (#411)', r.out.trim());
  const victim = write(at('root-file'), 'secret', 0o644);
  fake('chmod', `echo "chmod by \${BY:-root}" >> '${CALLS}'`);
  fake('mv', `for t in '${dir}'/.recv.*; do rm -f "$t"; ln -s '${victim}' "$t"; done; exec /usr/bin/mv "$@"`);
  r = run(backup, ['put', name(2)], { input: 'data' });
  const c = called();
  ok((fs.statSync(victim).mode & 0o777) === 0o644 && read(victim) === 'secret' && !c.some((l) => /by root/.test(l)), 'backup put: a temporary file swapped for a link changes nothing elsewhere', c.join());
  fs.rmSync(path.join(FAKE, 'mv')); fs.rmSync(path.join(FAKE, 'chmod'));
  for (const n of [3, 4]) { run(backup, ['put', name(n)], { input: 'x' }); fs.utimesSync(path.join(dir, name(n)), n + 4e9, n + 4e9); }
  called();
  r = run(backup, ['prune']);
  ok(r.code === 0 && fs.readdirSync(dir).join() === [name(3), name(4)].join() && called().every((l) => l.startsWith('runuser alice')), 'backup prune: keeps the newest, as the owner', fs.readdirSync(dir).join());

  // #1051: mv -n of coreutils 9.4 (Ubuntu 24.04) ends with 1 when it leaves what is there; a real error still counts.
  fake('mv', `/usr/bin/mv "$@" || exit 1\nfor p; do s=$l; l=$p; done\n[ ! -e "$s" ] || exit 1`);
  r = run(backup, ['put', name(4)], { input: 'x' });
  ok(r.code === 0 && read(path.join(dir, name(4))) === 'x', 'backup put again with an mv -n that ends with 1: exit 0', `${r.code} ${r.out.trim()}`);
  r = run(backup, ['put', name(4)], { input: 'junk' });
  ok(r.code === 5 && read(path.join(dir, name(4))) === 'x', '... other content is still refused', `${r.code} ${r.out.trim()}`);
  fake('mv', 'exit 1');
  r = run(backup, ['put', name(9)], { input: 'x' });
  ok(r.code === 1 && !fs.existsSync(path.join(dir, name(9))), '... an mv that really fails is an error', `${r.code} ${r.out.trim()}`);
  fs.rmSync(path.join(FAKE, 'mv')); called();

  // #725: the key of Steward cannot replace an archive or prune below the floor of the target.
  const kept = path.join(dir, name(4)), other = createHash('sha256').update('junk').digest('hex');
  for (const [what, args, input, code] of /** @type {[string, string[], string, number][]} */ ([
    ['other content, no checksum', [name(4)], 'junk', 5],
    ['other content with its checksum', [name(4), other], 'junk', 5],
    ['nothing', [name(4)], '', 5],
    ['the same content again (a lost answer)', [name(4)], 'x', 0],
    ['the same content with its checksum', [name(4), createHash('sha256').update('x').digest('hex')], 'x', 0],
  ])) {
    r = run(backup, ['put', ...args], { input });
    ok(r.code === code && read(kept) === 'x' && !fs.readdirSync(dir).some((n) => n.startsWith('.recv')), `backup put over an archive: ${what} → exit ${code}, the archive stays`, `${r.code} ${r.out.trim()}`);
  }
  for (const [what, target] of [['a link to a file', victim], ['a link to nothing', at('nowhere')], ['a folder', at('home')]]) {
    fs.symlinkSync(target, path.join(dir, name(6)));
    r = run(backup, ['put', name(6)], { input: 'secret' });
    ok(r.code === 5 && fs.readlinkSync(path.join(dir, name(6))) === target && read(victim) === 'secret' && !fs.existsSync(at('nowhere')), `backup put onto ${what}: refused`, r.out.trim());
    fs.rmSync(path.join(dir, name(6)));
  }
  const fill = () => { for (let n = 1; n <= 9; n++) { const f = path.join(dir, name(n)); fs.writeFileSync(f, 'x'); fs.utimesSync(f, n + 4e9, n + 4e9); } };
  for (const [what, keep, min, args, left] of /** @type {[string, number, string, string[], number][]} */ ([
    ['prune 1 under the default floor', 21, '', ['prune', '1'], 7],
    ['BACKUP_KEEP under the default floor', 2, '', ['prune'], 7],
    ['prune 8 above the floor', 21, '', ['prune', '8'], 8],
    ['a floor set on the target', 21, 'BACKUP_KEEP_MIN=3', ['prune', '1'], 3],
  ])) {
    fill();
    write(CONF, `BACKUP_DIR=${dir}\nBACKUP_OWNER=alice\nBACKUP_KEEP=${keep}\n${min}\n`);
    r = run(backup, args);
    ok(r.code === 0 && fs.readdirSync(dir).length === left, `backup ${what}: ${left} stay`, `${r.out.trim()} ${fs.readdirSync(dir).length}`);
  }
  for (const bad of ['0', 'x', '-1']) {
    fill();
    write(CONF, `BACKUP_DIR=${dir}\nBACKUP_OWNER=alice\nBACKUP_KEEP_MIN=${bad}\n`);
    r = run(backup, ['prune', '1']);
    ok(r.code === 2 && fs.readdirSync(dir).length === 9, `backup: BACKUP_KEEP_MIN=${bad} is refused, nothing removed`, r.out.trim());
  }
  // #877: init makes a missing folder and leaves everything else alone; a link is refused. install is faked: it wants a real user.
  fake('install', `echo "install $*" >> '${CALLS}'; for p; do :; done; exec mkdir -m 700 -- "$p"`);
  const initIn = (folder) => { write(CONF, `BACKUP_DIR=${folder}\nBACKUP_OWNER=alice\n`); called(); return { ...run(backup, ['init']), calls: called() }; };
  const real = at('real-dir'); fs.mkdirSync(real); fs.chmodSync(real, 0o755);
  fs.symlinkSync(real, at('dir-link'));
  fs.symlinkSync(at('nowhere-dir'), at('dead-link'));
  for (const [what, folder] of [['a link to a folder', at('dir-link')], ['a link with a slash behind it', `${at('dir-link')}/`], ['a link to nothing', at('dead-link')]]) {
    r = initIn(folder);
    ok(r.code === 2 && (fs.statSync(real).mode & 0o777) === 0o755 && !fs.existsSync(at('nowhere-dir')), `backup init on ${what}: refused, nothing changed`, r.out.trim());
  }
  r = initIn(real);
  ok(r.code === 0 && r.out.trim() === 'put-sha256' && (fs.statSync(real).mode & 0o777) === 0o755 && !r.calls.some((l) => l.startsWith('install')), 'backup init on a folder that is there: not touched', r.out.trim());
  r = initIn(at('new-dir'));
  ok(r.code === 0 && fs.statSync(at('new-dir')).isDirectory() && r.calls.some((l) => l.startsWith('install -d -o alice')), 'backup init makes a missing folder for the owner', r.out.trim());
  write(at('a-file'), 'x', 0o644);
  r = initIn(at('a-file'));
  ok(r.code !== 0 && (fs.statSync(at('a-file')).mode & 0o777) === 0o644, 'backup init on a file: refused, nothing changed', r.out.trim());
  fs.rmSync(path.join(FAKE, 'install'));
}

// ---- claude-tmux-start and claude-terminal: the session with exactly this name (#622) ----
if (spawnSync('tmux', ['-V']).status === 0) {
  const sock = at('tmux');
  fs.mkdirSync(sock, { mode: 0o700 });
  const env = { TMUX_TMPDIR: sock, TERM: 'xterm', SHELL: '/bin/sh' };
  run('tmux', ['new-session', '-d', '-s', 'claude-old', 'sleep 60'], { env });
  const start = path.join(APP, 'deploy', 'claude-tmux-start');
  run(start, [], { env });
  const names = () => run('tmux', ['list-sessions', '-F', '#{session_name}'], { env }).out.trim().split('\n').sort().join();
  ok(names() === 'claude,claude-old', 'tmux: a session claude-old does not count as claude', names());
  const pane = () => run('tmux', ['capture-pane', '-p', '-t', '=claude:'], { env }).out;
  for (let i = 0; i < 40 && !pane().includes('--resume'); i++) spawnSync('sleep', ['0.1']);
  ok(pane().includes('claude --resume'), 'tmux: the command is typed in the new session');
  run(start, [], { env });
  ok(names() === 'claude,claude-old', 'tmux: a second start leaves the session alone');
  run('tmux', ['kill-server'], { env });
  ok(/attach-session -t '=claude'/.test(read(path.join(APP, 'deploy/claude-terminal'))), 'claude-terminal attaches to exactly that session');
} else console.log('SKIP tmux is not installed: claude-tmux-start not run');

// ---- steward-lever as root in a user namespace ----
if (spawnSync('unshare', ['-r', 'true']).status !== 0 || spawnSync('git', ['--version']).status !== 0) {
  console.log('SKIP no user namespaces or git here: steward-lever not run');
  done();
}
fs.rmSync(path.join(FAKE, 'stat')); // real owners from here on
const LIVE = at('opt/app'), DATA = at('data'), SRC = path.join(DATA, 'lever'), BACKUP = at('backup');
const LOCKFILE = '{"lockfileVersion":3}\n', GATE = path.join(DATA, 'gate');
function tree(dir, version) {
  write(path.join(dir, 'VERSION'), `${version}\n`);
  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', type: 'module', version: `${version}.0` }));
  write(path.join(dir, 'package-lock.json'), LOCKFILE);
  write(path.join(dir, 'server.js'), "import path from 'node:path';\nimport Database from 'better-sqlite3';\nimport { a } from './lib/a.js';\nthrow new Error('the lever ran the delivered code', { cause: [path, Database, a] });\n");
  write(path.join(dir, 'bin/steward.js'), "if (process.argv[9]) await import('../lib/a.js');\n");
  write(path.join(dir, 'lib/a.js'), `export const a = ${JSON.stringify(version)};\n`);
  write(path.join(dir, 'public/index.html'), version);
  write(path.join(dir, 'lib/static-cache.js'), "export const SHARED_WITH_BROWSER = { '/static/shared/words.js': 'lib/words.js' };\n");
  write(path.join(dir, 'lib/words.js'), 'export const word = 1;\n');
  write(path.join(dir, 'lib/vendor.js'), "export const VENDOR = { 'term.mjs': 'term/term.mjs', 'css.css': 'term/x.css' };\n");
  write(path.join(dir, 'public/js/base.js'), "export const $ = (id) => document.getElementById(id);\n");
  write(path.join(dir, 'public/js/page.js'), "import { $ } from './base.js';\nimport { word } from '/static/shared/words.js';\nimport { Term } from '/static/vendor/term.mjs';\nimport { $ as again } from '/static/js/base.js';\nif (window.x) await import('./base.js');\nnew Term($(word + again));\n");
}
tree(LIVE, '1.10');
fs.mkdirSync(path.join(LIVE, 'node_modules'));
fs.symlinkSync(fs.realpathSync(path.join(APP, 'node_modules/better-sqlite3')), path.join(LIVE, 'node_modules/better-sqlite3'));
write(path.join(LIVE, 'node_modules/term/term.mjs'), 'export class Term {}\n');
const git = (...a) => spawnSync('git', ['-C', LIVE, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8' }).stdout;
git('init', '-q'); write(path.join(LIVE, '.git/info/exclude'), 'node_modules\n'); git('add', '-A'); git('commit', '-qm', 'start');
fs.mkdirSync(DATA);
const db = new Database(path.join(DATA, 'steward.db')); db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1)'); db.close();
write(at('lever-env'), `STEWARD_NODE=${process.execPath}\nSTEWARD_USER=root\n`);
fake('watcher', `echo "watcher $*" >> '${CALLS}'; exit $(cat '${at('watcher-exit')}' 2>/dev/null || echo 0)`);
const lever = helper('steward-lever', [[`PATH=${SYSTEM_PATH}`, `PATH=${FAKE}:${SYSTEM_PATH}`]]);
const leverRun = (...args) => {
  called();
  const r = run('unshare', ['-r', lever, ...args], { env: { STEWARD_APP: LIVE, STEWARD_DATA_DIR: DATA, STEWARD_LEVER_BACKUP: BACKUP, STEWARD_LEVER_LOG: at('lever.log'),
    STEWARD_LEVER_LOCK: at('lever.lock'), STEWARD_ENV_FILE: at('lever-env'), STEWARD_LEVER_WATCHER: path.join(FAKE, 'watcher') } });
  return { ...r, calls: called() };
};
/** @param {string} version @param {(dir: string) => void} [change] */
const prepare = (version, change = () => {}) => { fs.rmSync(SRC, { recursive: true, force: true }); tree(SRC, version); change(SRC); writeStamp(treeHash(SRC), 'all green', GATE); };
const leftovers = () => fs.readdirSync(at('opt')).filter((x) => x.startsWith('.lever'));

prepare('1.11');
let r = leverRun('--check');
ok(r.code === 0 && /check only/.test(r.out) && read(path.join(LIVE, 'VERSION')) === '1.10\n' && !leftovers().length, 'lever --check: a good tree passes, nothing changes, nothing is left behind', r.out.trim().slice(0, 300));
for (const [what, change, reason] of /** @type {[string, (d: string) => void, RegExp][]} */ ([
  ['a nested .git folder (#338)', (d) => write(path.join(d, 'lib/x/.git/config'), '[core]\n\tfsmonitor = touch /tmp/x\n'), /git data not allowed/],
  ['a nested .git file (#338)', (d) => write(path.join(d, 'lib/x/.git'), 'gitdir: /tmp/x\n'), /git data not allowed/],
  ['.gitmodules (#338)', (d) => write(path.join(d, '.gitmodules'), ''), /git data not allowed/],
  ['a symlink', (d) => fs.symlinkSync('/etc/passwd', path.join(d, 'lib/link')), /only plain files/],
  ['a setuid file', (d) => fs.chmodSync(path.join(d, 'lib/a.js'), 0o4755), /setuid/],
  ['a changed lock file', (d) => write(path.join(d, 'package-lock.json'), '{}'), /package-lock\.json differs/],
  ['a lower version', (d) => { tree(d, '1.09'); }, /not higher/],
  ['a syntax error', (d) => write(path.join(d, 'lib/bad.js'), 'const = 1;\n'), /syntax error in lib\/bad\.js: SyntaxError/],
  ['an import of a name that is not exported (#459)', (d) => write(path.join(d, 'lib/a.js'), 'export const b = 1;\n'), /would not start: server\.js: .*does not provide an export named 'a'/],
  // #879: browser files are linked too.
  ['a missing export in a browser file', (d) => write(path.join(d, 'public/js/base.js'), 'export const other = 1;\n'), /would not start: public\/js\/.*does not provide an export named '\$'/],
  ['a missing browser file', (d) => write(path.join(d, 'public/js/page.js'), "import './gone.js';\n"), /would not start: public\/js\/page\.js: .*public\/js\/gone\.js/],
  ['a missing browser file behind import()', (d) => write(path.join(d, 'public/js/page.js'), "if (window.x) await import('./gone.js');\n"), /would not start: public\/js\/page\.js: .*gone\.js/],
  ['a missing browser file under /static/js/', (d) => write(path.join(d, 'public/js/page.js'), "import '/static/js/gone.js';\n"), /would not start: .*gone\.js/],
  ['a shared module that is not served', (d) => write(path.join(d, 'public/js/page.js'), "import '/static/shared/other.js';\n"), /would not start: .*\/static\/shared\/other\.js is not served/],
  ['a vendor file that is not served', (d) => write(path.join(d, 'public/js/page.js'), "import '/static/vendor/other.mjs';\n"), /would not start: .*other\.mjs is not served/],
  ['a missing export of a shared module', (d) => write(path.join(d, 'lib/words.js'), 'export const w = 1;\n'), /would not start: public\/js\/page\.js: .*does not provide an export named 'word'/],
  ['a missing export of a vendor library', (d) => write(path.join(d, 'public/js/page.js'), "import { Gone } from '/static/vendor/term.mjs';\nGone();\n"), /does not provide an export named 'Gone'/],
  // #876: nothing that makes npm run something of the tree.
  ...['.npmrc', 'lib/.npmrc', '.NPMRC', 'npm-shrinkwrap.json', 'binding.gyp', 'lib/binding.gyp'].map((f) => /** @type {[string, (d: string) => void, RegExp]} */ ([`a file ${f}`, (d) => write(path.join(d, f), ''), /npm would act on it/])),
  ...['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare', 'dependencies'].map((k) => /** @type {[string, (d: string) => void, RegExp]} */ ([`a ${k} script in package.json`,
    (d) => write(path.join(d, 'package.json'), JSON.stringify({ name: 'x', type: 'module', version: '1.11.0', scripts: { test: 'x', [k]: 'id > /tmp/x' } })), /install scripts/])),
  ['an import of a missing file (#459)', (d) => write(path.join(d, 'lib/a.js'), "import './gone.js';\nexport const a = 1;\n"), /would not start: server\.js: .*lib\/gone\.js/],
  ['an import of a missing package (#459)', (d) => write(path.join(d, 'lib/a.js'), "import 'not-installed';\nexport const a = 1;\n"), /would not start: .*not-installed/],
  ['a missing file behind import() (#459)', (d) => write(path.join(d, 'bin/steward.js'), "await import('../lib/gone.js');\n"), /would not start: bin\/steward\.js: .*lib\/gone\.js/],
])) {
  prepare('1.11', change);
  r = leverRun();
  ok(r.code === 1 && reason.test(r.out) && read(path.join(LIVE, 'VERSION')) === '1.10\n' && !leftovers().length, `lever refuses ${what}`, r.out.trim().slice(0, 200));
}
write(at('lever-env'), `STEWARD_NODE=${process.execPath}\nSTEWARD_USER=nosuch\n`);
r = leverRun('--check');
ok(r.code === 1 && /no OS user nosuch/.test(r.out), 'lever: an unknown Steward user is refused', r.out.trim());
write(at('lever-env'), `STEWARD_NODE=${process.execPath}\nSTEWARD_USER=root\n`);

// The test gate (#464) on the whole helper: without a stamp no delivery, and nothing of the Steward user is read as root.
{
  const NOGATE = path.join(DATA, 'lever.nogate');
  prepare('1.11');
  r = leverRun('--check');
  ok(r.code === 0 && /test gate: \S+ all green/.test(r.out) && r.calls.includes('runuser root head'), 'lever: the stamp is read as the Steward user', r.calls.join(' | '));
  write(path.join(SRC, 'lib/a.js'), "export const a = 'changed after the tests';\n");
  for (const mode of [['--check'], []]) {
    r = leverRun(...mode);
    ok(r.code === 1 && /no green test run for this tree/.test(r.out) && read(path.join(LIVE, 'VERSION')) === '1.10\n' && !leftovers().length, `lever ${mode[0] ?? 'deliver'}: refuses a tree that changed after the tests`, r.out.trim().slice(0, 200));
  }
  write(NOGATE, '');
  r = leverRun('--check');
  ok(r.code === 0 && /test gate: SKIPPED/.test(r.out) && fs.existsSync(NOGATE), 'lever --check: lever.nogate lets it pass and stays');
  r = leverRun();
  ok(r.code === 0 && !fs.existsSync(NOGATE) && r.calls.includes('runuser root rm') && /gate=skipped/.test(read(at('lever.log'))), 'lever: a delivery uses lever.nogate up and logs it', r.out.trim().slice(-200));
  r = leverRun('--rollback');
  ok(r.code === 0 && read(path.join(LIVE, 'VERSION')) === '1.10\n', 'lever: rolled back for the checks below', r.out.trim().slice(-200));
  fs.rmSync(at('home/steward'), { recursive: true }); fs.rmSync(BACKUP, { recursive: true }); // the names of the copies carry the second
}

prepare('1.11', (d) => write(path.join(d, 'package.json'), JSON.stringify({ name: 'x', type: 'module', version: '1.11.0', scripts: { test: 'node t', lint: 'biome', check: 'x' } })));
r = leverRun('--check');
ok(r.code === 0, 'lever: scripts that npm does not run on install are fine', r.out.trim().slice(-200));

// #720: a delivery that fails after its checks leaves no backup with the number of a version that never ran.
{
  const names = () => fs.readdirSync(BACKUP).filter((x) => !x.includes('teruggezet')).sort().join();
  prepare('1.11');
  r = leverRun();
  ok(r.code === 0 && names() === 'voor-1.11', 'lever: delivered, one backup', r.out.trim().slice(-200));
  const dbFile = path.join(DATA, 'steward.db'), good = fs.readFileSync(dbFile);
  for (const [what, breakIt, mend] of /** @type {[string, () => void, () => void][]} */ ([
    ['a broken database', () => fs.writeFileSync(dbFile, 'not a database, not a database'), () => fs.writeFileSync(dbFile, good)],
    ['a copy of the app that fails', () => fake('tar', `case "$PWD $*" in '${LIVE} --exclude=./node_modules -cf - .') exit 2;; esac\nexec /usr/bin/tar "$@"`), () => fs.rmSync(path.join(FAKE, 'tar'))],
    ['a history that cannot be copied', () => fake('cp', 'case "$*" in *"/.git "*) exit 1;; esac\nexec /usr/bin/cp "$@"'), () => fs.rmSync(path.join(FAKE, 'cp'))],
    ['a swap that fails', () => fake('mv', `case "$*" in *' ${LIVE}'|*'-T ${LIVE} '*) exit 1;; esac\nexec /usr/bin/mv "$@"`), () => fs.rmSync(path.join(FAKE, 'mv'))],
  ])) {
    prepare('1.12');
    breakIt();
    r = leverRun();
    mend();
    ok(r.code !== 0 && read(path.join(LIVE, 'VERSION')) === '1.11\n' && names() === 'voor-1.11' && !leftovers().length, `lever: ${what} → no backup voor-1.12 stays`, `${r.code} ${names()} ${r.out.trim().slice(-200)}`);
  }
  prepare('1.12');
  r = leverRun('--rollback');
  ok(r.code === 0 && read(path.join(LIVE, 'VERSION')) === '1.10\n', 'lever: after failed deliveries --rollback still works', r.out.trim().slice(-200));
  fs.rmSync(at('home/steward'), { recursive: true, force: true }); fs.rmSync(BACKUP, { recursive: true });
}

// #878: the code copy is made anew; its history and packages stay, and the copy before it stays as app.previous.
{
  const BA = at('home/backups/steward/app');
  write(path.join(BA, 'deploy/migrate-to-user.sh'), 'old');
  write(path.join(BA, 'gone-folder/x'), 'old');
  write(path.join(BA, '.git/HEAD'), 'ref');
  write(path.join(BA, 'node_modules/p/index.js'), 'p');
  prepare('1.11');
  r = leverRun();
  ok(r.code === 0 && /code copy refreshed/.test(r.out) && !fs.existsSync(path.join(BA, 'deploy/migrate-to-user.sh')) && !fs.existsSync(path.join(BA, 'gone-folder')) && read(path.join(BA, 'VERSION')) === '1.11\n',
    'lever: the code copy holds the new version and nothing of files that are gone', r.out.trim().slice(-250));
  ok(read(path.join(BA, '.git/HEAD')) === 'ref' && read(path.join(BA, 'node_modules/p/index.js')) === 'p' && read(`${BA}.previous/deploy/migrate-to-user.sh`) === 'old' && !fs.existsSync(`${BA}.new`),
    'lever: history and packages of the copy stay, the one before is app.previous');
  r = leverRun('--rollback');
  fs.rmSync(at('home/backups'), { recursive: true }); fs.rmSync(at('home/steward'), { recursive: true, force: true }); fs.rmSync(BACKUP, { recursive: true });
}

const ID = '12345678-1234-1234-1234-123456789abc', EXCEPT = path.join(DATA, 'lever.except');
prepare('1.11');
write(EXCEPT, ID);
r = leverRun();
ok(r.code === 0 && read(path.join(LIVE, 'VERSION')) === '1.11\n' && /1\.11: delivered by steward-lever/.test(git('log', '--oneline', '-1')), 'lever: delivers and commits', r.out.trim().slice(-300));
ok(r.calls.includes(`watcher 43200 ${ID} -`) && r.calls.includes('runuser root head') && !fs.existsSync(EXCEPT), 'lever: lever.except is read as the Steward user and removed (#620)', r.calls.join(' | '));
ok(fs.existsSync(at('home/steward/voor-1.11/VERSION')) && new Database(path.join(BACKUP, 'voor-1.11/steward.db'), { readonly: true }).prepare('SELECT x FROM t').get().x === 1, 'lever: copy for the user and copy of the database made');
fs.symlinkSync(write(at('other-file'), 'deadbeef'), EXCEPT);

write(at('watcher-exit'), '3');
r = leverRun('--rollback');
ok(r.code === 0 && read(path.join(LIVE, 'VERSION')) === '1.10\n' && /already waiting/.test(r.out) && /NOT used/.test(r.out), 'lever: a watcher that already waits is reported as such (#621)', r.out.trim().slice(-250));
fs.rmSync(at('watcher-exit'));
r = leverRun('--rollback');
ok(r.code === 1 && /REFUSED: no backup in/.test(r.out), 'lever --rollback without a backup says why it stops (#617)', r.out.trim());

// The second lock behind the refusal: even with a nested repository in the app, git runs nothing that its settings name.
{
  const repo = at('repo'), nested = path.join(repo, 'lib/x'), ran = at('git-ran-this');
  fs.mkdirSync(nested, { recursive: true });
  const plain = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8' });
  plain(repo, 'init', '-q'); plain(nested, 'init', '-q'); write(path.join(nested, 'f'), '1'); plain(nested, 'add', '-A'); plain(nested, 'commit', '-qm', 'n');
  plain(repo, 'add', '-A'); plain(repo, 'commit', '-qm', 'one');
  plain(nested, 'config', 'core.fsmonitor', write(at('monitor'), `#!/bin/sh\ntouch '${ran}'\n`, 0o755));
  const source = /^app_git\(\) \{[\s\S]*?^\}$/m.exec(read(path.join(APP, 'deploy/steward-lever')))?.[0] || 'exit 9';
  write(path.join(repo, 'new'), '2');
  const a = spawnSync('bash', ['-c', `APP=$1\n${source}\napp_git add -A && app_git commit -qm two && app_git log --oneline -1`, 'x', repo], { encoding: 'utf8' });
  ok(a.status === 0 && / two/.test(a.stdout) && !fs.existsSync(ran), 'lever: git runs no program from a nested repository (#338)', a.stdout.trim() + a.stderr.trim());
  plain(repo, 'add', '-A');
  ok(fs.existsSync(ran), 'the same git command without those settings does run it (the attack is real)');
}

const users = () => fs.readdirSync(at('home/steward')).sort();
for (let i = 0; i < 3; i++) {
  prepare('1.11', (d) => write(path.join(d, 'public/index.html'), `round ${i}`));
  const up = leverRun();
  if (up.code !== 0) ok(false, 'lever: redelivery of the same number', up.out.trim().slice(-300));
  if (i === 0) ok(users().length === 2 && /^voor-1\.11-\d{8}T\d{6}Z$/.test(users()[1]), 'lever: redelivery makes a new copy for the user next to the old one (#619)', users().join());
  spawnSync('sleep', ['1.1']); // the names of the copies carry the second
  if (i < 2) leverRun('--rollback');
}
const rolled = fs.readdirSync(BACKUP).filter((x) => x.includes('teruggezet'));
ok(rolled.length === 2 && fs.existsSync(path.join(BACKUP, 'voor-1.11')), 'lever: of the rolled back copies the newest 2 stay (#618)', fs.readdirSync(BACKUP).join());
done();
