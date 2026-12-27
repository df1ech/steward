// Test for lib/target.js: the target machine and the read-only checks of tool calls, on the fixture config.
// Usage: node bin/test-target.mjs   (touches nothing outside a temp folder; no network: reverse DNS is off)
import './fixtures/env.mjs';

process.env.STEWARD_RDNS = 'false';
// machines.json with names that look like the labels Steward makes itself: only the plain one may become a machine.
const LABEL_LIKE = ['unknown', 'local', 'internet', 'network', 'outbound (x)', 'outbound (target not visible)', 'box (not in list)',
  'MCP server x', 'mcp-server x', 'nested too deep (cannot follow)', 'cannot parse (unclosed quote)', 'command via env -S', 'onbekend', 'lokaal'];
const { existsSync, writeFileSync } = await import('node:fs');
const { join } = await import('node:path');
process.env.STEWARD_MACHINES = join(process.env.STEWARD_DATA, 'machines.json');
writeFileSync(process.env.STEWARD_MACHINES, JSON.stringify({ machines: [
  ...LABEL_LIKE.map((name, i) => ({ name, ip: [`203.0.113.${10 + i}`], hostnames: [`labellike${i}`] })),
  { name: 'Plain box', ip: ['203.0.113.99'], hostnames: ['plainbox'] },
] }));
const t = await import('../lib/target.js');
const machines = await import('../lib/target/machines.js');
machines.trustMachinesFile(() => true); // the tests cannot make a root-owned file
const { looksLikeLabel } = await import('../lib/target/label-words.js');

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// An installed tool of the site goes to its argument only; on a machine without it (staging) nothing says that, so this
// machine is named as well.
const tool = (name, goes) => (existsSync(`/usr/local/bin/${name}`) ? goes : `lokaal (CT 116) + ${goes}`);
// [command, target machine, onlyRead, onlyReadOnMachine]
/** @type {[string, string, boolean, boolean][]} */
const BASH = [
  ["ls -la /tmp","lokaal (CT 116)",true,true],
  ["ssh root@192.0.2.240 uptime","Proxmox-host",false,true],
  ["ssh pve \"pct exec 113 -- ls\"","Proxmox-host + HomeAssistant",false,false],
  ["pct exec 100 -- cat /etc/hosts","Proxmox-host + pfSense",false,false],
  ["qm guest exec 113 -- uptime","Proxmox-host + HomeAssistant",false,false],
  ["scp file.txt root@proxmox:/tmp/","Proxmox-host",false,false],
  ["rsync -a dir/ workstation:/backup/","workstation",false,false],
  ["curl -s https://example.com/x","internet: example.com",false,false],
  ["curl http://192.0.2.70:8123/api","HomeAssistant",false,false],
  ["curl --unix-socket /run/x.sock http://localhost/","lokaal (CT 116)",false,false],
  ["wget -O - http://192.0.2.99/file","internet: 192.0.2.99",false,false],
  ["nc -z 192.0.2.254 443","pfSense",false,false],
  ["socat - tcp:192.0.2.252:53","Pi-hole",false,false],
  ["ping 192.0.2.240","lokaal (CT 116)",true,true],
  ["grep 192.0.2.240 /etc/hosts","lokaal (CT 116)",true,true],
  ["bash -c \"ssh pve uptime\"","Proxmox-host",false,false],
  ["eval \"$CMD\"","command from $CMD",false,false],
  ["$CMD --flag","command from $CMD",false,false],
  ["H=pve; ssh $H ls","Proxmox-host",false,false],
  ["ssh -o ProxyCommand=\"nc %h %p\" host1","host1 (not in list) + ssh with own config/ProxyCommand",false,false],
  ["ssh -J pve root@192.0.2.70 ls","Proxmox-host + HomeAssistant",false,true],
  ["env -S \"ssh pve\"","command via env -S",false,false],
  ["python3 -c \"import socket\"","local → network via python3",false,false],
  ["python3 -c \"import requests; requests.get('https://api.example.com')\"","lokaal (CT 116) + internet: api.example.com",false,false],
  ["cat <<EOF | ssh pve bash\nuptime\nEOF","Proxmox-host",false,false],
  ["cat > /tmp/x.sh <<'EOF'\nssh 192.0.2.200 ls\nEOF\nbash /tmp/x.sh","lokaal (CT 116) + workstation",false,false],
  ["echo \"unclosed","lokaal (CT 116)",false,false],
  ["pfapi.sh GET /status","pfSense",true,true],
  ["tmux send -t pfsense-console x","pfSense",false,false],
  ["stty -F /dev/ttyUSB0 115200","pfSense",false,false],
  ["curl -k https://192.0.2.243:11443/","UniFi OS",false,false],
  ["find / -name x -exec ssh pve rm {} \\;","Proxmox-host",false,false],
  ["sudo -u root ssh pve ls","Proxmox-host",false,false],
  ["timeout 10 ssh 192.0.2.254 ls","pfSense",false,false],
  ["ssh nas ls","nas (not in list)",false,true],
  ["ssh ${HOST} ls","ssh to $HOST",false,false],
  ["sshpass -p x ssh pve ls","Proxmox-host",false,false],
  ["sshfs pve:/ /srv/x","lokaal (CT 116) + Proxmox-host",false,false],
  ["run-on ct:113 reboot",tool("run-on", "Proxmox-host + HomeAssistant"),false,false],
  ["brief vm:100",tool("brief", "Proxmox-host + pfSense"),false,false],
  ["run-on ct:999 uptime",tool("run-on", "Proxmox-host + ct:999 (not in list)"),false,false],
];
for (const [command, machine, read, readOnMachine] of BASH) {
  const got = [t.targetMachine('Bash', { command }), t.onlyRead('Bash', { command }), t.onlyReadOnMachine('Bash', { command })];
  const same = eq(got, [machine, read, readOnMachine]);
  ok(same, command.replace(/\n/g, ' ⏎ '), same ? '' : JSON.stringify(got));
}

