// Proof script for the files-fallback tar (lib/fallback.js filesScript): explicit paths are never excluded, *.db inside
// folders are skipped and reported, empty/failed archives are never OK. Runs in a temp folder; a fake tar via PATH
// simulates a full disk (nothing is ever written to a full disk).
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { can, filesScript } from '../lib/fallback.js';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-fbtar-'));
const src = path.join(tmp, 'src'), out = path.join(tmp, 'out'), fake = path.join(tmp, 'fakebin');
for (const d of [src, out, fake, path.join(src, 'conf'), path.join(src, 'onlydb'), path.join(src, 'empty'), path.join(src, 'ünï')]) fs.mkdirSync(d, { recursive: true });
const w = (f, c = 'x\n') => fs.writeFileSync(path.join(src, f), c);
w('data.db'); w('data.db-wal'); w('data.db-shm'); w('conf/a.conf'); w('conf/cache.db'); w('conf/cache.db-journal'); w('onlydb/x.db'); w('ünï/bestand.txt');
const lists = path.join(tmp, 'lists'); // the script's own temporary files: nothing may stay behind
fs.mkdirSync(lists);
const mode = (f) => (fs.statSync(f).mode & 0o777).toString(8);
const run = (paths, env = {}, folder = out, options = {}) => {
  const tar = path.join(folder, `t${Math.random().toString(36).slice(2)}.tar`);
  const r = spawnSync('sh', ['-c', 'umask 022; exec sh -s'], { input: filesScript(folder, tar, paths, options), encoding: 'utf8', env: { ...process.env, TMPDIR: lists, ...env } });
  return { ...r, tar, listing: fs.existsSync(tar) ? execFileSync('tar', ['--quoting-style=literal', '-tf', tar], { encoding: 'utf8' }).split('\n').filter(Boolean) : null };
};
const P = (...a) => a.map((x) => path.join(src, x));
const rel = (x) => x.replace(/^\//, '');

let r = run(P('data.db'));
ok(/^OK /m.test(r.stdout) && r.listing?.includes(rel(P('data.db')[0])), 'explicit data.db is archived (not excluded)', r.stdout.trim());
ok(r.listing?.includes(rel(P('data.db-wal')[0])) && r.listing?.includes(rel(P('data.db-shm')[0])), 'data.db-wal and -shm go along');
ok(!fs.readFileSync(r.tar).subarray(0, 2).equals(Buffer.from([0x1f, 0x8b])), 'archive is an uncompressed tar');

r = run(P('conf'));
ok(/^OK /m.test(r.stdout) && r.listing.includes(rel(P('conf/a.conf')[0])), 'folder: normal file archived');
ok(!r.listing.some((x) => /\.db/.test(x)), 'folder: *.db and *.db-* left out');
ok(/^skipped .*cache\.db$/m.test(r.stdout) && /^skipped .*cache\.db-journal$/m.test(r.stdout), 'skipped files are reported', r.stdout.split('\n').filter((l) => l.startsWith('skipped')).length + ' lines');

r = run(P('onlydb'));
ok(/^OK /m.test(r.stdout) && r.listing.some((x) => x.replace(/\/$/, '') === rel(P('onlydb')[0])) && /skipped .*x\.db/.test(r.stdout), 'folder with only .db counts as present (dir entry), file skipped');
r = run(P('empty'));
ok(/^OK /m.test(r.stdout) && r.listing.length === 1, 'empty folder counts as present');
r = run(P('ünï'));
ok(/^OK /m.test(r.stdout) && r.listing.some((x) => x.endsWith('bestand.txt')), 'non-ASCII folder: OK (literal quoting)', r.stdout.trim().slice(-60));
r = run([path.join(src, 'nope')]);
ok(/^NONE /m.test(r.stdout) && r.status === 4 && r.listing === null, 'nothing exists -> NONE, no archive');
r = run([path.join(src, 'nope'), ...P('conf/a.conf')]);
ok(/^OK /m.test(r.stdout), 'missing path is ignored when another exists');

// Fake tars: full disk. (a) truncated archive, exit 0; (b) exit 2 with ENOSPC; (c) exit 0 but empty archive.
const faketar = (name, body) => { const d = path.join(fake, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'tar'), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return d; };
const real = execFileSync('sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).trim();
const trunc = faketar('trunc', `case "$*" in *-tf*) exec ${real} "$@";; esac\n${real} "$@"; rc=$?\nfor a; do f="$a"; done\n# truncate the archive (keep the first block only), as a full disk would\nfor a in "$@"; do case "$a" in *.tar) head -c 512 "$a" > "$a.t"; mv "$a.t" "$a";; esac; done; exit 0`);
const enospc = faketar('enospc', `case "$*" in *-tf*) exec ${real} "$@";; esac\nfor a in "$@"; do case "$a" in *.tar) head -c 1024 /dev/zero > "$a";; esac; done\necho "tar: write error: No space left on device" >&2; exit 2`);
const empty = faketar('empty', `case "$*" in *-tf*) exec ${real} "$@";; esac\nfor a in "$@"; do case "$a" in *.tar) : > "$a";; esac; done; exit 0`);
for (const [n, d] of [['truncated archive (exit 0)', trunc], ['ENOSPC exit 2', enospc], ['empty archive exit 0', empty]]) {
  r = run(P('conf', 'data.db'), { PATH: `${d}:${process.env.PATH}` });
  ok(/^ERROR /m.test(r.stdout) && !/^OK /m.test(r.stdout) && r.status === 5 && r.listing === null, `full disk (${n}) -> ERROR, no OK, bad archive removed`, r.stdout.trim());
}
ok(fs.readdirSync(lists).length === 0, 'list files are cleaned up by the trap', fs.readdirSync(lists).join(','));

// The copies hold files that only root may read: for the owner alone, whatever the umask (steward #360).
const kept = path.join(tmp, 'steward-fallback'), old = (days) => (Date.now() - days * 86400e3) / 1000;
fs.writeFileSync(path.join(src, 'private.conf'), 'x\n', { mode: 0o600 });
r = run(P('private.conf'), {}, kept);
ok(/^OK /m.test(r.stdout) && mode(r.tar) === '600' && mode(kept) === '700', 'archive 600 and folder 700 under umask 022', `${mode(r.tar)} ${mode(kept)}`);
fs.chmodSync(kept, 0o755);
const copies = { '20260101-101010-ab12.tar': 40, '20260201-101010.tar': 31, '20261220-101010-cd34.tar': 2, 'mine.tar': 90, '20260101-notes.txt': 90 };
for (const [name, days] of Object.entries(copies)) { const f = path.join(kept, name); fs.writeFileSync(f, 'x'); fs.chmodSync(f, 0o644); fs.utimesSync(f, old(days), old(days)); }
r = run(P('private.conf'), {}, kept);
const left = fs.readdirSync(kept);
ok(/^OK /m.test(r.stdout) && !left.includes('20260101-101010-ab12.tar') && !left.includes('20260201-101010.tar'), 'own archives older than 30 days go after a successful copy', left.join(' '));
ok(['20261220-101010-cd34.tar', 'mine.tar', '20260101-notes.txt'].every((x) => left.includes(x)), 'newer archives and other files stay');
ok(mode(kept) === '700' && mode(path.join(kept, '20261220-101010-cd34.tar')) === '600' && mode(path.join(kept, 'mine.tar')) === '644', 'an earlier readable folder and archive are closed, other files keep their mode');
const shared = path.join(tmp, 'backups');
fs.mkdirSync(shared); fs.chmodSync(shared, 0o755);
r = run(P('private.conf'), {}, shared);
ok(/^OK /m.test(r.stdout) && mode(shared) === '755' && mode(r.tar) === '600', 'a shared folder with another name keeps its mode, the archive in it is closed');
fs.writeFileSync(path.join(src, 'conf', 'big.bin'), Buffer.alloc(3 << 20));
r = run(P('conf'), {}, kept, { maxKb: 2048 });
ok(/^ERROR .*more than 2048 kB/m.test(r.stdout) && r.status === 5 && r.listing === null, 'too large is refused before anything is written', r.stdout.trim());
ok(fs.readdirSync(lists).length === 0, 'no list files stay behind after a refusal');
// A command that also writes a new file here still gets the rollback point of the other machine.
const parts = (command, machine) => can('Bash', { command }, machine)?.share.map((d) => d.machine).join() ?? 'none';
ok(parts('ssh ha rm /config/x > /srv/none', 'lokaal (CT 116) + HomeAssistant') === 'HomeAssistant', 'nothing to copy here: the other machine still gets its copy', parts('ssh ha rm /config/x > /srv/none', 'lokaal (CT 116) + HomeAssistant'));
ok(parts('rm /srv/none', 'lokaal (CT 116)') === 'none' && parts('ssh ha rm x', 'HomeAssistant + nas (not in list)') === 'none', 'nothing to copy at all, or an unknown machine: no rollback point');
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
