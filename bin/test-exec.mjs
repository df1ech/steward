#!/usr/bin/env node
// lib/exec.js: arguments reach the program as they are (no shell between, so ; $() ` and newlines stay text), stdin
// is passed on, a program over its timeout is killed, output is capped, a missing program resolves instead of
// throwing, and output() turns a failure into an Error with the last stderr line.
// Usage: node bin/test-exec.mjs   (runs only `node` and `sh` locally, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const { run, output } = await import('../lib/exec.js');
const NODE = process.execPath;
const ECHO_ARGS = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-test-'));
const marker = path.join(tmp, 'marker');
const nasty = [`; touch ${marker}`, `$(touch ${marker})`, `\`touch ${marker}\``, `a\ntouch ${marker}`, '-rf', '--', "it's", '"q"', '$HOME', '*', ''];
{
  const r = await run(NODE, ['-e', ECHO_ARGS, ...nasty], { timeoutMs: 10000 });
  let got = null;
  try { got = JSON.parse(r.stdout); } catch { /* reported below */ }
  ok(r.code === 0 && JSON.stringify(got) === JSON.stringify(nasty), 'every argument arrives unchanged, also quotes, $VAR, * and an empty one', r.stdout.slice(0, 200));
  ok(!fs.existsSync(marker), 'no shell runs: ; $() backticks and a newline in an argument execute nothing');
}
{
  const r = await run('sh', ['-c', 'cat; echo done >&2'], { input: 'from stdin\n', timeoutMs: 10000 });
  ok(r.stdout === 'from stdin\n' && r.stderr === 'done\n', 'stdin is passed and stdout/stderr are kept apart');
  const n = await run('sh', ['-c', 'cat'], { timeoutMs: 10000 });
  ok(n.code === 0 && n.stdout === '', 'without input stdin is closed (no hang)');
}
{
  const begin = Date.now();
  const r = await run(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 300 });
  ok(r.timedOut && r.signal === 'SIGKILL' && Date.now() - begin < 5000, 'a program over its timeout is killed (SIGKILL) and reported as timedOut');
}
{
  const r = await run(NODE, ['-e', 'process.stdout.write("x".repeat(200000)); process.stderr.write("y".repeat(200000))'], { timeoutMs: 10000, outMax: 1000, errMax: 10 });
  ok(r.stdout.length < 200000 && r.stdout.length >= 1000 && r.stderr.length < 200000, 'outMax/errMax stop collecting output', `${r.stdout.length}/${r.stderr.length}`);
}
{
  const r = await run(path.join(tmp, 'no-such-program'), [], { timeoutMs: 1000 });
  ok(r.code === -1 && /ENOENT/.test(r.error || ''), 'a program that does not exist resolves with code -1 and the error (never rejects)', r.error);
}
{
  /** @type {any} */
  let seen = null;
  const spawner = (cmd, args, opts) => { seen = { cmd, args, opts }; return spawn(NODE, ['-e', ''], opts); };
  await run('/usr/bin/whatever', ['a', 'b'], { spawner, timeoutMs: 5000 });
  ok(seen?.cmd === '/usr/bin/whatever' && seen.args.join(' ') === 'a b' && seen.opts.shell === undefined, 'a custom spawner (lib/privileged.js) gets cmd and argv, never shell: true');
}
{
  ok((await output(NODE, ['-e', 'process.stdout.write("fine")'])) === 'fine', 'output() returns stdout on exit 0');
  let msg = '';
  try { await output('sh', ['-c', 'echo first >&2; echo "the real reason" >&2; exit 3']); } catch (e) { msg = e.message; }
  ok(msg === 'the real reason', 'output() throws with the last line of stderr', msg);
  msg = '';
  try { await output('sh', ['-c', 'exit 4']); } catch (e) { msg = e.message; }
  ok(/code 4/.test(msg), 'output() without stderr names the exit code', msg);
  msg = '';
  try { await output(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 200 }); } catch (e) { msg = e.message; }
  ok(/timed out/.test(msg), 'output() names a timeout', msg);
  msg = '';
  try { await output(path.join(tmp, 'missing'), []); } catch (e) { msg = e.message; }
  ok(/ENOENT/.test(msg), 'output() throws for a missing program', msg);
}
fs.rmSync(tmp, { recursive: true, force: true });
done();
