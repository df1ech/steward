// The lock of a plan file: taking over an expired lock (#528) and releasing only the own one.
// Usage: node bin/test-plan-lock.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const { withPlanLock } = await import('../lib/workplan/lock.js');
if (process.argv[2] === 'writer') { // a second process: takes the lock, notes how many are inside
  const [file, log, at] = process.argv.slice(3);
  while (Date.now() < Number(at));
  withPlanLock(file, () => {
    fs.appendFileSync(log, `in ${process.pid}\n`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
    fs.appendFileSync(log, `out ${process.pid}\n`);
  }, { waitMs: 20_000 });
  process.exit(0);
}
const { ok, done } = counter();
const tmp = tempData('plan-lock');
const plan = path.join(tmp, 'p.md'), lock = path.join(tmp, '.p.md.lock');
fs.writeFileSync(plan, 'x');

// The forced order of the finding: A has seen the expired lock; before A removes it, B has taken it over and is inside.
{
  fs.writeFileSync(lock, '999999999 0');
  const real = fs.readFileSync;
  const live = `${process.pid} ${Date.now()}`;
  let swapped = false, entered = false, e = null;
  fs.readFileSync = /** @type {any} */ ((p, ...rest) => {
    const text = real(p, ...rest);
    if (p === lock && !swapped) { swapped = true; fs.writeFileSync(lock, live); }
    return text;
  });
  try { withPlanLock(plan, () => { entered = true; }, { waitMs: 80 }); } catch (x) { e = x; } finally { fs.readFileSync = real; }
  ok(swapped && !entered && e?.code === 'ELOCKED' && real(lock, 'utf8') === live, '#528 A does not remove the fresh lock of B', `entered ${entered}`);
  fs.rmSync(lock);
  fs.writeFileSync(lock, '999999999 0');
  let ran = false;
  withPlanLock(plan, () => { ran = true; }, { waitMs: 500 });
  ok(ran && !fs.existsSync(lock) && !fs.existsSync(`${lock}.takeover`), '#528 an expired lock is taken over, no guard is left');
}
// Released: only when the lock is still the own one.
{
  withPlanLock(plan, () => { fs.writeFileSync(lock, 'someone else'); });
  ok(fs.existsSync(lock) && fs.readFileSync(lock, 'utf8') === 'someone else', '#528 the lock of someone else is not removed at the release');
  fs.rmSync(lock, { force: true });
  let e = null;
  try { withPlanLock(plan, () => { throw new Error('inside'); }); } catch (x) { e = x; }
  ok(e?.message === 'inside' && !fs.existsSync(lock), '#528 the own lock goes, also after an error');
}
// A guard that a crash left behind does not lock the plan for ever.
{
  fs.writeFileSync(lock, '999999999 0'); fs.writeFileSync(`${lock}.takeover`, '');
  let e = null;
  try { withPlanLock(plan, () => {}, { waitMs: 80 }); } catch (x) { e = x; }
  ok(e?.code === 'ELOCKED', '#528 while someone else takes the lock over, a writer waits');
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(`${lock}.takeover`, old, old);
  let ran = false;
  withPlanLock(plan, () => { ran = true; }, { waitMs: 500 });
  ok(ran && !fs.existsSync(lock) && !fs.existsSync(`${lock}.takeover`), '#528 an old guard is cleared');
}
// Twelve processes at the same moment on an expired lock, a few rounds: never two inside.
{
  const log = path.join(tmp, 'log');
  let overlap = 0, entered = 0;
  for (let round = 0; round < 4; round++) {
    fs.writeFileSync(lock, '999999999 0'); fs.writeFileSync(log, '');
    const at = String(Date.now() + 1500);
    await Promise.all(Array.from({ length: 12 }, () => new Promise((r) => spawn(process.execPath, [fileURLToPath(import.meta.url), 'writer', plan, log, at], { stdio: 'inherit' }).on('exit', r))));
    let inside = 0;
    for (const l of fs.readFileSync(log, 'utf8').trim().split('\n')) { if (l.startsWith('in')) { entered++; if (++inside > 1) overlap++; } else inside--; }
  }
  ok(entered === 48 && overlap === 0, '#528 twelve writers at once: one at a time', `${entered} entered, ${overlap} overlaps`);
}
fs.rmSync(tmp, { recursive: true, force: true });
done();
