// The extra list of machines (lib/target/machines.js) only counts when nobody but root can change it (#357): otherwise
// one local write would let any address pass for a machine that has a rule. And deploy/helpers/steward-machines, which
// makes that list as root: guests from Proxmox, extra machines from its config, nothing written when a source fails.
// Usage: node bin/test-machines-file.mjs   (temporary folders, a fake ssh; no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('machines-file');
const { ok, done } = counter();
const LIST = path.join(tmp, 'etc', 'machines.json');
process.env.STEWARD_MACHINES = LIST;
process.env.STEWARD_RDNS = 'false';
fs.mkdirSync(path.dirname(LIST));
const entry = (name, ip, more = {}) => ({ name, ip: [ip], hostnames: [name.toLowerCase().replace(/\W.*/, '')], ...more });
// What an agent could write: its own address as an extra address of a machine with a rule, and a machine of its own.
fs.writeFileSync(LIST, JSON.stringify({ machines: [{ guest: 124, ip: ['203.0.113.66'] }, entry('Evil', '203.0.113.67')] }));
const m = await import('../lib/target/machines.js');
const t = await import('../lib/target.js');
const { config } = await import('../lib/config.js');
const { loadConfig } = await import('../lib/config.js');
const label = (host) => t.targetMachine('Bash', { command: `ssh root@${host} id` });

ok(m.machinesState().state === 'untrusted' && t.isUncertain(label('203.0.113.66')) && t.isUncertain(label('203.0.113.67')) && !t.machineValid('Evil'), 'a list of the user itself is ignored', `${label('203.0.113.66')} | ${label('203.0.113.67')}`);
ok(label('192.0.2.240') === 'Proxmox-host', 'the machines of targets.toml still count');
m.trustMachinesFile(() => true);
ok(m.machinesState().state === 'ok' && label('203.0.113.67') === 'Evil', 'the same list counts once only root can change it');
fs.writeFileSync(LIST, '{"machines": 3}');
ok(m.machinesState().state === 'broken' && !t.machineValid('Evil'), 'a broken list counts as none');
fs.writeFileSync(LIST, JSON.stringify({ machines: [entry('Box', '203.0.113.70')] }));
fs.writeFileSync(path.join(tmp, 'machines.json'), JSON.stringify({ machines: [entry('Box', '203.0.113.70'), entry('New box', '203.0.113.71'), { name: 'x\u0000y', ip: ['203.0.113.72'] }, null] }));
const st = m.machinesState();
ok(st.state === 'ok' && st.proposed.join() === 'New box' && !t.machineValid('New box'), 'the list at the old place is only a proposal: named, not used', JSON.stringify(st.proposed));
// "ca" is under the 3 characters that buildTable takes over; its address is known, so the machine is not new.
fs.writeFileSync(path.join(tmp, 'machines.json'), JSON.stringify({ machines: [{ name: 'ca', ip: ['203.0.113.70'], hostnames: ['ca'] }, entry('New box', '203.0.113.71')] }));
ok(m.machinesState().proposed.join() === 'New box', 'a known machine with a host name of 2 characters is not a proposal', JSON.stringify(m.machinesState().proposed));
ok(loadConfig({ dir: '/etc/x', env: {} }).config.paths.machines_json === '/etc/x/machines.json', 'by default the list is in the config folder', config.paths.machines_json);

