// The two unix-socket servers (permission, internal) must never replace a socket that still answers,
// must clean up after themselves and must find their way back when someone replaces the file.
// Usage: node bin/test-sockets.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sockets-test-'));
process.env.STEWARD_PERMISSION = path.join(tmp, 'run', 'p.sock');
process.env.STEWARD_INTERN = path.join(tmp, 'run', 'i.sock');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const permission = await import('../lib/permission.js');
const { startIntern, sendIntern } = await import('../lib/restart.js');
const { probe } = await import('../lib/socket-guard.js');

const askPermission = (socket, id = 'x') => new Promise((done) => {
  const c = net.connect(socket);
  let buf = '';
  c.on('error', (e) => done({ error: /** @type {NodeJS.ErrnoException} */ (e).code }));
  c.on('connect', () => c.write(`${JSON.stringify({ id, conversation: 'c', tool_name: 'Read', input: {} })}\n`));
  c.on('data', (d) => { buf += d; if (buf.includes('\n')) { c.destroy(); done(JSON.parse(buf.split('\n')[0])); } });
});
const refuses = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
const decide = () => ({ behavior: 'allow' });

ok(permission.MAP === path.dirname(permission.SOCKET), 'the generated CLI files follow the configured socket path', permission.MAP);

// --- permission socket ---
const first = await permission.start(decide, { checkMs: 3_600_000 });
ok((await askPermission(permission.SOCKET)).answer?.behavior === 'allow', 'first permission server answers');
const second = await refuses(permission.start(decide, { checkMs: 3_600_000 }));
ok(/already answers/.test(second), 'a second start() on a live permission socket refuses', second);
ok((await askPermission(permission.SOCKET, 'y')).answer?.behavior === 'allow', 'the first server still works after the refused start');
ok(await probe(permission.SOCKET) === 'alive', 'the socket is still the first one');

// --- the check notices a replaced file and binds again ---
const hijackServer = net.createServer((c) => c.end('hijacked\n'));
fs.rmSync(permission.SOCKET);
await new Promise((r) => hijackServer.listen(permission.SOCKET, () => r()));
const rebound = [];
const guarded = await permission.start(decide, { socket: path.join(tmp, 'run', 'p2.sock'), checkMs: 3_600_000, onRebind: (t) => rebound.push(t) });
const p2 = path.join(tmp, 'run', 'p2.sock');
fs.rmSync(p2);
await new Promise((r) => { const h = net.createServer(() => {}); h.listen(p2, () => r()); guarded.hijacker = h; });
ok(await guarded.check() === true, 'the self-check sees that the file is no longer ours');
ok((await askPermission(p2)).answer?.behavior === 'allow', 'after the check our server answers on the path again');
ok(rebound.length === 1 && /bound it again/.test(rebound[0]), 'the rebind is reported', rebound.join('|'));
ok(await guarded.check() === false, 'nothing to do when the file is ours');
guarded.hijacker.close();
await guarded.close();
ok(!fs.existsSync(p2), 'close() leaves no socket file behind');
hijackServer.close();

await first.close();
ok(!fs.existsSync(permission.SOCKET), 'stop closes the permission server and removes its file');

// --- a dead file is replaced, not refused ---
const dead = path.join(tmp, 'run', 'dead.sock');
await new Promise((done) => {
  const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(dead)}, () => console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.once('data', () => { child.kill('SIGKILL'); child.on('exit', done); });
});
ok(fs.existsSync(dead) && await probe(dead) === 'stale', 'a killed process leaves a stale socket file');
const again = await permission.start(decide, { socket: dead, checkMs: 3_600_000 });
ok((await askPermission(dead)).answer?.behavior === 'allow', 'a stale file is removed and the server starts');
await again.close();

// --- internal socket ---
const actions = { ping: () => ({ pong: true }) };
const intern = await startIntern(actions, { checkMs: 3_600_000 });
ok((await sendIntern({ kind: 'ping' })).pong === true, 'internal server answers');
const refusedIntern = await refuses(startIntern(actions, { checkMs: 3_600_000 }));
ok(/already answers/.test(refusedIntern), 'a second startIntern() on a live socket refuses', refusedIntern);
ok((await sendIntern({ kind: 'ping' })).pong === true, 'the first internal server keeps working');
await intern.close();
ok(!fs.existsSync(process.env.STEWARD_INTERN), 'stop closes the internal server and removes its file');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
