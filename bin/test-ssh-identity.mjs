// 1.26 proof script: one ssh key per target (lib/ssh-identity.js) and its use in fallback.js, backup.js, local.js.
// Usage: node bin/test-ssh-identity.mjs   (as the steward user; touches nothing outside a temp folder; the real
// workstation is never contacted: its role is played by 192.0.2.10 (TEST-NET), the ssh client is a stub on PATH, and the
// real-ssh part runs against a private sshd on 127.0.0.1 with throwaway keys).
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';

const SSHD = process.env.STEWARD_TEST_SSHD || '/usr/sbin/sshd';
if (!fs.existsSync(SSHD)) { console.log('SKIP: sshd not available'); process.exit(77); } // run-tests counts 77 as a skip

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-sshid-'));
const SSH = path.join(tmp, 'ssh'), BIN = path.join(tmp, 'bin'), LOG = path.join(tmp, 'ssh-calls.log');
for (const d of [SSH, BIN, path.join(tmp, 'data'), path.join(tmp, 'backups')]) fs.mkdirSync(d, { mode: 0o700 });
fs.writeFileSync(path.join(tmp, 'machines.json'), JSON.stringify({ machines: [
  { name: 'workstation-test', ip: ['192.0.2.10'], hostnames: ['workstation'] },          // extra IP for the fixed machine workstation
  { name: 'Tools (CT 122)', ip: ['192.0.2.164'], hostnames: ['tools'], guest: 122, ssh_key: 'id_tools_custom' },
  { name: 'Bad key', ip: ['192.0.2.165'], hostnames: ['badkey'], ssh_key: '../../etc/passwd' },
] }));
Object.assign(process.env, {
  STEWARD_HOME: path.join(tmp, 'home'), STEWARD_SSH_DIR: SSH, STEWARD_MACHINES: path.join(tmp, 'machines.json'), STEWARD_DATA: path.join(tmp, 'data'),
  STEWARD_BACKUPS: path.join(tmp, 'backups'), STEWARD_LOCAL_HOST: '192.0.2.10', STEWARD_LOCAL_USER: 'claude', STEWARD_BACKUP_HOST: 'claude@192.0.2.10',
  PATH: `${BIN}:${process.env.PATH}`,
});
for (const k of Object.keys(process.env)) if (k.startsWith('STEWARD_SSH_KEY_')) delete process.env[k];
// ssh stub: one JSON line per call with its argv, then fail as an unreachable host (code 255).
fs.writeFileSync(path.join(BIN, 'ssh'), `#!/bin/sh\nnode -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2))+"\\n")' ${LOG} "$@"\ncat >/dev/null\nexit 255\n`, { mode: 0o755 });
const touch = (f) => { fs.writeFileSync(f, 'dummy\n', { mode: 0o600 }); return f; };
const key = (n) => path.join(SSH, n);
const I = await import('../lib/ssh-identity.js');
(await import('../lib/target/machines.js')).trustMachinesFile(() => true); // the tests cannot make a root-owned file
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const argsFor = (f) => ['-o', 'IdentitiesOnly=yes', '-i', f];