ok(t.machineValid('pfSense') && !t.isUncertain('pfSense') && t.guestNumber('pfSense') === 100, 'fixed machine: valid, certain, guest number');
ok(!t.machineValid('foo') && t.isUncertain('foo') && t.isUncertain(''), 'unknown name and empty target are uncertain');
ok(t.machineValid('MCP-server x') && t.machineValid('internet'), 'MCP servers and internet are valid targets');
ok(t.isUncertain('Proxmox-host + nas (not in list)'), 'a label in a combined target makes it uncertain');
ok(eq([t.hostMachine('root@192.0.2.240'), t.hostMachine('localhost'), t.hostMachine('nope.example.org')], ['Proxmox-host', 'local', null]), 'host → machine');
ok(eq([t.targetMachine('WebFetch', {}), t.targetMachine('Read', {}), t.targetMachine('mcp__nope__x', {})], ['internet', 'lokaal (CT 116)', 'MCP-server nope']), 'non-Bash tools');
ok(eq(t.captionV('Bash', { command: 'ssh pve uptime' }), { s: 'run command on {m}: {o}', w: { m: 'Proxmox-host', o: 'ssh pve uptime' } }), 'captionV for Bash');
ok(t.caption('Read', { file_path: '/etc/hosts' }) === 'read file: /etc/hosts', 'caption for Read');
ok(t.targetName('internet: example.com + 192.0.2.99 (not in list)') === 'example.com, 192.0.2.99', 'targetName keeps only names');
ok(t.caption('Bash', { command: 'x', description: 'a'.repeat(200) }).endsWith('…'), 'long captions are shortened');
// #313: the caption names the command that runs; the description is the model's own text and only follows it.
const lied = t.caption('Bash', { command: 'rm -rf /srv/data', description: 'Show free disk space' });
ok(/: rm -rf \/srv\/data — Show free disk space$/.test(lied), 'the caption starts with the command, the description follows', lied);
ok(/: ls -l$/.test(t.caption('Bash', { command: 'ls -l' })), 'a command without a description: only the command', t.caption('Bash', { command: 'ls -l' }));

// Read-only only for bare names or programs in a system folder, never for a path someone may have filled.
const R = (command) => t.onlyRead('Bash', { command });
const RM = (command) => t.onlyReadOnMachine('Bash', { command });
for (const c of ['./cat /etc/hosts', '/tmp/x/ls', 'bin/grep x y', '../ls', '/usr/bin/../../tmp/x/cat a', 'ls | ./grep x', '~/cat x', '/home/u/ls', '/usr/bin/', '/usr//bin/cat x']) {
  ok(!R(c) && !RM(c), `not read-only: ${c}`);
}
for (const c of ['ssh pve ./grep x /etc/hosts', 'ssh pve /tmp/ls', 'ssh pve "ls; /tmp/cat x"']) ok(!RM(c), `not read-only via ssh: ${c}`);
for (const c of ['cat /etc/hosts', '/usr/local/bin/cat x', '/usr/bin/cat /etc/hosts', '/bin/ls -la', 'ls | /usr/bin/grep x', '/usr/sbin/ss -tln']) ok(R(c), `read-only: ${c}`);
ok(RM('ssh pve /usr/bin/uptime') && RM('ssh pve cat /etc/hosts'), 'read-only via ssh with a system path or a bare name');

