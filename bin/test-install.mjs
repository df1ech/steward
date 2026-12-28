// install.sh and deploy/steward-cert without installing anything: the option checks, the helper functions (the script is
// sourced, which runs nothing), and certificates in a throwaway folder. A whole install needs a machine with systemd.
// Usage: node bin/test-install.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALL = path.join(ROOT, 'install.sh'), CERT = path.join(ROOT, 'deploy', 'steward-cert');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'install-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const at = (...p) => path.join(tmp, ...p);
const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const text = fs.readFileSync(INSTALL, 'utf8');

// ---- syntax and options ----
for (const f of [INSTALL, CERT]) ok(run('bash', ['-n', f]).code === 0, `${path.basename(f)} is valid bash`);
const help = run('bash', [INSTALL, '--help']);
const options = [...text.slice(text.indexOf('parse_args()'), text.indexOf('# ---------- state')).matchAll(/^ {6}([-\w|]+)\)/gm)].flatMap((m) => m[1].split('|'));
ok(help.code === 0 && options.length > 10 && options.every((o) => help.out.includes(o)), '--help names every option', options.filter((o) => !help.out.includes(o)).join(' '));
/** @type {Array<[string[], string]>} */
const REFUSED = [
  [['--host', '192.0.2.1'], 'full name'], [['--host', 'steward'], 'full name'], [['--host', 'a.lan"\nx = "1'], 'full name'], [['--host'], 'needs a value'],
  [['--port', '70000'], 'number from 1'], [['--lan', '192.0.2.0'], 'networks such as'], [['--lan', '0.0.0.0/0'], 'networks such as'],
  [['--tls', 'nothing'], 'none, local, certbot or files'], [['--tls', 'local', '--cert', '/x'], '--tls files'], [['--admin', '../x'], '--admin'],
  [['--purge'], 'only works with --uninstall'], [['--nonsense'], 'unknown option'],
];
for (const [args, why] of REFUSED) {
  const r = run('bash', [INSTALL, '--dry-run', ...args]);
  ok(r.code === 1 && r.out.includes(why), `refused: ${args.join(' ').replace(/\n/g, '\\n')}`, r.out.trim().slice(0, 120));
}

// Without a certificate (#1025) only this computer: every other address is refused, before anything is asked or changed.
for (const host of ['0.0.0.0', '::', '::1', '127.0.0.1', '192.0.2.10', 'steward', 'steward.example.lan', 'steward.localhost', 'localhost.example.lan']) {
  for (const args of [['--tls', 'none', '--host', host], ['--host', host, '--tls', 'none']]) {
    const r = run('bash', [INSTALL, '--dry-run', ...args]);
    ok(r.code === 1 && r.out.includes('works on this computer only'), `refused: ${args.join(' ')}`, r.out.trim().slice(0, 120));
  }
}
for (const [args, why] of /** @type {Array<[string[], string]>} */ ([
  [['--tls', 'none', '--host', ''], 'needs a value'], [['--tls', 'none', '--lan', '192.0.2.0/24'], '--lan does not go with'], [['--tls', 'none', '--lan', '127.0.0.0/8'], '--lan does not go with'],
  [['--host', 'steward.localhost', '--lan', '192.0.2.0/24'], '--lan does not go with'], [['--host', 'localhost'], '--tls none'], [['--host', 'localhost', '--tls', 'local'], '--tls none'],
  [['--tls', 'none', '--cert', '/x'], '--tls files'],
])) {
  const r = run('bash', [INSTALL, '--dry-run', ...args]);
  ok(r.code === 1 && r.out.includes(why), `refused: ${args.join(' ') || 'nothing'}`, r.out.trim().slice(0, 120));
}

