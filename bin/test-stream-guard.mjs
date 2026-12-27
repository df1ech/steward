// Live stream write guard (lib/stream-guard.js): a client that does not read is closed, others keep their events.
// Usage: node bin/test-stream-guard.mjs
import './fixtures/env.mjs';
import http from 'node:http';
import net from 'node:net';
import { guardStream } from '../lib/stream-guard.js';
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHUNK = 'x'.repeat(256 * 1024);

async function scenario(options) {
  const conns = new Map(); // id -> { guard, res, closedAt, firstFalse, falses, onClose }
  const server = http.createServer((req, res) => {
    const id = req.url.slice(1);
    const c = { res, falses: 0, firstFalse: null, closedAt: null, onClose: 0, writes: 0 };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    c.guard = guardStream(res, { ...options, onClose: () => { c.onClose++; c.closedAt = Date.now(); } });
    c.send = (text) => { c.writes++; const r = c.guard.write(text); if (!r) { c.falses++; c.firstFalse ??= Date.now(); } return r; };
    conns.set(id, c);
    res.on('close', () => { c.closedAt ??= Date.now(); c.sockClosed = true; });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const client = (id, reading) => new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`GET /${id} HTTP/1.1\r\nHost: x\r\n\r\n`));
    let bytes = 0, ended = false;
    s.on('data', (d) => { bytes += d.length; }); s.on('close', () => { ended = true; }); s.on('error', () => {});
    if (!reading) s.pause();
    const info = () => ({ bytes, ended });
    s.once('connect', () => resolve({ socket: s, info }));
  });
  return { conns, server, client, stop: () => { for (const c of conns.values()) c.res.destroy(); server.close(); } };
}

// 1) not-reading client is closed by the timer; a second client keeps getting events; repeated false-writes do not move the timer
{
  const t = await scenario({ maxBuffered: 1e9, drainWaitMs: 200 });
  await client0(t, 'dead', false); const live = await client0(t, 'live', true);
  const d = t.conns.get('dead'), l = t.conns.get('live');
  const start = Date.now();
  while (Date.now() - start < 1500 && !d.sockClosed) { d.send('data: a\n\n' + CHUNK); l.send('data: b\n\n'); await sleep(5); }
  await sleep(100);
  ok(d.sockClosed && d.onClose === 1, 'client that does not read is closed (onClose once)', `after ${d.closedAt - start} ms, ${d.falses} false-writes`);
  ok(d.firstFalse && d.closedAt - d.firstFalse < 200 + 150, 'closed 200 ms after the FIRST false-write although more false-writes followed', `${d.closedAt - d.firstFalse} ms, falses ${d.falses}`);
  ok(d.falses > 3, 'there were repeated false-writes', String(d.falses));
  ok(!l.sockClosed && live.info().bytes > 100 && !live.info().ended, 'second client still open and receiving', `${live.info().bytes} bytes`);
  const before = live.info().bytes; l.send('data: after\n\n'); await sleep(50);
  ok(live.info().bytes > before, 'second client gets events after the first was closed');
  ok(d.guard.write('data: late\n\n') === false && d.writes < 1000, 'write on a closed guard is a no-op');
  t.stop();
}
// 2) buffer limit closes at once
{
  const t = await scenario({ maxBuffered: 64 * 1024, drainWaitMs: 60000 });
  await client0(t, 'dead', false);
  const d = t.conns.get('dead'); const start = Date.now();
  while (Date.now() - start < 3000 && !d.sockClosed) { d.send(CHUNK); await sleep(2); }
  ok(d.sockClosed && d.onClose === 1, 'writableLength above the limit closes the connection', `${d.closedAt - start} ms`);
  t.stop();
}
// 3) a healthy (slow but reading) client stays open longer than the wait time
{
  const t = await scenario({ maxBuffered: 4 * 1024 * 1024, drainWaitMs: 200 });
  const s = await client0(t, 'ok', true); const c = t.conns.get('ok'); const start = Date.now();
  while (Date.now() - start < 1000) { c.send(CHUNK); await sleep(20); }
  ok(!c.sockClosed && !s.info().ended && c.onClose === 0, 'reading client stays open for 1 s with 200 ms wait', `${c.falses} false-writes, ${s.info().bytes} bytes`);
  t.stop();
}
function client0(t, id, reading) { return t.client(id, reading).then((s) => new Promise((r) => { const w = setInterval(() => { if (t.conns.has(id)) { clearInterval(w); r(s); } }, 5); })); }
console.log(`\n${good} OK, ${bad} FAIL`); process.exit(bad ? 1 : 0);
