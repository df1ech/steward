#!/usr/bin/env node
// The two Proxmox snapshot scripts against a fake pct (#634): the new restore point exists before an old one goes, a
// failed snapshot removes nothing, and a failed removal is reported with a non-zero exit.
// Usage: node bin/test-snapshot-scripts.mjs   (temporary folder only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const BIN = path.dirname(fileURLToPath(import.meta.url));
const { ok, done } = counter();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-snap-'));
const state = path.join(tmp, 'snapshots'), log = path.join(tmp, 'log');
const fake = (name, body) => fs.writeFileSync(path.join(tmp, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
fake('pct', `case $1 in
config) exit 0 ;;
list) printf 'VMID Status\\n100 running\\n' ;;
listsnapshot) cat ${state} ;;
snapshot) [ -n "$FAIL_SNAPSHOT" ] && exit 1; echo "$3" >> ${state}; echo "snapshot $3" >> ${log} ;;
delsnapshot) [ -n "$FAIL_DELETE" ] && exit 1; sed -i "/^$3$/d" ${state}; echo "delete $3" >> ${log} ;;
esac`);
fake('qm', 'case $1 in list) echo VMID ;; *) exit 1 ;; esac');
fake('pvesh', `echo '{"hasFeature":1}'`);
fake('pvesm', 'exit 0');
const old = ['steward-20260101-100000-aaaa', 'steward-20260102-100000-bbbb', 'steward-20260103-100000-cccc'];
const NEW = 'steward-20260104-100000-dddd';
function run(script, args, env = {}) {
  fs.writeFileSync(state, `${old.join('\n')}\n`);
  fs.writeFileSync(log, '');
  const r = spawnSync('sh', [path.join(BIN, script), ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:/usr/bin:/bin`, ...env } });
  return { code: r.status, out: r.stdout.trim().split('\n'), steps: fs.readFileSync(log, 'utf8').trim().split('\n'), left: fs.readFileSync(state, 'utf8').trim().split('\n') };
}

const good = run('fallback-snapshot.sh', ['100', NEW]);
ok(good.code === 0 && good.steps[0] === `snapshot ${NEW}` && good.steps[1] === `delete ${old[0]}`, 'first the new snapshot, then the oldest goes', good.steps.join(', '));
ok(good.left.length === 3 && good.out.at(-1) === `OK pct 100 ${NEW}`, 'three remain and the last line is OK', good.out.join(' | '));
const full = run('fallback-snapshot.sh', ['100', NEW], { FAIL_SNAPSHOT: '1' });
ok(full.code === 5 && full.left.length === 3 && full.out.at(-1).startsWith('ERROR'), 'a failed snapshot removes nothing', `${full.code} ${full.left.length}`);
const stuck = run('fallback-snapshot.sh', ['100', NEW], { FAIL_DELETE: '1' });
ok(stuck.code === 0 && stuck.out.some((l) => l.startsWith('WARNING could not remove')), 'a failed removal is reported', stuck.out.join(' | '));
const clean = run('snapshots-clean-up.sh', ['20260201']);
ok(clean.code === 0 && clean.out.at(-1) === 'DONE cutoff=20260125', 'clean-up: exit 0 when all goes well', clean.out.join(' | '));
const broken = run('snapshots-clean-up.sh', ['20260201'], { FAIL_DELETE: '1' });
ok(broken.code === 1 && broken.out.some((l) => l.startsWith('ERROR pct 100')), 'clean-up: exit 1 when a removal fails', `${broken.code} ${broken.out.join(' | ')}`);

fs.rmSync(tmp, { recursive: true, force: true });
done();