// How texts name this machine: the container number, or the host name when there is none (never "CT 0").
const { selfPlace } = await import('../lib/target/machines.js');
const { hostname } = await import('node:os');
ok(selfPlace(116) === 'CT 116', 'selfPlace: a container is named by its number');
ok(selfPlace(0) === hostname() && selfPlace(null) === hostname(), 'selfPlace: no container number gives the host name', selfPlace(0));
const nl1 = (await import('node:fs')).readFileSync(new URL('../public/js/language-nl-1.js', import.meta.url), 'utf8');
ok(nl1.includes("'Memory {host}':") && nl1.includes("'Memory CT {ct}':"), 'both memory check names have a Dutch translation');

// A machines.json name that equals or looks like a label is refused (else that label would get the machine's rules).
machines.loadMachines();
const added = (name) => machines.table.machines.some((m) => m.name === name);
ok(added('Plain box'), 'a plain machines.json name becomes a machine');
for (const name of LABEL_LIKE) ok(!added(name) && looksLikeLabel(name), `machines.json name "${name}" is refused`);
ok(!looksLikeLabel('localhost-backup') && !looksLikeLabel('unifi') && !looksLikeLabel('Tools (CT 122)'), 'ordinary machine names do not look like labels');


// One label vocabulary: every label the analysis can make reduces to a name or to the unknown label, never stays raw.
const words = await import('../lib/target/label-words.js');
const SAMPLES = { internet: ['example.com'], notInList: ['nas, box +2'], more: [2], localNetwork: ['python3'], network: ['perl'],
  noTarget: ['ssh'], hiddenTarget: ['curl'], commandFrom: ['$CMD'], commandIn: ['awk'], script: ['x.sh'], to: ['ssh -J', '$HOST'], mcp: ['nope'], tool: ['NewTool'] };
ok(eq(Object.keys(SAMPLES).sort(), Object.keys(words.F).sort()), 'every label builder has a sample');
for (const [k, f] of Object.entries(words.F)) {
  const label = f(...SAMPLES[k]), name = t.targetName(label);
  ok(words.labelName(label) !== null && name && name !== label, `label form ${k} reduces to a name`, `${label} → ${name}`);
}
for (const label of Object.values(words.L)) ok(t.targetName(label) === words.UNKNOWN, `fixed label reduces to unknown: ${label}`);
const OLD = { 'nas (niet in lijst)': 'nas', '+2 andere': '+2', 'commando uit $X': '$X', 'ssh naar $H': '$H', 'lokaal → netwerk via perl': 'unknown',
  'naar buiten (doel niet te zien)': 'unknown', 'onbekend': 'unknown' };
for (const [label, name] of Object.entries(OLD)) ok(t.targetName(label) === name, `old Dutch label still reduces: ${label}`, t.targetName(label));
ok(t.targetName('Road to x') === 'Road to x' && words.labelName('Road to x') === null, 'a name with " to " and no variable stays a name');
const MADE = ['ssh $A uptime; ssh $B uptime; ssh $C uptime; ssh $D uptime', 'python3 -c "import socket; socket.create_connection((h, 1))"',
  'curl -K cfg.txt', 'eval "$CMD"', 'ssh -F own.cfg x', 'env -S "ssh x"', 'curl https://example.com', 'ssh nas9 ls'];
for (const command of [...BASH.map((b) => b[0]), ...MADE]) {
  for (const part of t.targetMachine('Bash', { command }).split(' + ')) {
    const name = words.labelName(part);
    ok(t.machineValid(part) || part === 'lokaal (CT 116)' || (name !== null && !/ (?:to|from|via|without|with) /.test(name)), `label reduces: ${part}`, command);
  }
}
const four = t.targetMachine('Bash', { command: MADE[0] });
ok(/\+1 more$/.test(four) && t.targetName(four).endsWith('+1'), 'more than three uncertain targets end in "+n more"', four);
ok(/^local → network via /.test(t.targetMachine('Bash', { command: MADE[1] })), 'local network code gets the English label', t.targetMachine('Bash', { command: MADE[1] }));
ok(nl1.includes("'unknown': 'onbekend'"), 'the unknown label has a Dutch translation');
// #235: target declarations of root-owned scripts.
{
  const fs = await import('node:fs');
  const d = await import('../lib/target/declared.js');
  const dir = fs.mkdtempSync(join(process.env.STEWARD_DATA, 'declared-'));
  const script = join(dir, 'reach.sh');
  fs.writeFileSync(script, '#!/bin/bash\n# steward-target: ssh "$PVE" pct exec "${GUEST}"\nssh $(lookup "$PVE") true\n', { mode: 0o755 });
  ok(eq(d.declarations(fs.readFileSync(script, 'utf8')), ['ssh "$PVE" pct exec "${GUEST}"']), 'declaration read from the head');
  ok(eq(d.declarations(`#!/bin/sh\n${'echo\n'.repeat(40)}# steward-target: ssh pve\n`), []), 'a declaration below the head does not count');
  ok(!d.rootOwned(script) && d.trustedDeclarations(script, fs.readFileSync(script, 'utf8')) === null, 'a script the user owns: declaration ignored');
  ok(d.rootOwned('/usr/bin/env') || process.getuid() === 0, 'a root-owned system file is trusted');
  ok(d.trustedDeclarations(null, '# steward-target: ssh pve') === null, 'a heredoc script (no file) is never trusted');
  ok(/command from \$\(…\)|ssh to/.test(t.targetMachine('Bash', { command: script })), 'untrusted script: the body is analysed as before', t.targetMachine('Bash', { command: script }));
  const vars = join(dir, 'vars');
  fs.writeFileSync(vars, 'PVE=pve\nexport GUEST="113"\nBAD=pve; ssh other\n# NOTE=x\nEMPTY=\n');
  ok(eq(d.targetVars([vars, join(dir, 'missing')]), { PVE: 'pve', GUEST: '113' }), 'target vars: plain values only, missing files skipped', JSON.stringify(d.targetVars([vars])));
  fs.rmSync(dir, { recursive: true, force: true });
}

