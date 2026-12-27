// The end of a program that Steward starts (lib/cli.js, lib/exec.js, lib/mcp.js): a second stop leaves no clock behind
// (#776), what the CLI started goes with it when it must be killed (#778), and a machine without free file descriptors gives
// an ordinary error instead of the end of Steward (#770, #915). Usage: node bin/test-cli-stop.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter, until } from './fixtures/harness.mjs';

const self = fileURLToPath(import.meta.url);

// ---------- the child: all file descriptors in use, then every way to start a program ----------
if (process.argv[2] === 'no-descriptors') {
  const tmp = process.argv[3];
  const { run, output, execStoppable } = await import('../lib/exec.js');
  const { Process } = await import('../lib/cli.js');
  const mcp = await import('../lib/mcp.js');
  const { safeGit } = await import('../lib/git-safe.js');
  await mcp.test('cat'); await run('true', []); // everything that is loaded on first use is loaded now
  const seen = {};
  process.on('uncaughtException', (e) => { seen.uncaught = e.message; });
  const open = [];
  const attempt = async (name, fn, free = 0) => {
    for (;;) try { open.push(fs.openSync('/dev/null', 'r')); } catch { break; }
    for (let i = 0; i < free; i++) fs.closeSync(open.pop());
    try { seen[name] = { value: await fn() }; } catch (e) { seen[name] = { thrown: e.constructor.name, message: e.message }; }
    await new Promise((r) => setTimeout(r, 50)); // the 'error' event of a failed spawn comes later
  };
  await attempt('run', () => run('true', []));
  await attempt('runInput', () => run('cat', [], { input: 'x', timeoutMs: 1000 }));
  await attempt('output', () => output('true', []));
  await attempt('git', () => safeGit('/', ['status'], { timeoutMs: 1000, outMax: 100, errMax: 100 }));
  await attempt('stoppable', () => execStoppable('true', [], { timeoutMs: 1000 }).then((r) => ({ err: Boolean(r.err) })));
  await attempt('cli', () => new Process({ bin: '/bin/cat' }));
  await attempt('cliPrompt', () => new Process({ bin: '/bin/cat', appendSystemPrompt: 'x' }));
  await attempt('mcp', () => mcp.test('cat'), 1); // one left: enough to read the list of servers, not to start one
  for (const fd of open) fs.closeSync(fd);
  seen.after = (await run('echo', ['works again'])).stdout.trim();
  seen.left = fs.readdirSync(tmp).filter((f) => f.startsWith('steward-cli-'));
  console.log(JSON.stringify(seen));
  process.exit(0);
}

const tmp = tempData('cli-stop');
const { ok, done } = counter();
{
  const servers = path.join(tmp, 'claude.json');
  fs.writeFileSync(servers, JSON.stringify({ mcpServers: { cat: { command: 'true', args: [] } } }));
  const r = spawnSync('sh', ['-c', 'ulimit -n 80; exec "$@"', 'sh', process.execPath, self, 'no-descriptors', tmp], { encoding: 'utf8', env: { ...process.env, TMPDIR: tmp, STEWARD_CLAUDE_JSON: servers }, timeout: 60_000 });
  let seen = {};
  try { seen = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* the child died: every check below fails */ }
  ok(r.status === 0 && seen.after === 'works again' && !seen.uncaught, '#915 the process lives on without file descriptors, and starts programs again afterwards', `${r.status} ${seen.uncaught ?? ''} ${r.stderr.slice(-300)}`);
  for (const name of ['run', 'runInput', 'git']) ok(seen[name]?.value?.code === -1 && /file descriptors/.test(seen[name].value.error), `#915 ${name}: resolves with the reason`, JSON.stringify(seen[name]));
  ok(seen.output?.thrown === 'Error' && /file descriptors/.test(seen.output.message), '#915 output(): an Error with the reason', JSON.stringify(seen.output));
  ok(seen.stoppable?.value?.err === true, '#915 execStoppable: resolves with an error', JSON.stringify(seen.stoppable));
  ok(seen.mcp?.value?.ok === false && /file descriptors/.test(seen.mcp.value.error), '#915 the MCP test: not ok, with a reason', JSON.stringify(seen.mcp));
  ok(seen.cli?.thrown === 'Error' && /file descriptors/.test(seen.cli.message), '#770 the CLI of a chat: an ordinary error', JSON.stringify(seen.cli));
  ok(seen.cliPrompt?.thrown === 'Error' && seen.left?.length === 0, '#770 the folder with the instructions does not stay behind', JSON.stringify([seen.cliPrompt, seen.left]));
}
{
  const { execStoppable } = await import('../lib/exec.js');
  const limits = [undefined, Number.NaN, 0, -5, 2 ** 31, Infinity];
  const results = await Promise.all(limits.map((timeoutMs) => execStoppable('sh', ['-c', 'sleep 0.3; echo end'], { timeoutMs })));
  for (const [i, r] of results.entries()) ok(!r.timedOut && r.stdout === 'end\n', `#915 execStoppable with timeout ${limits[i]} does not stop at once`, JSON.stringify(r));
  const r = await execStoppable('sleep', ['20'], { timeoutMs: 200 });
  ok(r.timedOut, '#915 a real timeout still stops the program');
}