// ---- the helper ----
const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy', 'helpers', 'steward-machines');
const python = spawnSync('python3', ['-c', 'import tomllib'], { encoding: 'utf8' });
if (python.status !== 0) { console.log('SKIP the helper: no python3 with tomllib'); done(); }
const BIN = path.join(tmp, 'bin'), OUT = path.join(tmp, 'out.json'), CONF = path.join(tmp, 'machines.toml');
fs.mkdirSync(BIN);
const fakeSsh = (body) => fs.writeFileSync(path.join(BIN, 'ssh'), `#!/bin/sh\necho "$@" > ${tmp}/ssh-args\n${body}\n`, { mode: 0o755 });
const GUESTS = `cat <<'X'
/etc/pve/nodes/pve/lxc/122.conf: hostname: tools.example.lan
/etc/pve/nodes/pve/lxc/122.conf: net0: name=eth0,bridge=vmbr0,gw=192.0.2.1,hwaddr=BC:24:11:00:00:01,ip=192.0.2.164/24,type=veth
/etc/pve/nodes/pve/lxc/122.conf: net1: name=eth1,bridge=vmbr1,hwaddr=BC:24:11:00:00:02,ip=dhcp,type=veth
/etc/pve/nodes/pve/qemu-server/101.conf: name: Resolver
/etc/pve/nodes/pve/qemu-server/101.conf: net0: virtio=BC:24:11:00:00:03,bridge=vmbr0
X`;
const run = (...args) => spawnSync(HELPER, ['--config', CONF, '--output', OUT, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${BIN}:${process.env.PATH}` } });
const machines = () => JSON.parse(fs.readFileSync(OUT, 'utf8')).machines;
fakeSsh(GUESTS);
fs.writeFileSync(CONF, `[proxmox]\nssh = "root@192.0.2.240"\n[[machine]]\nguest = 101\nip = ["192.0.2.252"]\nhostnames = ["pihole"]\n[[machine]]\nname = "nas"\nip = ["192.0.2.10", "not an address"]\nhostnames = ["NAS"]\nssh_key = "id_nas"\n`);
let r = run('--dry-run');
ok(r.status === 0 && JSON.parse(r.stdout).machines.length === 3 && !fs.existsSync(OUT), 'dry run prints the list and writes nothing', r.stderr);
r = run();
ok(r.status === 0 && JSON.stringify(machines().map((x) => [x.name, x.ip, x.hostnames, x.guest ?? null])) === JSON.stringify([
  ['Resolver (VM 101)', ['192.0.2.252'], ['resolver', 'pihole'], 101], ['tools.example.lan (CT 122)', ['192.0.2.164'], ['tools'], 122], ['nas', ['192.0.2.10'], ['nas'], null]]),
'guests with name, number and fixed address; an entry with a guest number adds to it', JSON.stringify(machines()));
ok(machines()[2].ssh_key === 'id_nas' && /not an address/.test(r.stderr) && (fs.statSync(OUT).mode & 0o777) === 0o644, 'ssh_key goes along, a bad address is left out and named, mode 0644');
ok(/BatchMode=yes/.test(fs.readFileSync(`${tmp}/ssh-args`, 'utf8')) && /StrictHostKeyChecking=yes/.test(fs.readFileSync(`${tmp}/ssh-args`, 'utf8')), 'ssh never asks and never accepts a new host key');
ok(/unchanged/.test(run().stdout), 'the same list is not written again');
const before = fs.readFileSync(OUT, 'utf8');
for (const [body, why] of [['exit 255', 'an unreachable host'], ['exit 0', 'an empty answer']]) {
  fakeSsh(body);
  r = run();
  ok(r.status === 1 && fs.readFileSync(OUT, 'utf8') === before, `${why}: error, the old list stays`, r.stderr.trim());
}
fakeSsh(GUESTS);
for (const [text, why] of [['[proxmox]\nssh = "-oProxyCommand=x"\n', 'an option as host'],
  ['[[machine]]\nip = ["192.0.2.5"]\n', 'a machine without a name'], ['[[machine]]\nname = "a"\nuser = "x"\n', 'an unknown key'], ['not toml', 'a broken config']]) {
  fs.writeFileSync(CONF, text);
  r = run();
  ok(r.status === 1 && fs.readFileSync(OUT, 'utf8') === before && !/Traceback/.test(r.stderr), `refused: ${why}`, r.stderr.trim());
}
// One odd entry costs only itself: the rest of the list is written, and what is left out is named (#724).
const toml = (list) => list.map(([name, ip = [], hostnames = []]) => `[[machine]]\nname = ${JSON.stringify(name)}\nip = ${JSON.stringify(ip)}\nhostnames = ${JSON.stringify(hostnames)}\n`).join('');
const good = ['good', ['192.0.2.1'], ['good']];
const long = 'windows-server-2025-build-agent1 (VM 130)';
for (const [what, list, expect, named] of /** @type {[string, any[][], string, RegExp][]} */ ([
  ['a name of over 40 characters', [good, [long, ['192.0.2.30']]], 'good:192.0.2.1:good', /not a usable machine name: 'windows-server/],
  ['a name with a slash', [good, ['a/b', ['192.0.2.30']]], 'good:192.0.2.1:good', /not a usable machine name: 'a\/b'/],
  ['an empty name after a space', [[' x', ['192.0.2.30']], good], 'good:192.0.2.1:good', /not a usable machine name/],
  ['a clone with the same host name', [good, ['dns', ['192.0.2.10'], ['dns']], ['dns2', ['192.0.2.11'], ['dns']]], 'good:192.0.2.1:good dns:192.0.2.10: dns2:192.0.2.11:', /hostnames 'dns' left out, belongs to dns and dns2/],
  ['a stopped guest with the same address', [good, ['dns', ['192.0.2.5'], ['dns']], ['old', ['192.0.2.5'], ['old']]], 'good:192.0.2.1:good dns::dns old::old', /ip '192\.0\.2\.5' left out, belongs to dns and old/],
  ['three with one address', [good, ['a', ['192.0.2.5']], ['b', ['192.0.2.5']], ['c', ['192.0.2.5']]], 'good:192.0.2.1:good a:: b:: c::', /belongs to a and b and c/],
  ['two with one name and address', [good, ['twin', ['192.0.2.5']], ['twin', ['192.0.2.5']]], 'good:192.0.2.1:good twin:: twin::', /belongs to twin and twin/],
  ['an address that a left-out machine also claims', [good, ['a', ['192.0.2.5']], [long, ['192.0.2.5']]], 'good:192.0.2.1:good a::', /belongs to a and windows/],
  ['the same address twice in one machine', [['a', ['192.0.2.5', '192.0.2.5'], ['A', 'a']]], 'a:192.0.2.5:a', /^$/],
  ['a host name and an address that are none', [['a', ['999.0.0.1'], ['a b']], good], 'a:: good:192.0.2.1:good', /a: ip '999\.0\.0\.1' left out/],
])) {
  fs.writeFileSync(CONF, toml(list));
  r = run();
  const got = r.status === 0 ? machines().map((x) => `${x.name}:${(x.ip ?? []).join()}:${(x.hostnames ?? []).join()}`).join(' ') : `exit ${r.status}`;
  ok(got === expect && named.test(r.stderr.trim()), `left out on its own: ${what}`, `${got} | ${r.stderr.trim().slice(0, 160)}`);
}
fs.writeFileSync(CONF, '[[machine]]\nname = "nas"\nip = ["192.0.2.10"]\n');
ok(run().status === 0 && machines().length === 1, 'without [proxmox] only the machines of the config');
ok(run('--config', path.join(tmp, 'none.toml')).status === 1, 'no config: error');
done();