// ---- functions, with every fixed place moved to the throwaway folder ----
const call = (script) => run('bash', ['-c', `source "$1"; set +eE; trap - ERR; CONF='${at('conf')}'; STATE='${at('conf', 'installer.state')}'; SBIN='${at('sbin')}'; ${script}`, 'test', INSTALL]);
fs.mkdirSync(at('conf'));
const yes = (s) => call(`${s} && echo YES`).out.includes('YES');
ok(yes('older 1.95 1.96') && yes('older 1.99 2.00') && !yes('older 1.96 1.96') && !yes('older 2.00 1.99'), 'older compares versions');
const priv = (...parts) => yes(`private_address ${parts.join('.')}`);
ok(priv(192, 168, 1, 5) && priv(172, 31, 0, 1) && !priv(172, 32, 0, 1) && !priv(203, 0, 113, 9), 'only a private network is offered as default');
ok(call('toml_list 192.0.2.0/24,198.51.100.0/24').out === '["192.0.2.0/24", "198.51.100.0/24"]', 'networks become a TOML list');
fs.writeFileSync(at('conf', 'steward.toml'), '[server]\nport = 8443\n[auth]\nrp_id = "steward.example.lan"\n[network]\nlan_cidrs = ["192.0.2.0/24", "198.51.100.0/24"]\n');
const kept = 'state_set DONE 1; ';
ok(call(`${kept}keep_settings; echo "$HOST $PORT $LAN"`).out.trim() === 'steward.example.lan 8443 192.0.2.0/24,198.51.100.0/24', 'a second run takes the settings from the configuration');
ok(call(`${kept}HOST=other.example.lan; keep_settings`).out.includes('is now steward.example.lan'), 'a second run refuses another host instead of ignoring it');
for (const f of ['password', 'server.js', 'lib/password', 'node_modules/x.js']) { fs.mkdirSync(path.dirname(at('src', f)), { recursive: true }); fs.writeFileSync(at('src', f), ''); }
fs.mkdirSync(at('tree'));
call(`SRC='${at('src')}'; PASSWORD_FILE='${at('src')}/./password'; copy_source '${at('tree')}'`);
ok(fs.readdirSync(at('tree'), { recursive: true }).sort().join() === 'lib,lib/password,server.js', 'a password file next to install.sh is not copied into the program folder', fs.readdirSync(at('tree')).join());
fs.writeFileSync(at('new'), 'new\n');
const managed = `install() { cp -- "\${@: -2:1}" "\${@: -1}"; }; managed '${at('new')}' '${at('unit')}' 0644`;
call(managed);
ok(fs.readFileSync(at('unit'), 'utf8') === 'new\n', 'a file is installed');
fs.writeFileSync(at('new'), 'newer\n'); call(managed);
ok(fs.readFileSync(at('unit'), 'utf8') === 'newer\n', 'an untouched file is replaced by a newer one');
fs.appendFileSync(at('unit'), 'by hand\n'); fs.writeFileSync(at('new'), 'newest\n');
const r = call(managed);
ok(fs.readFileSync(at('unit'), 'utf8') === 'newer\nby hand\n' && fs.readFileSync(at('unit.steward-new'), 'utf8') === 'newest\n' && r.out.includes('changed by hand'), 'a file changed by hand stays, the new one is put next to it');

// ---- where will you use Steward: each answer asks only what belongs to it (#1025) ----
fs.writeFileSync(at('pw'), 'a-long-password\n'); fs.writeFileSync(at('own.pem'), ''); fs.writeFileSync(at('own.key'), '');
// `answers` = the lines typed; a question too many ends in "no input", one too few leaves a line.
const answer = (answers, before = '', busy = 'x') => {
  const r = spawnSync('bash', ['-c', `source "$1"; set +eE; trap - ERR; CONF='${at('fresh')}'; STATE='${at('fresh', 'state')}'; PASSWORD_FILE='${at('pw')}'
    hostname() { echo box.example.lan; }; default_lan() { echo 192.0.2.0/24; }; port_used() { [ "$PORT" = '${busy}' ]; }
    ${before} questions; IFS= read -r left; echo "RESULT $TLS $HOST $PORT \${LAN:--} \${EMAIL:--} \${CERT:--} $ADMIN left=$left"; server_lines`, 'test', INSTALL],
  { encoding: 'utf8', timeout: 30_000, input: answers.map((x) => `${x}\n`).join('') });
  return `${r.stdout}${r.stderr}`;
};
/** @type {Array<[string, string[], string, string?, string?]>} */
const CHOICES = [
  ['1: only this computer, no name and no network', ['1', 'alice'], 'none localhost 8420 - - - alice left='],
  ['Enter takes choice 1', ['', ''], 'none localhost 8420 - - - admin left='],
  ['a wrong answer is asked again', ['5', 'yes', '0', '12', ' 1', 'alice'], 'none localhost 8420 - - - alice left='],
  ['1 with a port that is taken asks for another', ['1', '', 'abc', '8421', 'alice'], 'none localhost 8421 - - - alice left=', '', '8420'],
  ['2: other devices at home', ['2', 'steward.example.lan', '', '', 'alice'], 'local steward.example.lan 443 192.0.2.0/24 - - alice left='],
  ['2 with a .localhost name asks no network', ['2', 'steward.localhost', '', 'alice'], 'local steward.localhost 443 - - - alice left='],
  ['3: a public name', ['3', 'steward.example.org', '8443', '', 'me@example.org', 'alice'], 'certbot steward.example.org 8443 192.0.2.0/24 me@example.org - alice left='],
  ['4: an own certificate', ['4', '', '', '', '/nonexistent', at('own.pem'), at('own.key'), 'alice'], `files box.example.lan 443 192.0.2.0/24 - ${at('own.pem')} alice left=`],
  ['with --host: 1 is refused, Enter takes 2', ['1', '', '', '', 'alice'], 'local steward.example.lan 443 192.0.2.0/24 - - alice left=', 'HOST=steward.example.lan;'],
  ['--tls leaves the question out', ['alice'], 'none localhost 8420 - - - alice left=', 'TLS=none;'],
  ['--yes asks nothing and stays with a certificate', [], 'local box.example.lan 443 192.0.2.0/24 - - admin left=', 'YES=1;'],
];
for (const [name, lines, want, before, busy] of CHOICES) {
  const out = answer(lines, before, busy);
  ok(out.includes(`RESULT ${want}\n`), `choice ${name}`, out.slice(-300));
  const local = / none localhost | steward\.localhost /.test(` ${want} `);
  ok(out.includes('bind = "127.0.0.1"') === local && out.includes('tls.mode = "none"') === want.startsWith('none'), `choice ${name}: bind and tls in the configuration`, out.slice(-200));
}
ok(answer([]).includes('no input'), 'no answer at all stops the installer');
for (const word of ['self-signed certificate', 'http://localhost']) ok(help.out.includes(word) && /self-signed/.test(text.slice(text.indexOf('choose_use()'))), `--help and the menu say ${word}`);