// ---------- stopping ----------
const cli = await import('../lib/cli.js');
const alive = (pid) => { try { return !/^\d+ \(.*\) [ZX]/s.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const script = (name, body) => { const f = path.join(tmp, name); fs.writeFileSync(f, `#!${process.execPath}\n${body}`, { mode: 0o755 }); return f; };
const read = (f) => { try { return Number(fs.readFileSync(f, 'utf8')); } catch { return 0; } };
const start = (bin, more = {}) => { const log = []; return { log, p: new cli.Process({ bin, event: (_kind, t) => log.push(t), ...more }) }; };

// Ends 200 ms after SIGINT; stop() is called again meanwhile, by the user or by close().
const slow = script('slow.cjs', "process.on('SIGINT', () => setTimeout(() => process.exit(0), 200)); require('fs').writeFileSync(process.env.READY, '1'); setInterval(() => {}, 1000);");
const twice = [];
for (const [name, again] of /** @type {[string, (p: any) => unknown][]} */ ([['stop() twice', (p) => p.stop()], ['stop() five times', (p) => { for (let i = 0; i < 4; i++) p.stop(); }], ['stop() and then close()', (p) => p.close(1)]])) {
  const ready = path.join(tmp, `ready-${twice.length}`);
  const x = start(slow, { env: { READY: ready } });
  await until(() => read(ready) === 1);
  const first = x.p.stop();
  again(x.p);
  await first;
  twice.push({ name, ...x });
}

// A CLI that ignores SIGINT and SIGTERM, with a command in a session of its own and a child of that command.
const stubborn = script('stubborn.cjs', `const { spawn } = require('child_process');
process.on('SIGINT', () => {}); process.on('SIGTERM', () => {});
const c = spawn('sh', ['-c', 'echo $$ > "$PIDS.a"; sleep 300 & echo $! > "$PIDS.b"; wait'], { detached: true, stdio: 'ignore' });
setInterval(() => {}, 1000);`);
const kills = [];
for (const [name, more, end] of /** @type {[string, object, (p: any) => Promise<unknown>][]} */ ([
  ['after SIGINT and SIGTERM', {}, (p) => p.stop()],
  ['when it never starts', { startMs: 1500 }, (p) => (async () => { for await (const m of p.turn('x')) void m; })().catch(() => {})],
])) {
  const pids = path.join(tmp, `pids-${kills.length}`);
  const x = start(stubborn, { env: { PIDS: pids }, ...more });
  await until(() => read(`${pids}.a`) && read(`${pids}.b`));
  kills.push({ name, ...x, below: [read(`${pids}.a`), read(`${pids}.b`)], ended: end(x.p) });
}
const bystander = start(slow, { env: { READY: path.join(tmp, 'ready-other') } });
for (const k of kills) {
  const before = k.below.every((pid) => pid > 0);
  await k.ended; await k.p.ready();
  ok(before && await until(() => !k.below.some(alive), 3000), `#778 a CLI that is killed ${k.name}: its command and the child of that command are gone too`, JSON.stringify(k.below));
  for (const pid of k.below) if (alive(pid)) process.kill(pid, 'SIGKILL');
}
ok(bystander.p.alive, '#778 another process of Steward is left alone');
await bystander.p.stop();
await new Promise((r) => setTimeout(r, 1500)); // more than two steps after the stops above
for (const { name, log } of twice) ok(!log.some((t) => /SIGTERM|SIGKILL/.test(t)), `#776 ${name}: no error lines about a process that was already gone`, log.join(' | '));
done();