// systemctl -H/--host and -M/--machine run the command elsewhere: never a plain read, and the target is that machine.
{
  const SELF = 'lokaal (CT 116)';
  const remote = ['systemctl -H proxmox status nginx', 'systemctl status -H proxmox nginx', 'systemctl status nginx -H proxmox', 'systemctl -qH proxmox status x',
    'systemctl -Hproxmox status x', 'systemctl -qHproxmox status x', 'systemctl --host=proxmox status x', 'systemctl --host proxmox status x',
    'systemctl --hos=proxmox status x', 'systemctl -H root@proxmox status x', 'systemctl -H root@proxmox:22 status x', 'systemctl status x --machine=ct',
    'systemctl -Mct status x', 'systemctl -M root@ct status x', 'systemctl -M .host status x', 'systemctl -t service -H proxmox list-units', 'systemctl status x -H'];
  for (const c of remote) {
    ok(!t.onlyRead('Bash', { command: c }), `systemctl remote is not a read: ${c}`);
    ok(t.targetMachine('Bash', { command: c }) !== SELF, `systemctl remote target is not this machine: ${c}`, t.targetMachine('Bash', { command: c }));
  }
  ok(/Proxmox/.test(t.targetMachine('Bash', { command: 'systemctl status -qHroot@proxmox:22 x' })), 'systemctl user@host:port target is the host');
  for (const c of ['systemctl status x', 'systemctl is-active nginx', 'systemctl -n 5 status x', 'systemctl status x -- -H', 'systemctl list-units --type=service']) {
    ok(t.targetMachine('Bash', { command: c }) === SELF, `systemctl local keeps the local target: ${c}`);
  }
  for (const c of ['systemctl status x', 'systemctl is-active nginx', 'systemctl status x -- -H', 'systemctl list-units --type=service']) ok(t.onlyRead('Bash', { command: c }), `systemctl local read stays automatic: ${c}`);
}

// ssh bundles: the value letter takes the rest of the word (or the next word); every letter must be harmless.
// "host" is also a read command, so a wrongly parsed option value used to turn "host reboot" into a read.
for (const c of ['ssh -ql root nas ls', 'ssh -qlroot nas ls', 'ssh -qp 22 nas uptime', 'ssh -qi key nas uptime', 'ssh -qv -l root nas ls', 'ssh -oBatchMode=yes nas ls']) {
  ok(RM(c), `ssh bundle reads: ${c}`);
}
for (const c of ['ssh -ql root host reboot', 'ssh -qlroot host reboot', 'ssh -qp 22 host reboot', 'ssh -qo ProxyCommand=x host uptime', 'ssh -qoProxyCommand=x host uptime',
  'ssh -qF cfg host uptime', 'ssh -qL 1:x:2 host uptime', 'ssh -qR 1:x:2 host uptime', 'ssh -qD 1080 host uptime', 'ssh -qO exit host uptime', 'ssh -qN host uptime',
  'ssh -qlroot -R 1:x:2 host uptime', 'ssh -- host uptime', 'ssh - host uptime',
  // #238: -I loads a PKCS#11 library here; these -o options load code, write files or switch the config block
  'ssh -I /tmp/x.so nas uptime', 'ssh -qI/tmp/x.so nas uptime', 'ssh -o PKCS11Provider=/tmp/x.so nas uptime', 'ssh -oSecurityKeyProvider=/tmp/x.so nas uptime',
  'ssh -o UserKnownHostsFile=/tmp/k nas uptime', 'ssh -o Tag=evil nas uptime', 'ssh -o XAuthLocation=/tmp/x nas uptime', 'ssh -o pkcs11provider=/tmp/x.so nas ls']) {
  ok(!RM(c), `ssh bundle refused: ${c}`);
}
console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