// The configuration it writes for http://localhost is one the server accepts.
const { loadConfig } = await import('../lib/config.js');
const written = (tlsMode, host) => {
  fs.mkdirSync(at('written'), { recursive: true });
  const lines = call(`TLS=${tlsMode} HOST=${host} PORT=8420 LAN=; printf 'schema = 1\\n[server]\\n%s\\n[auth]\\n%s\\n[network]\\n%s\\n' "$(server_lines)" "$(auth_lines)" "$(lan_line)"`).out;
  fs.writeFileSync(at('written', 'steward.toml'), lines);
  return loadConfig({ dir: at('written'), env: {} });
};
const plain = written('none', 'localhost'), named2 = written('local', 'steward.localhost');
ok(!plain.problems.length && plain.config.server.bind === '127.0.0.1' && plain.config.auth.origin === 'http://localhost:8420', 'http://localhost: the written configuration is valid', JSON.stringify(plain.problems));
ok(!named2.problems.length && named2.config.server.bind === '127.0.0.1' && named2.config.auth.origin === 'https://steward.localhost:8420', 'steward.localhost: the written configuration is valid', JSON.stringify(named2.problems));

// ---- a finished install: from http://localhost to a certificate and back ----
fs.mkdirSync(at('done'), { recursive: true });
const finished = (lines, script, { edited = false } = {}) => {
  fs.writeFileSync(at('done', 'steward.toml'), lines);
  return run('bash', ['-c', `source "$1"; set +eE; trap - ERR; CONF='${at('done')}'; STATE='${at('done', 'state')}'; SBIN='${at('sbin')}'; YES=1; default_lan() { echo 192.0.2.0/24; }; port_used() { false; }
    rm -f "$STATE"; state_set DONE 1; state_set CONFIG_SUM "$(sum_of "$CONF/steward.toml")"; ${edited ? 'echo "# mine" >> "$CONF/steward.toml";' : ''} parse_args ${script}; questions; echo "RESULT $TLS $HOST $PORT \${LAN:--} from=$SWITCH_FROM"`, 'test', INSTALL]).out;
};
const PLAIN = '[server]\nbind = "127.0.0.1"\nport = 8420\ntls.mode = "none"\n[auth]\nrp_id = "localhost"\n[network]\nlan_cidrs = []\n';
const WITH = '[server]\nport = 443\ntls.cert_dir = "/x"\n[auth]\nrp_id = "steward.example.lan"\n[network]\nlan_cidrs = ["192.0.2.0/24"]\n';
/** @type {Array<[string, string, string, string, { edited?: boolean }?]>} */
const AGAIN = [
  ['repair without a certificate keeps it', PLAIN, '', 'RESULT none localhost 8420 - from=\n'],
  ['repair with --tls none keeps it', PLAIN, '--tls none', 'RESULT none localhost 8420 - from=\n'],
  ['another port is refused', PLAIN, '--tls none --port 9000', '--port is now 8420'],
  ['a name without --tls is refused with the way to do it', PLAIN, '--host steward.example.lan', 'add --tls local'],
  ['to a certificate', PLAIN, '--tls local --host steward.example.lan', 'RESULT local steward.example.lan 443 192.0.2.0/24 from=localhost 8420\n'],
  ['back to http://localhost', WITH, '--tls none', 'RESULT none localhost 8420 - from=steward.example.lan 443\n'],
  ['a changed file is not written again', PLAIN, '--tls local --host steward.example.lan', 'rp_id = "steward.example.lan"\norigin = "https://steward.example.lan"\n\n[network]\nlan_cidrs = ["192.0.2.0/24"]\n\ninstall: nothing was changed', { edited: true }],
  ['a new certificate for the same name is no change of address', WITH, '--tls local', 'RESULT local steward.example.lan 443 192.0.2.0/24 from=\n'],
];
for (const [name, lines, script, want, how] of AGAIN) { const out = finished(lines, script, how); ok(out.includes(want), `finished install: ${name}`, out.slice(-300)); }

