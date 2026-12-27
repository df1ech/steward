// The shipped root helpers (deploy/helpers/steward-fallback, steward-change-log), run as the test user without sudo,
// and lib/fallback.js making a local rollback copy through the fallback helper end to end (a fake sudo just runs
// the command). Usage: node bin/test-helpers.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';
const tmp = tempData('helpers');
const { ok, done } = counter();
const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FALLBACK = path.join(APP, 'deploy', 'helpers', 'steward-fallback');
const CHANGE_LOG = path.join(APP, 'deploy', 'helpers', 'steward-change-log');
const env = { PATH: process.env.PATH, HOME: tmp };
const run = (cmd, args, extra = {}) => spawnSync(cmd, args, { encoding: 'utf8', env: { ...env, ...extra } });

// ---- steward-fallback ----
const work = path.join(tmp, 'work');
fs.mkdirSync(path.join(work, 'dir'), { recursive: true });
fs.writeFileSync(path.join(work, 'a.conf'), 'A');
fs.writeFileSync(path.join(work, 'dir', 'x'), 'X');
let r = run(FALLBACK, ['file', 'lbl-1', path.join(work, 'a.conf'), path.join(work, 'dir')]);
const okLines = r.stdout.split('\n').filter((l) => l.startsWith('OK '));
ok(r.status === 0 && okLines.length === 2, 'two paths → two OK lines', r.stdout + r.stderr);
const [copyA, copyDir] = okLines.map((l) => l.slice(3));
ok(/a\.conf\.before-lbl-1-\d{8}$/.test(copyA) && fs.readFileSync(copyA, 'utf8') === 'A' && fs.readFileSync(path.join(copyDir, 'x'), 'utf8') === 'X', 'file and folder copied next to the original, named by the helper');
ok(fs.readdirSync(work).every((n) => !n.startsWith('.steward-fallback.')), 'no temp folder left behind');
r = run(FALLBACK, ['file', 'lbl-1', path.join(work, 'a.conf')]);
ok(r.status === 0 && /before-lbl-1-\d{8}-\d{6}$/.test(r.stdout.trim().slice(3)), 'second copy the same day gets the time added');
// A name planted beforehand (symlink to elsewhere) is never written through.
const victim = path.join(tmp, 'victim');
fs.writeFileSync(victim, 'keep');
const day = copyA.slice(-8);
fs.symlinkSync(victim, path.join(work, `b.conf.before-p-${day}`));
fs.writeFileSync(path.join(work, 'b.conf'), 'B');
r = run(FALLBACK, ['file', 'p', path.join(work, 'b.conf')]);
ok(r.status === 0 && fs.readFileSync(victim, 'utf8') === 'keep' && !r.stdout.includes(`b.conf.before-p-${day}\n`), 'a planted symlink at the copy name is left alone (other name used)', r.stdout);
for (const [args, why] of [
  [['file', '-x', path.join(work, 'a.conf')], 'label starting with -'], [['file', 'a b', path.join(work, 'a.conf')], 'label with a space'],
  [['file', 'l', 'relative/path'], 'relative path'], [['file', 'l', `${work}/../work/a.conf`], 'path with ..'], [['file', 'l', '/'], 'the root folder'],
  [['file', 'l', path.join(work, 'missing')], 'missing path'], [['bestand', 'l', path.join(work, 'a.conf')], 'unknown subcommand'], [['file', 'l'], 'no path'],
]) {
  r = run(FALLBACK, args);
  ok(r.status !== 0 && !/^OK /m.test(r.stdout), `refused: ${why}`, `${r.status} ${r.stdout.trim()}`);
}

// ---- steward-change-log ----
const log = path.join(tmp, 'logs', 'change-log.md');
fs.mkdirSync(path.dirname(log));
r = run(CHANGE_LOG, ['web | proxy', 'line\nbreak', 'undo it'], { STEWARD_CHANGE_LOG: log });
ok(r.status === 0 && /^\| \d{4}-\d\d-\d\d \| web \\\| proxy \| line break \| undo it \|\n$/.test(fs.readFileSync(log, 'utf8')), 'one row; | escaped, line breaks become spaces', fs.readFileSync(log, 'utf8'));
fs.appendFileSync(log, 'no newline at the end');
run(CHANGE_LOG, ['s', 'w', 'u'], { STEWARD_CHANGE_LOG: log });
ok(fs.readFileSync(log, 'utf8').split('\n').at(-2).startsWith('| '), 'a row always starts on its own line');
const envFile = path.join(tmp, 'env');
const log2 = path.join(tmp, 'logs', 'other.md');
fs.writeFileSync(envFile, `STEWARD_NODE=/usr/bin/node\nSTEWARD_CHANGE_LOG=${log2}\n`);
r = run(CHANGE_LOG, ['s', 'w', 'u'], { STEWARD_ENV_FILE: envFile });
ok(r.status === 0 && fs.existsSync(log2), 'the log path comes from the env file');
r = run(CHANGE_LOG, ['s', 'w', 'u'], { STEWARD_CHANGE_LOG: 'relative.md' });
ok(r.status !== 0, 'a relative log path is refused');
r = run(CHANGE_LOG, ['only', 'two']);
ok(r.status === 2, 'exactly three arguments');

// ---- lib/fallback.js: local copy through the helper (fake sudo runs the command) ----
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = -n ] && shift; [ "$1" = -- ] && shift; exec "$@"\n', { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
// A wrapper that runs the real helper, or (LIAR=1) claims one copy whatever it is given.
const wrapper = path.join(bin, 'fallback-wrapper');
fs.writeFileSync(wrapper, `#!/bin/sh\n[ "$LIAR" = 1 ] && { echo "OK /tmp/one"; exit 0; }\nexec '${FALLBACK}' "$@"\n`, { mode: 0o755 });
process.env.STEWARD_FALLBACK_HELPER = wrapper;
process.env.STEWARD_CHANGE_LOG_HELPER = CHANGE_LOG;
process.env.STEWARD_CHANGE_LOG = log;
const F = await import('../lib/fallback.js');
const { config } = await import('../lib/config.js');
const target = path.join(work, 'c.conf');
fs.writeFileSync(target, 'C');
const k = { share: [{ kind: 'local', machine: config.self.name, paths: [target] }] };
const made = await F.make(k, { caption: 'edit c.conf' });
const part = made.share?.[0] || {};
ok(made.ok && part.copy && fs.readFileSync(part.copy, 'utf8') === 'C' && part.back === `cp -a '${part.copy}' '${target}'`, 'a local fallback is made through the helper, copy and way back reported', JSON.stringify(made).slice(0, 200));
ok(fs.readFileSync(log, 'utf8').includes(`Steward fallback (${config.self.name})`) && fs.readFileSync(log, 'utf8').includes(part.copy || '?'), 'the fallback is written to the change log');
const dry = await F.make(k, { dry: true });
ok(dry.ok && /^fallback-wrapper file steward-/.test(dry.share[0].command), 'dry run names the helper and its arguments', dry.share[0].command);
const two = { share: [{ kind: 'local', machine: config.self.name, paths: [target, path.join(work, 'a.conf')] }] };
process.env.LIAR = '1';
const lied = await F.make(two, { changeLog: null });
delete process.env.LIAR;
ok(!lied.ok && /reported 1 copies for 2 paths/.test(lied.reason), 'a helper that reports fewer copies than paths is a failed fallback', lied.reason);
done();
