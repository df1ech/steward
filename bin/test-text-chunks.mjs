#!/usr/bin/env node
// No damaged text: a multi-byte character split over two chunks stays whole in onJsonLines, run(), the backup-free
// memory and playground tools (a fake `ssh` on PATH), and dropped or cut-off output is reported.
// Usage: node bin/test-text-chunks.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
// A fake ssh that writes one é in two halves, with a pause so they arrive as two chunks, on stdout.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunks-'));
fs.writeFileSync(path.join(tmp, 'ssh'), `#!/bin/sh
cat >/dev/null 2>&1
printf '\\303'; sleep 0.2; printf '\\251'
`, { mode: 0o755 });
process.env.PATH = `${tmp}:${process.env.PATH}`;

const { onJsonLines } = await import('../lib/util.js');
const { run, output } = await import('../lib/exec.js');
const { memory, playground } = await import('../lib/web-mcp.mjs');

{
  const stream = new PassThrough(), got = [];
  onJsonLines(stream, (m) => got.push(m));
  const line = Buffer.from(`${JSON.stringify({ text: 'aé😀b' })}\n`);
  for (let i = 0; i < line.length; i++) stream.write(line.subarray(i, i + 1));
  await new Promise((r) => setImmediate(r));
  ok(got[0]?.text === 'aé😀b', 'onJsonLines: é and an emoji cut at every byte stay whole', JSON.stringify(got[0]));
}
{
  const text = `a${'é'.repeat(300000)}`;
  const r = await run('cat', [], { input: text, timeoutMs: 20000 });
  ok(r.stdout === text && r.truncated === false, 'run(): 600 kB of é through cat is identical and not truncated');
  const e = await run('sh', ['-c', 'cat >&2'], { input: text, timeoutMs: 20000 });
  ok(e.stderr === text, 'run(): the same on stderr');
  const cut = await run('cat', [], { input: text, timeoutMs: 20000, outMax: 1000 });
  ok(cut.truncated === true && cut.stdout.length < text.length, 'run(): output past outMax sets truncated');
  let error = '';
  try { await output('cat', [], { input: text, outMax: 1000 }); } catch (x) { error = x.message; }
  ok(/more output than the limit/.test(error), 'output(): a cut-off result is an error, not a short answer', error);
}
{
  const r = await run('sleep', ['0.3']);
  ok(!r.timedOut && r.code === 0, 'run() without timeoutMs does not kill the program after 1 ms', JSON.stringify(r));
  const z = await run('sleep', ['0.3'], { timeoutMs: Infinity });
  ok(!z.timedOut && z.code === 0, 'run() with an infinite timeout does not fire at once');
}
{
  // A kill that has no effect (root program behind sudo): the call still ends.
  const { spawn } = await import('node:child_process');
  let pid = 0;
  const spawner = (c, a, o) => { const child = spawn(c, a, o); pid = child.pid; child.kill = () => false; Object.defineProperty(child, 'pid', { value: undefined }); return child; };
  const t = Date.now();
  const r = await Promise.race([run('sleep', ['5'], { timeoutMs: 200, spawner }), new Promise((ready) => setTimeout(() => ready(null), 2000))]);
  ok(r?.timedOut && r.code === null && /could not be stopped/.test(r.error || ''), 'run(): the timeout is hard when the kill has no effect', `${Date.now() - t} ms ${JSON.stringify(r)}`);
  try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
}
{
  const m = await memory({ action: 'zoek', question: 'x' });
  ok(m.text === 'é' && m.bytes === 2, 'memory tool: a split é stays whole, bytes are bytes', JSON.stringify(m));
  const p = await playground('x', 10);
  ok(p.text.startsWith('é\n'), 'playground tool: a split é stays whole', JSON.stringify(p.text));
}
fs.rmSync(tmp, { recursive: true, force: true });
done();