// ---- which distribution (#1027): the real os-release of every system the installer was run on ----
const detect = (file) => call(`detect_os '${file}'; echo "FAMILY=$FAMILY WARN=\${#WARNINGS[@]}"`).out;
const REAL = {
  debian: ['debian12', 'debian13', 'ubuntu2204', 'ubuntu2404', 'mint'],
  redhat: ['fedora44', 'rocky9', 'rocky10', 'alma9'],
  arch: ['arch', 'cachyos'],
  suse: ['leap156', 'leap160', 'tumbleweed'],
};
const fixtures = path.join(ROOT, 'bin', 'fixtures', 'os-release');
ok(Object.values(REAL).flat().sort().join() === fs.readdirSync(fixtures).sort().join(), 'every os-release fixture is in the table', fs.readdirSync(fixtures).join());
for (const [family, names] of Object.entries(REAL)) {
  for (const name of names) { const out = detect(path.join(fixtures, name)); ok(out.includes(`FAMILY=${family} WARN=0`), `detected: ${name} is ${family}`, out.slice(-200)); }
}
// Not at hand as a real file: only the lines that decide. A string instead of a family = the message that refuses it.
/** @type {Array<[string, string, string]>} */
const MADE = [
  ['ID=raspbian-like\nID_LIKE=debian\nVERSION_CODENAME=bookworm', 'debian', 'a derivative of Debian 12'],
  ['ID=linuxmint\nID_LIKE=debian\nVERSION_ID=6\nDEBIAN_CODENAME=bookworm', 'debian', 'LMDE goes by its base, not by its own number'],
  ['ID=pop\nID_LIKE="ubuntu debian"\nVERSION_ID=22.04\nUBUNTU_CODENAME=jammy', 'debian', 'Pop!_OS'],
  ['ID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_ID=20.3\nUBUNTU_CODENAME=focal', 'is based on Ubuntu focal', 'a derivative of an old Ubuntu'],
  ['ID=other\nID_LIKE=debian\nVERSION_CODENAME=bullseye', 'is based on Debian bullseye', 'a derivative of an old Debian'],
  ['ID=debian\nVERSION_ID=11', 'Debian 12 or newer', 'Debian 11'],
  ['ID=ubuntu\nID_LIKE=debian\nVERSION_ID=20.04', 'Ubuntu 22.04 or newer', 'Ubuntu 20.04'],
  ['ID="rhel"\nID_LIKE="fedora"\nVERSION_ID="9.5"', 'redhat', 'RHEL 9'],
  ['ID="centos"\nID_LIKE="rhel fedora"\nVERSION_ID="8"', 'version 9 or newer', 'CentOS 8'],
  ['ID=nobara\nID_LIKE=fedora\nVERSION_ID=43', 'redhat', 'Nobara'],
  ['ID=fedora\nVERSION_ID=39', 'Fedora 41 or newer', 'Fedora 39'],
  ['ID=manjaro\nID_LIKE=arch', 'arch', 'Manjaro'],
  ['ID=endeavouros\nID_LIKE=arch', 'arch', 'EndeavourOS'],
  ['ID="opensuse-leap"\nID_LIKE="suse opensuse"\nVERSION_ID="15.4"', '15.6 or newer', 'openSUSE Leap 15.4'],
  ['ID="opensuse-microos"\nID_LIKE="suse opensuse"\nVERSION_ID="20261101"', 'read-only', 'a read-only openSUSE'],
  ['ID=alpine\nVERSION_ID=3.21', 'not supported (alpine)', 'Alpine'],
  ['ID=nixos\nVERSION_ID=26.05', 'not supported (nixos)', 'NixOS'],
  ['PRETTY_NAME="Nothing"', 'not supported (unknown)', 'a file without ID'],
];
for (const [content, want, name] of MADE) {
  fs.writeFileSync(at('os-release'), `${content}\n`);
  const out = detect(at('os-release')), family = ['debian', 'redhat', 'arch', 'suse'].includes(want);
  ok(family ? out.includes(`FAMILY=${want} `) : out.includes(want) && !out.includes('FAMILY='), `detected: ${name}`, out.slice(-200));
}
// An unknown system is refused by the installer as a whole, before anything is asked or changed.
fs.writeFileSync(at('os-release'), 'ID=alpine\n');
const unknown = call(`OS_RELEASE='${at('os-release')}'; YES=1 DRY=1; preflight; echo WENT-ON`);
ok(unknown.code === 1 && unknown.out.includes('manual install') && !unknown.out.includes('WENT-ON'), 'an unknown distribution stops in the checks', unknown.out.slice(-200));

