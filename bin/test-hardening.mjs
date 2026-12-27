#!/usr/bin/env node
// #213: fallback-snapshot.sh refuses a snapshot name with any character outside [A-Za-z0-9_-];
// #212: when the socket dies, permission-mcp answers pending info calls with plain text (no verdict JSON) and
// pending permission calls with the deny verdict.
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// The shared counter, so this test does not repeat the OK/FAIL boilerplate (codecheck dupes).
const { ok, done } = counter();

// ---- #213: the guest id passes; the name is checked before any pct/qm command runs (a marker file proves none ran)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hardening-'));
const marker = path.join(tmp, 'ran');
fs.mkdirSync(path.join(tmp, 'bin'));
for (const c of ['pct', 'qm', 'pvesh', 'hostname', 'pvesm']) fs.writeFileSync(path.join(tmp, 'bin', c), `#!/bin/sh\necho ${c} >> ${marker}\nexit 1\n`, { mode: 0o755 });
const snap = (name) => spawnSync('sh', [path.join(ROOT, 'bin/fallback-snapshot.sh'), '100', name], { env: { ...process.env, PATH: `${tmp}/bin:${process.env.PATH}` }, encoding: 'utf8' });
for (const bad_ of ['steward-20260101-0000;rm', 'steward-1/../x', 'steward-1\nx', 'steward-1 x', 'steward-1$(id)', 'steward-1`id`', 'steward-1|x', 'steward-1\nsteward-2']) {
  const r = snap(bad_);
  ok(r.status === 2 && /invalid name/.test(r.stdout) && !fs.existsSync(marker), `hostile name refused: ${JSON.stringify(bad_)}`, `${r.status} ${r.stdout.trim()}`);
}
const good_ = snap('steward-20260101-123456-abcd');
ok(!/invalid name/.test(good_.stdout) && fs.existsSync(marker), 'a regular name passes the check and reaches the guest lookup', good_.stdout.trim());

// ---- #212: a killed socket during an info call and a permission call
const sockPath = path.join(tmp, 'p.sock');
const conns = [];
const server = net.createServer((c) => { c.on('error', () => {}); conns.push(c); });
await new Promise((r) => server.listen(sockPath, () => r(undefined)));
const child = spawn('node', [path.join(ROOT, 'bin/permission-mcp.mjs')], { env: { ...process.env, STEWARD_CONVERSATION: 'c1', STEWARD_SOCKET: sockPath, STEWARD_DENY: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
const out = {};
let buf = '';
child.stdout.on('data', (d) => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) { const m = JSON.parse(l); out[m.id] = m; } });
const call = (id, name, args) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
call(1, 'chat_info', { chat: 'x' });
call(2, 'question', { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' });
for (let i = 0; i < 100 && !(conns[0]); i++) await new Promise((r) => setTimeout(r, 50));
await new Promise((r) => setTimeout(r, 200));
for (const c of conns) c.destroy();
for (let i = 0; i < 100 && !(out[1] && out[2]); i++) await new Promise((r) => setTimeout(r, 50));
const t1 = out[1]?.result?.content?.[0]?.text || '', t2 = out[2]?.result?.content?.[0]?.text || '';
ok(/unreachable/.test(t1) && !t1.trim().startsWith('{'), 'info call gets plain error text', t1);
ok(out[1]?.result?.isError === true, 'info call is flagged as an error');
let v; try { v = JSON.parse(t2); } catch { v = null; }
ok(v?.behavior === 'deny' && /denied/.test(v.message), 'permission call keeps its deny verdict', t2);
// INFO is cleared: a later info call is answered as info again (a stale id would not matter, but a reused connection must work)
call(3, 'chat_info', { chat: 'y' });
for (let i = 0; i < 100 && !conns[1]; i++) await new Promise((r) => setTimeout(r, 50));
conns[1]?.destroy();
for (let i = 0; i < 100 && !out[3]; i++) await new Promise((r) => setTimeout(r, 50));
ok(/unreachable/.test(out[3]?.result?.content?.[0]?.text || ''), 'a second info call after reconnect is plain text too');
child.kill(); server.close(); fs.rmSync(tmp, { recursive: true, force: true });
done();