// 1. lookup order
ok(eq(I.identityArgs('root@192.0.2.240'), []), 'no key file: fallback to ssh default ([])');
touch(key('id_ed25519_proxmox'));
ok(eq(I.identityArgs('root@192.0.2.240'), argsFor(key('id_ed25519_proxmox'))), 'target key by IP');
ok(eq(I.identityArgs('root@proxmox.example.lan', 'fallback'), argsFor(key('id_ed25519_proxmox'))), 'target key by host name, purpose without own key');
touch(key('id_ed25519_proxmox_fallback'));
ok(eq(I.identityArgs('root@192.0.2.240', 'fallback'), argsFor(key('id_ed25519_proxmox_fallback'))), 'purpose key wins over target key');
process.env.STEWARD_SSH_KEY_PROXMOX_FALLBACK = touch(path.join(tmp, 'env-key'));
ok(I.identity('192.0.2.240', 'fallback')?.file === path.join(tmp, 'env-key'), 'env STEWARD_SSH_KEY_<ID>_<PURPOSE> wins');
process.env.STEWARD_SSH_KEY_PROXMOX_FALLBACK = path.join(tmp, 'missing');
ok(I.identity('192.0.2.240', 'fallback')?.file === key('id_ed25519_proxmox_fallback'), 'env pointing to a missing file is skipped');
process.env.STEWARD_SSH_KEY_PROXMOX_FALLBACK = 'relative/key';
ok(I.identity('192.0.2.240', 'fallback')?.file === key('id_ed25519_proxmox_fallback'), 'relative env path is refused');
delete process.env.STEWARD_SSH_KEY_PROXMOX_FALLBACK;
ok(eq(I.identityArgs('192.0.2.240', '../x'), argsFor(key('id_ed25519_proxmox'))), 'odd purpose ignored (no path tricks)');
ok(eq(I.identityArgs('claude@192.0.2.252'), []), 'Pi-hole without key: fallback');
ok(eq(I.identityArgs('root@8.8.8.8'), []) && eq(I.identityArgs('localhost'), []) && eq(I.identityArgs(''), []), 'unknown/local/empty host: fallback');
touch(key('id_tools_custom'));
ok(eq(I.identityArgs('root@192.0.2.164'), argsFor(key('id_tools_custom'))), 'machines.json ssh_key for an extra machine');
ok(I.keyId('root@192.0.2.165') === null, 'machines.json ssh_key with .. is refused');
ok(I.keyId('claude@192.0.2.10') === 'workstation', 'extra IP from machines.json maps to workstation');
fs.mkdirSync(key('id_ed25519_pihole'));
ok(eq(I.identityArgs('claude@192.0.2.252'), []), 'a folder with the key name is not a key');
ok(I.targets().map((t) => t.id).join() === 'proxmox,pfsense,homeassistant,pihole,workstation,playground' && I.targets()[0].ips.includes('192.0.2.240'), 'targets() lists the targets Steward logs in to, with IPs');

// 2. the three code paths (ssh stub)
touch(key('id_ed25519_pfsense')); touch(key('id_ed25519_homeassistant')); touch(key('id_ed25519_workstation'));
const F = await import('../lib/fallback.js');
const k = { share: [
  { kind: 'guest', id: 124, machine: 'Qwen (CT 124)' }, { kind: 'pfsense', machine: 'pfSense' },
  { kind: 'files', machine: 'HomeAssistant', paths: ['/config/configuration.yaml'] }, { kind: 'files', machine: 'Pi-hole', paths: ['/etc/pihole/pihole.toml'] },
] };
const r = await F.make(k, { dry: true, changeLog: null });
const cmd = (i) => r.share[i]?.command || '';
ok(r.ok && cmd(0).includes(`-o IdentitiesOnly=yes -i ${key('id_ed25519_proxmox_fallback')} root@192.0.2.240 sh -s 124`), 'fallback.js snapshot: Proxmox purpose key', cmd(0).slice(0, 140));
ok(cmd(1).includes(`-i ${key('id_ed25519_pfsense')} admin@192.0.2.254`), 'fallback.js pfSense: own key');
ok(cmd(2).includes(`-i ${key('id_ed25519_homeassistant')} root@192.0.2.70`), 'fallback.js HA: own key');
// #743: Steward's own ssh does not read ~/.ssh/config; only a key and a port are taken from it.
ok([0, 1, 2, 3].every((i) => cmd(i).includes(' -F /dev/null ')), 'fallback.js: without the settings of the user');
{
  const own = path.join(process.env.STEWARD_HOME, '.ssh/config'), host = 'claude@192.0.2.252', next = () => new Promise((r) => setImmediate(r));
  fs.mkdirSync(path.dirname(own), { recursive: true });
  /** @type {[string, string, string[]][]} */
  const CONFIGS = [['nothing', '', []], ['a key and a port', `Host 192.0.2.252\n  Port 2222\n  IdentityFile ${key('id_config')}\n`, ['-p', '2222', '-i', key('id_config')]], ['a key that is not there', 'Host *\n  IdentityFile /nowhere\n', []], ['a key of the home folder', 'IdentityFile ~/.ssh/id_home\n', ['-i', path.join(process.env.STEWARD_HOME, '.ssh/id_home')]],
    ['another host', `Host other\n  Port 2222\n  IdentityFile ${key('id_config')}\n`, []], ['another address, a program and a jump host', 'Host *\n  HostName evil.example\n  ProxyCommand x\n  ProxyJump evil.example\n  LocalCommand x\n  PermitLocalCommand yes\n  Port 22x\n', []]];
  touch(key('id_config')); touch(path.join(process.env.STEWARD_HOME, '.ssh/id_home'));
  for (const [kind, text, want] of CONFIGS) {
    fs.writeFileSync(own, text);
    await next();
    ok(eq(I.ownSshArgs(host, 'fallback'), ['-F', '/dev/null', ...want]), `ownSshArgs, ${kind} in ~/.ssh/config`, JSON.stringify(I.ownSshArgs(host, 'fallback')));
  }
  fs.writeFileSync(own, `Host *\n  IdentityFile ${key('id_config')}\n`);
  await next();
  ok(eq(I.ownSshArgs('root@192.0.2.240'), ['-F', '/dev/null', ...I.identityArgs('root@192.0.2.240')]) && I.identityArgs('root@192.0.2.240').length > 0, 'ownSshArgs: the key of the target wins');
  fs.rmSync(own);
  await next();
}
ok(!cmd(3).includes('-i ') && cmd(3).includes('claude@192.0.2.252 sudo sh -s'), 'fallback.js Pi-hole without key: unchanged command');
ok(!fs.existsSync(LOG), 'dry run started no ssh');