// ---- packages per family ----
const names = (family, tls = 'local') => call(`FAMILY=${family} TERMINAL=yes TLS=${tls}; package_names | tr '\\n' ' '`).out.trim().split(' ');
for (const family of Object.keys(REAL)) {
  const list = names(family, 'certbot');
  ok(['curl', 'openssl', 'sudo', 'tar', 'tmux', 'certbot'].every((p) => list.includes(p)), `${family}: package list`, list.join(' '));
  ok(family === 'debian' || list.includes('diffutils'), `${family}: cmp for steward-lever`);
}
ok(names('suse', 'certbot').includes('certbot-systemd-timer') && !names('suse').includes('certbot-systemd-timer'), 'openSUSE: the renewal timer of certbot is a package of its own');
const arch = call(`FAMILY=arch; logged() { echo "$@"; }; package_install git`).out;
ok(arch.includes('pacman -Syu ') && !/pacman -S[y] /.test(arch), 'Arch: never a partial upgrade', arch);
const present = call(`FAMILY=suse; rpm() { return 1; }; package_installed diffutils && package_installed findutils && echo THERE`).out;
ok(present.includes('THERE'), 'a program that is there under another package is not installed again', present);
const timer = call(`systemctl() { [ "$1 $3" != "list-unit-files certbot-renew.timer" ] || echo "certbot-renew.timer disabled"; }; certbot_timer`).out.trim();
ok(timer === 'certbot-renew.timer', 'the renewal timer is found under its Fedora and Arch name', timer);

// ---- EPEL is asked first ----
const epel = (before) => call(`FAMILY=redhat TLS=certbot; package_installed() { false; }; dnf() { false; }; ${before} ask_epel; echo "EPEL=$EPEL"`);
ok(epel('YES=1;').out.includes('add --epel') && !epel('YES=1;').out.includes('EPEL=yes'), 'unattended without --epel: refused');
ok(epel('YES=1 EPEL=yes;').out.includes('EPEL=yes') && epel('YES=1 DRY=1;').out.includes('EPEL=yes'), 'with --epel, or in a dry run: in the plan');
ok(epel('confirm() { false; };').out.includes('nothing was changed') && epel('confirm() { true; };').out.includes('EPEL=yes'), 'asked in the interactive installer');
ok(call('FAMILY=redhat TLS=certbot; package_installed() { false; }; dnf() { true; }; EPEL=yes; ask_epel; echo "EPEL=$EPEL."').out.includes('EPEL=.'), 'not asked where certbot is in the enabled repositories');

