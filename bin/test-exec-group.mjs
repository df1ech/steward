#!/usr/bin/env node
// lib/exec.js process groups: a timeout kills the whole group, output survives a fast exit, a grandchild holding stdout
// does not hang run(), a failed spawn never signals a group, cleanup() kills running groups.
import './fixtures/env.mjs';
import { execFileSync } from 'node:child_process';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const { run, cleanup } = await import('../lib/exec.js');
const alive = (pat) => { try { execFileSync('pgrep', ['-f', pat]); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

{
  const tag = `tailtest${process.pid}`;
  const t0 = Date.now();
  const r = await run('sh', ['-c', `tail -f /dev/null ${tag} 2>/dev/null | grep ${tag}`], { timeoutMs: 1500 });
  ok(r.timedOut && Date.now() - t0 < 2000, 'tail -f | grep with a 1.5 s timeout finishes within 2 s', `${Date.now() - t0} ms`);
  await sleep(200);
  ok(!alive(tag), 'no process of the pipeline is left behind');
}
{
  const r = await run('sh', ['-c', 'head -c 3000000 /dev/zero | tr "\\0" x'], { timeoutMs: 10000 });
  ok(r.code === 0 && r.stdout.length === 3000000, 'a lot of output is complete', String(r.stdout.length));
  const q = await run('sh', ['-c', 'echo first; echo err >&2'], { timeoutMs: 10000 });
  ok(q.stdout === 'first\n' && q.stderr === 'err\n', 'output of a program that exits at once stays complete');
}
{
  const tag = `grandkid${process.pid}`;
  const t0 = Date.now();
  const r = await run('bash', ['-c', `echo hello; (exec -a ${tag} sleep 60) & `], { timeoutMs: 10000 });
  ok(r.stdout === 'hello\n' && r.code === 0 && Date.now() - t0 < 2000, 'a grandchild holding stdout: finishes after ~300 ms with the full output', `${Date.now() - t0} ms`);
  await sleep(200);
  ok(!alive(tag), 'the grandchild is gone after finishing');
}
{
  const r = await run('/nonexistent/program', [], { timeoutMs: 5000 });
  ok(r.code === -1 && r.error && !r.timedOut, 'ENOENT resolves through the error event');
}
{
  const tag = `cleanuptest${process.pid}`;
  const p = run('bash', ['-c', `exec -a ${tag} sleep 60`], { timeoutMs: 60000 });
  await sleep(300);
  ok(alive(tag), 'program is running');
  cleanup();
  const r = await p;
  ok(r.signal === 'SIGKILL', 'cleanup() killed the running group', String(r.signal));
  await sleep(100);
  ok(!alive(tag), 'nothing left after cleanup()');
}
done();
