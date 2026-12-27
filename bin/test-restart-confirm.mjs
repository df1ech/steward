// lib/restart.js confirmStart and the watcher of `steward restart --calm`: after the restart the new version must answer;
// one that does not come up gives exit 1 and a message instead of silence (#459), and a version delivered in the meantime is
// waited for and restarted too. Usage: node bin/test-restart-confirm.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('restart-confirm');
const { ok, done } = counter();
const restart = await import('../lib/restart.js');

// A clock that only moves when it sleeps; pids and answers per step (the last one stays).
async function confirm(pids, answers, o = {}) {
  let t = 0, i = 0;
  const step = (l) => l[Math.min(i, l.length - 1)];
  return restart.confirmStart({ before: 10, maxMs: 20_000, now: () => t, sleep: async (ms) => { t += ms; i++; }, pid: () => step(pids), health: async () => step(answers), version: () => '2.00', ...o });
}
const up = { ok: true, listening: true, version: '2.00' };
let r = await confirm([10, 0, 11, 11], [up, up, { ok: false, error: 'ENOENT' }, up]);
ok(r.ok && r.after === 6000, 'waits for another process that answers with the version on disk', JSON.stringify(r));
r = await confirm([10], [up]);
ok(!r.ok && /not restarted/.test(r.reason), 'the old process answering does not count', r.reason);
r = await confirm([10, 0], [up]);
ok(!r.ok && /not running/.test(r.reason) && r.after >= 20_000, 'a service that stays down is reported after the time limit', r.reason);
r = await confirm([11, 12, 13], [{ ok: false, error: 'connect ENOENT' }]);
ok(!r.ok && !r.outdated && /no answer/.test(r.reason), 'a service that keeps crashing is reported', r.reason);
r = await confirm([11], [{ ok: true, listening: false, version: '2.00' }, up]);
ok(r.ok && r.after === 2000, 'answering without listening is not up yet');
r = await confirm([11], [{ ...up, version: '1.99' }]);
ok(!r.ok && r.outdated && r.after === 0, 'an older version than on disk: another delivery came in', r.reason);
r = await confirm([11], [{ ok: false, error: 'unknown kind' }]);
ok(r.ok, 'a version from before this question (after a rollback) counts as up');

// The question itself, over the real socket; and the helper's exit 3.
const socket = path.join(tmp, 'intern.sock');
const server = await restart.startIntern({ health: () => ({ version: '2.00', listening: true }) }, { socket });
const h = await restart.sendIntern({ kind: 'health' }, { socket });
ok(h.ok && h.version === '2.00' && h.listening === true, 'the internal socket answers the health question', JSON.stringify(h));
await server?.close?.();
const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
ok(/health: \(\) => \(\{ version: VERSION, listening: app\.server\.listening \}\)/.test(fs.readFileSync(path.join(APP, 'server.js'), 'utf8')), 'server.js answers it');

// The command as the unit runs it, with a service that never comes back: systemctl and sudo are fakes.
const bin = path.join(tmp, 'bin'), calls = path.join(tmp, 'calls');
fs.mkdirSync(bin);
const fake = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
fake('systemctl', `case "$1" in is-active) [ ! -e '${calls}' ] || exit 3;; show) [ -e '${calls}' ] && echo 0 || echo 10;; esac`);
fake('sudo', `echo "$*" >> '${calls}'`);
fake('systemd-run', `echo "$*" >> '${calls}'`);
const { db } = await import('../lib/db.js');
(await import('../lib/workplan/run-store.js')).createRunTable();
db.pragma('wal_checkpoint');
const clock = path.join(tmp, 'clock.mjs'); // time runs 100 times faster, so the 8 s of quiet and the 90 s limit pass quickly
fs.writeFileSync(clock, 'const s = Date.now(), n = Date.now, t = setTimeout; Date.now = () => s + (n() - s) * 100; globalThis.setTimeout = (f, ms, ...a) => t(f, ms / 100, ...a);\n');
const w = spawnSync(process.execPath, ['--import', clock, path.join(APP, 'bin/steward.js'), 'herstart', '--wachter', '--max', '10s'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STEWARD_CONVERSATION: '' } });
ok(w.status === 1 && /Quiet restart scheduled/.test(w.stdout) && /did not come up after the restart: the service is not running/.test(w.stderr) && /--rollback/.test(w.stderr), 'the watcher says that Steward did not come up and exits 1', (w.stdout + w.stderr).trim().slice(-400));
ok(fs.existsSync(calls) && /systemctl restart steward/.test(fs.readFileSync(calls, 'utf8')), 'after one restart');

fake('systemctl', `case "$1" in is-active) exit 1;; esac`);
const helperFor = (code) => { const f = path.join(bin, 'sudo'); fake('sudo', `case "$*" in *start-watcher*) exit ${code};; esac`); return f; };
if (process.getuid() !== 0) {
  process.env.PATH = `${bin}:${process.env.PATH}`;
  helperFor(3);
  ok(restart.startWatcher({ except: null, maxMs: 1000, force: false }).already === true, 'helper exit 3: a watcher was already waiting (#621)');
  helperFor(1);
  let thrown = '';
  try { restart.startWatcher({ except: null, maxMs: 1000, force: false }); } catch (e) { thrown = e.message; }
  ok(/watcher helper failed/.test(thrown), 'any other exit code is an error');
}
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
done();