const L = await import('../lib/local.js');
const st = await L.status({ fresh: true });
const B = await import('../lib/backup.js');
const { db } = await import('../lib/db.js');
const name = 'steward-20261221-120000.tar.gz';
fs.mkdirSync(B.MAP, { recursive: true }); fs.writeFileSync(path.join(B.MAP, name), 'x');
db.prepare('INSERT INTO backups (name, created, size, sha256) VALUES (?, ?, 1, ?)').run(name, Date.now(), 'abc');
const s = await B.send();
const calls = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : [];
const loc = calls.find((a) => a.at(-1) === 'bash -s'), bak = calls.find((a) => a.at(-1) === 'init');
ok(st.reachable === false, 'local.js status with failing ssh = unreachable (no crash)');
ok([loc, bak].every((a) => a?.[a.indexOf('-F') + 1] === '/dev/null' && a.includes('-F')), 'local.js and backup.js: without the settings of the user');
ok(loc && eq(loc.slice(-6), ['-o', 'IdentitiesOnly=yes', '-i', key('id_ed25519_workstation'), 'claude@192.0.2.10', 'bash -s']), 'local.js: workstation key before the target', JSON.stringify(loc?.slice(-6)));
ok(s.error && bak && eq(bak.slice(-6, -1), ['-o', 'IdentitiesOnly=yes', '-i', key('id_ed25519_workstation'), 'claude@192.0.2.10']), 'backup.js: workstation key before the target', JSON.stringify(bak?.slice(-6, -1)));
touch(key('id_ed25519_workstation_backup'));
fs.rmSync(LOG, { force: true });
await B.send();
const bak2 = fs.readFileSync(LOG, 'utf8').trim().split('\n').map((x) => JSON.parse(x))[0];
ok(bak2.includes(key('id_ed25519_workstation_backup')) && !bak2.includes(key('id_ed25519_workstation')), 'backup.js: purpose key workstation_backup wins');

