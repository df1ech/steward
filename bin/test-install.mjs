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
  [['--tls', 'none'], 'local, certbot or files'], [['--tls', 'local', '--cert', '/x'], '--tls files'], [['--admin', '../x'], '--admin'],
  [['--purge'], 'only works with --uninstall'], [['--nonsense'], 'unknown option'],
];
for (const [args, why] of REFUSED) {
  const r = run('bash', [INSTALL, '--dry-run', ...args]);
  ok(r.code === 1 && r.out.includes(why), `refused: ${args.join(' ').replace(/\n/g, '\\n')}`, r.out.trim().slice(0, 120));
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
