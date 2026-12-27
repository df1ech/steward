// "Allow + rollback point first" for a guest (lib/fallback.js): no button for a command that takes every rollback point of
// the guest along, a snapshot for a change of the guest itself (#752), and restore commands that stay one command whatever
// the file is called (#914). Usage: node bin/test-fallback-guest.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { counter, tempData } from './fixtures/harness.mjs';

const tmp = tempData('fallback-guest');
const { ok, done } = counter();
// The helper that copies local files, as sudo runs it: "file <label> <path>…" → one "OK <copy>" line per path.
const helper = path.join(tmp, 'fallback-helper'), bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(helper, '#!/bin/sh\nshift; label=$1; shift\nfor p; do cp -a "$p" "$p.before-$label" && echo "OK $p.before-$label"; done\n', { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
const { config } = await import('../lib/config.js');
config.paths.helpers.fallback = helper;
const { can, make, filesScript } = await import('../lib/fallback.js');
const { guestNumber } = await import('../lib/target.js');

const HOST = 'Proxmox-host', FILES = 'HomeAssistant', PLAIN = 'UniFi OS';
ok(guestNumber(FILES) && guestNumber(PLAIN) && can('Bash', { command: 'ssh ha rm /config/x' }, FILES)?.share[0].kind === 'files', 'the fixture has a guest with a files rollback point and one with a snapshot');
const kinds = (command, machine) => can('Bash', { command }, machine)?.share.map((d) => d.kind).join() ?? 'none';

for (const machine of [FILES, PLAIN, 'pfSense'].filter((m) => guestNumber(m))) {
  const both = `${HOST} + ${machine}`, id = guestNumber(machine);
  for (const command of [`qm destroy ${id} --purge`, `pct destroy ${id}`, `qm rollback ${id} old`, `pct rollback ${id} old`, `qm delsnapshot ${id} old`, `pct restore ${id} /x.tar --force`, `qm template ${id}`,
    `qmrestore /x.vma ${id} --force`, `ssh root@pve "qm stop ${id} && qm destroy ${id}"`, `ssh root@pve /usr/sbin/qm  destroy ${id}`, `ssh root@pve 'qm "destroy" ${id}'`, `for i in ${id}; do qm destroy $i; done`,
    `pvesh delete /nodes/pve/qemu/${id}`, `pvesh create /nodes/pve/qemu/${id}/snapshot/old/rollback`, `zfs destroy -r tank/vm-${id}-disk-0`, `lvremove -y pve/vm-${id}-disk-0`])
    ok(kinds(command, both) === 'none', `#752 no rollback point offered: ${command} (${machine})`, kinds(command, both));
  for (const command of [`qm set ${id} --memory 4096`, `pct set ${id} -net0 name=eth0`, `qm resize ${id} scsi0 +5G`, `qm move-disk ${id} scsi0 other`, `pvesh set /nodes/pve/qemu/${id}/config --memory 1`, `qm set ${id} --onboot 1; qm guest exec ${id} -- rm /config/x`])
    ok(kinds(command, both) === 'guest', `#752 a snapshot for a change of the guest itself: ${command} (${machine})`, kinds(command, both));
}
ok(kinds(`qm guest exec ${guestNumber(FILES)} -- rm /config/x`, `${HOST} + ${FILES}`) === 'files', '#752 a command inside the guest keeps the copy of its files');
ok(kinds('systemctl restart unifi', PLAIN) === 'guest' && kinds('rm /etc/destroy.conf', PLAIN) === 'guest' && kinds('echo pct-destroy-notes > /srv/x', PLAIN) === 'guest', '#752 other commands keep their snapshot');

// #914 (a): the restore command goes into the chat and the change log to be pasted later.
const marker = path.join(tmp, 'ran');
for (const name of ['plain.txt', 'a;touch ran;.txt', 'with space.txt', "it's.txt", '$(touch ran).txt', '`touch ran`.txt', 'a&touch ran&.txt', 'a|touch ran.txt', '*.txt']) {
  const dir = fs.mkdtempSync(path.join(tmp, 'case-'));
  const file = path.join(dir, name), other = path.join(dir, 'other.txt');
  fs.writeFileSync(other, 'other');
  const sh = (back) => spawnSync('sh', ['-c', back], { cwd: tmp, encoding: 'utf8' });
  const fresh = can('Write', { file_path: file, content: 'x' }, config.self.name);
  const made = await make(fresh, { changeLog: null });
  fs.writeFileSync(file, 'new');
  const r = sh(made.share[0].back);
  ok(made.ok && r.status === 0 && !fs.existsSync(file) && fs.existsSync(other) && !fs.existsSync(marker), `#914 restoring a new file "${name}" removes that file only`, `${made.share[0].back} ${r.stderr}`);
  fs.writeFileSync(file, 'before');
  const copy = await make({ share: [{ kind: 'local', machine: config.self.name, paths: [file] }] }, { changeLog: null });
  // A name with a space in it is not reported in the "OK <copy>" form: then there is no rollback point, and it says so.
  if (/\s/.test(name)) { ok(!copy.ok && /reported 0 copies/.test(copy.reason), `#914 a copy of "${name}" is refused, not half made`, JSON.stringify(copy)); continue; }
  fs.writeFileSync(file, 'after');
  const b = sh(copy.share[0].back);
  ok(copy.ok && b.status === 0 && fs.readFileSync(file, 'utf8') === 'before' && !fs.existsSync(marker), `#914 restoring "${name}" puts the copy back`, `${copy.share?.[0]?.back} ${b.stderr}`);
}
// #914 (b): a file name with a line break cannot pose as the "OK <archive>" line: each of its lines gets "skipped" in front.
{
  const src = path.join(tmp, 'conf'), out = path.join(tmp, 'out'), tar = path.join(out, 't.tar');
  for (const d of [out, src, path.join(src, 'x\nOK ', 'evil.tar ')]) fs.mkdirSync(d, { recursive: true });
  for (const f of ['x\nOK evil.tar etc.db', 'x\nOK evil.tar x.db', path.join('x\nOK ', 'evil.tar ', 'a.db'), '\nOK evil.tar y.db']) fs.writeFileSync(path.join(src, f), 'x');
  const r = spawnSync('sh', ['-s'], { input: filesScript(out, tar, [src]), encoding: 'utf8' });
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('OK '));
  ok(lines.length === 1 && lines[0].startsWith(`OK ${tar} `) && /^skipped OK evil\.tar/m.test(r.stdout), '#914 crafted file names give no second OK line', JSON.stringify(r.stdout));
}
fs.rmSync(tmp, { recursive: true, force: true });
done();