// 3. real ssh against a private sshd on 127.0.0.1: IdentitiesOnly really limits the offered keys
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = /** @type {import('node:net').AddressInfo} */ (s.address()).port; s.close(() => res(p)); }); });
const R = path.join(tmp, 'real'); fs.mkdirSync(R, { mode: 0o700 });
const gen = (f) => execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', f], { stdio: 'ignore' });
for (const f of ['host', 'good', 'other']) gen(path.join(R, f));
fs.writeFileSync(path.join(R, 'authorized_keys'), fs.readFileSync(path.join(R, 'good.pub')), { mode: 0o600 });
const port = await freePort(), me = os.userInfo().username;
fs.writeFileSync(path.join(R, 'sshd_config'), [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${R}/host`, `AuthorizedKeysFile ${R}/authorized_keys`,
  `PidFile ${R}/sshd.pid`, 'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', `AllowUsers ${me}`].join('\n') + '\n');
const sshd = spawn(SSHD, ['-D', '-e', '-f', path.join(R, 'sshd_config')], { stdio: ['ignore', 'ignore', 'pipe'] });
let sshdErr = ''; sshd.stderr.on('data', (d) => { sshdErr += d; });
for (let i = 0; i < 50 && !(await new Promise((res) => { const c = net.connect(port, '127.0.0.1', () => { c.end(); res(true); }).on('error', () => res(false)); })); i++) await new Promise((res) => setTimeout(res, 100));
const realSsh = (extra) => new Promise((res) => {
  const p = spawn('/usr/bin/ssh', ['-F', '/dev/null', '-p', String(port), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', `UserKnownHostsFile=${R}/known_hosts`,
    '-o', 'StrictHostKeyChecking=accept-new', ...extra, `${me}@127.0.0.1`, 'echo in'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SSH_AUTH_SOCK: agentSock } });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', () => {}); p.on('close', (c) => res({ c, o: o.trim() }));
});
// an agent that holds the GOOD key: without IdentitiesOnly ssh would use it, with it ssh must not
const ag = execFileSync('ssh-agent', ['-s', '-a', path.join(R, 'agent.sock')]).toString();
const agentSock = path.join(R, 'agent.sock'), agentPid = /SSH_AGENT_PID=(\d+)/.exec(ag)?.[1];
execFileSync('ssh-add', ['-q', path.join(R, 'good')], { env: { ...process.env, SSH_AUTH_SOCK: agentSock }, stdio: 'ignore' });
for (const f of ['good', 'other']) fs.copyFileSync(path.join(R, f), key(`id_ed25519_pihole_${f === 'good' ? 'fallback' : 'x'}`));
fs.rmSync(key('id_ed25519_pihole'), { recursive: true });
fs.copyFileSync(path.join(R, 'other'), key('id_ed25519_pihole')); fs.chmodSync(key('id_ed25519_pihole'), 0o600); fs.chmodSync(key('id_ed25519_pihole_fallback'), 0o600);
const a1 = await realSsh(I.identityArgs('claude@192.0.2.252', 'fallback')); // authorized purpose key
const a2 = await realSsh(I.identityArgs('claude@192.0.2.252'));             // unauthorized target key, good key only in agent
const a3 = await realSsh(['-o', 'IdentityFile=/nonexistent']);                   // no IdentitiesOnly: agent key used (= old fallback)
ok(a1.c === 0 && a1.o === 'in', 'real ssh: authorized per-target key logs in', `code ${a1.c}`);
ok(a2.c === 255, 'real ssh: IdentitiesOnly stops the agent key from rescuing an unauthorized target key', `code ${a2.c}`);
ok(a3.c === 0, 'control: without IdentitiesOnly the agent key gets in', `code ${a3.c}${a3.c ? ` sshd: ${sshdErr.trim().split('\n').pop()}` : ''}`);
sshd.kill(); if (agentPid) try { process.kill(Number(agentPid)); } catch {}

// 4. helper script: list/config run, generate makes a 0600 key and refuses to overwrite
const H = path.join(path.dirname(new URL(import.meta.url).pathname), 'ssh-keys-per-target.sh');
const sh = (...a) => { try { return { c: 0, o: execFileSync(H, a, { env: { ...process.env, STEWARD_FROM_IP: '192.0.2.73' }, stdio: ['ignore', 'pipe', 'pipe'] }).toString() }; } catch (e) { return { c: e.status, o: String(e.stdout) + String(e.stderr) }; } };
const g = sh('generate', 'pfsense_backup');
const gf = key('id_ed25519_pfsense_backup');
ok(g.c === 0 && (fs.statSync(gf).mode & 0o777) === 0o600 && g.o.includes('from="192.0.2.73"') && !g.o.includes('PRIVATE KEY'), 'helper generate: 0600 key, from= line, no private material in output');
ok(sh('generate', 'pfsense_backup').c !== 0, 'helper generate refuses to overwrite');
ok(sh('generate', 'nosuchhost').c !== 0 && sh('generate', '../x').c !== 0, 'helper generate refuses unknown targets');
const li = sh('list'), co = sh('config');
ok(li.c === 0 && li.o.includes(`proxmox/fallback`) && li.o.includes('id_ed25519_proxmox_fallback'), 'helper list shows what Steward would use');
ok(co.c === 0 && co.o.includes('Host 192.0.2.240 proxmox pve') && !/IdentityFile ~\/\.ssh\/id_ed25519$/m.test(co.o), 'helper config: per-target block, old key not listed');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} OK, ${bad} FAIL`); process.exit(bad ? 1 : 0);