// ---- firewalld ----
// ---- Claude Code: the user installs it, the script only shows the command ----
{
  const code = text.split('\n').filter((l) => !/^\s*#/.test(l)), at1 = code.filter((l) => l.includes('claude.ai/install.sh'));
  ok(at1.length === 1 && /^claude_command\(\) \{ echo /.test(at1[0]), 'the script only prints the command that installs Claude Code', at1.join(' | '));
  const home = at('claude-home'), bin = path.join(home, '.local/bin/claude');
  const flow = (pre) => call(`SU=steward SU_HOME='${home}'; ${pre} claude_code; echo "missing=[$NO_CLAUDE]"; as_steward() { echo "ran $*" >&9; return 1; }; sign_in 9>&1; echo "signin=[$SIGN_IN]"`).out;
  let o = flow('YES=1;');
  ok(o.includes('missing=[1]') && o.includes('signin=[1]') && !o.includes('ran '), 'with --yes: nothing is run, both steps are left to do', o.trim());
  o = call(`SU=steward SU_HOME='${home}' NO_CLAUDE=1 SIGN_IN=1 TLS=none HOST=localhost; main_address() { echo 192.0.2.5; }; only_here() { true; }; to_do`).out;
  ok(/1\. Install Claude Code[^\n]*own terms/.test(o) && o.includes("sudo -iu steward bash -c 'curl -fsSL https://claude.ai/install.sh | bash'") && /2\. Sign in to Claude/.test(o), 'the closing list has the command, then the sign-in', o.trim());
  fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
  o = flow('YES=1;');
  ok(o.includes('missing=[]') && o.includes('ran '), 'Claude Code that is there already is used', o.trim());
}
const fw = call('PORT=443 TLS=certbot LAN=192.0.2.0/24,198.51.100.0/24; firewalld_commands').out;
ok((fw.match(/--add-rich-rule/g) ?? []).length === 2 && fw.includes('source address="198.51.100.0/24" port port="443"') && fw.includes('--add-service=http') && fw.trim().endsWith('--reload'), 'firewalld: a rule per network, http for certbot', fw);

// ---- what it installs exists ----
const named = [...text.matchAll(/\$SRC\/(deploy\/[\w./-]*\w)/g)].map((m) => m[1]);
ok(named.length > 8 && named.every((f) => fs.existsSync(path.join(ROOT, f))), 'every deploy file the installer names exists', named.filter((f) => !fs.existsSync(path.join(ROOT, f))).join(' '));

// ---- certificates (install without root: owner options dropped by a fake first in PATH) ----
if (run('openssl', ['version']).code !== 0) ok(true, 'certificates: not run, no openssl');
else {
  fs.mkdirSync(at('fake'));
  fs.writeFileSync(at('fake', 'install'), '#!/bin/bash\na=(); while [ $# -gt 0 ]; do case $1 in -o|-g) shift ;; *) a+=("$1") ;; esac; shift; done\nexec /usr/bin/install "${a[@]}"\n', { mode: 0o755 });
  fs.writeFileSync(at('fake', 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const HOST = 'steward.example.lan', tls = at('tls');
  const cert = (...a) => run('bash', [CERT, ...a], { STEWARD_TLS_DIR: tls, PATH: `${at('fake')}:${process.env.PATH}` });
  const mode = (f) => (fs.statSync(path.join(tls, f)).mode & 0o777).toString(8);
  const full = path.join(tls, 'fullchain.pem'), key = path.join(tls, 'privkey.pem'), ca = path.join(tls, 'ca', 'ca.pem');
  ok(cert('local', HOST).code === 0 && run('openssl', ['verify', '-verify_hostname', HOST, '-CAfile', ca, full]).code === 0, 'the local authority signs a certificate for the host');
  ok(mode('privkey.pem') === '640' && mode('ca/ca.key') === '600' && mode('ca') === '700', 'keys are not readable for everyone');
  const x509 = (f) => run('openssl', ['x509', '-in', f, '-noout', '-text']).out;
  ok(/Name Constraints: critical\s+Permitted:\s+DNS:steward\.example\.lan/.test(x509(ca)), 'the authority is limited to that host');
  const before = fs.readFileSync(ca, 'utf8'), first = fs.readFileSync(full, 'utf8');
  ok(cert('local', HOST).code === 0 && fs.readFileSync(ca, 'utf8') === before && fs.readFileSync(full, 'utf8') !== first, 'signing again keeps the authority the devices trust');
  ok(cert('renew').code === 0 && cert('check', HOST).code === 0 && cert('check', 'other.example.lan').code === 1, 'renew leaves a fresh certificate; check looks at the host');
  fs.copyFileSync(full, at('c.pem')); run('openssl', ['genrsa', '-out', at('k.pem'), '2048']);
  const bad = cert('install', HOST, at('c.pem'), at('k.pem'));
  ok(bad.code === 1 && bad.out.includes('does not belong'), 'a key of another certificate is refused');
  ok(cert('install', HOST, at('c.pem'), key).code === 0, 'a matching pair is installed');
  ok(cert('install', '../x', at('c.pem'), key).code === 1 && cert('nonsense').code === 2, 'a strange host or command is refused');
}
done();
