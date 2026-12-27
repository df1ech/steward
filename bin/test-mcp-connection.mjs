// The connection test of an MCP server (lib/mcp.js): the server's own children stop with it, and a server of the older
// type sse is tested over its event stream. Plus: automatic archiving leaves chats with a scheduled message alone.
// Usage: node bin/test-mcp-connection.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { tempData, counter, until } from './fixtures/harness.mjs';

const tmp = tempData('mcp-connection');
const { ok, done } = counter();
const json = path.join(tmp, 'claude.json');
process.env.STEWARD_CLAUDE_JSON = json;
const servers = (s) => fs.writeFileSync(json, JSON.stringify({ mcpServers: s }));
const mcp = await import('../lib/mcp.js');
const { pidAlive } = await import('../lib/util.js');
const alive = (pid) => pidAlive(pid) && !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));

// ---- stdio: a grandchild (npx, a shell wrapper) goes too, also one that ignores SIGTERM ----
{
  const pids = path.join(tmp, 'pids');
  const script = path.join(tmp, 'server.mjs');
  fs.writeFileSync(script, `
    import { spawn } from 'node:child_process'; import fs from 'node:fs'; import readline from 'node:readline';
    const a = spawn('sleep', ['60'], { stdio: 'ignore' }), b = spawn('sh', ['-c', 'trap "" TERM; while :; do sleep 1; done'], { stdio: 'ignore' });
    fs.writeFileSync(${JSON.stringify(pids)}, a.pid + ' ' + b.pid);
    readline.createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
      if (m.id === 1) console.log(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'x', version: '1' } } }));
      if (m.id === 2) console.log(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{}, {}] } })); });`);
  servers({ s: { type: 'stdio', command: process.execPath, args: [script] } });
  const r = await mcp.test('s');
  ok(r.ok && r.tools === 2, 'stdio: the test passes', JSON.stringify(r));
  const kids = fs.readFileSync(pids, 'utf8').split(' ').map(Number);
  ok(await until(() => !kids.some((k) => { try { return alive(k); } catch { return false; } }), 5000), 'stdio: no child process of the server stays behind');
  servers({ s: { type: 'stdio', command: '/nonexistent/server' } });
  ok(/ENOENT/.test((await mcp.test('s')).error), 'stdio: a command that does not exist is an error, not a crash');
}

// ---- sse ----
{
  let stream = null, endpoint = '/messages?session=1';
  const seen = [];
  const srv = http.createServer((q, a) => {
    if (q.method === 'GET') { stream = a; a.writeHead(200, { 'content-type': 'text/event-stream' }); a.write(`: hello\r\n\r\nevent: endpoint\r\ndata: ${endpoint}\r\n\r\n`); return; }
    if (q.url !== '/messages?session=1') { a.writeHead(405).end(); return; }
    let t = ''; q.on('data', (d) => { t += d; }); q.on('end', () => {
      const m = JSON.parse(t); seen.push(`${m.method} ${q.headers.authorization}`); a.writeHead(202).end('Accepted');
      const result = m.method === 'initialize' ? { serverInfo: { name: 'old', version: '2' } } : { tools: [{}, {}, {}] };
      if (m.id) stream.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/sse`;
  servers({ e: { type: 'sse', url, headers: { authorization: 'Bearer t0ken' } } });
  const r = await mcp.test('e');
  ok(r.ok && r.tools === 3 && r.server === 'old 2', 'sse: a working server passes the test, with its number of tools', JSON.stringify(r));
  ok(seen.join() === ['initialize', 'notifications/initialized', 'tools/list'].map((m) => `${m} Bearer t0ken`).join(), 'sse: the questions carry the configured headers', seen.join());
  ok(await until(() => stream.destroyed || stream.closed, 3000), 'sse: the stream is closed after the test');
  endpoint = 'http://192.0.2.1/messages'; seen.length = 0;
  const x = await mcp.test('e');
  ok(!x.ok && /another host/.test(x.error) && !seen.length, 'sse: an address on another host is refused');
  servers({ e: { type: 'sse', url: url.replace('/sse', '/messages?session=1') } });
  srv.closeAllConnections(); srv.close();
  ok(!(await mcp.test('e')).ok, 'sse: a server that is gone fails');
}

// ---- archiving ----
{
  const { db } = await import('../lib/db.js');
  await import('../lib/agent.js');
  await import('../lib/send-later.js');
  const { candidates } = await import('../lib/archive.js');
  const old = Date.now() - 20 * 86400e3;
  const chat = (id, parent = null) => db.prepare('INSERT INTO conversations (id, title, created, updated, level, parent) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, old, old, 'read', parent);
  chat('plain'); chat('later'); chat('sent'); chat('top'); chat('below', 'top');
  const plan = (id, conversation, status) => db.prepare("INSERT INTO sendlater_items (id, conversation, text, at, kind, status, snap, created) VALUES (?, ?, 'x', ?, 'time', ?, '{}', ?)").run(id, conversation, Date.now() + 86400e3, status, old);
  plan('1', 'later', 'pending'); plan('2', 'sent', 'sent'); plan('3', 'below', 'pending');
  const c = candidates({ subDays: 1, mainDays: 14 });
  ok(c.chat.sort().join() === 'plain,sent', 'a chat with a message that is still to be sent (also in a sub-chat) is not archived', JSON.stringify(c));
}
done();
