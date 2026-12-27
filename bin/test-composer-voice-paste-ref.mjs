// Composer part 2: @chat references + the chat_info tool (#99), long pastes as a text attachment (#100) and voice
// dictation through a self-hosted STT endpoint (#101). Usage: node bin/test-composer-voice-paste-ref.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { counter, makeUser } from './fixtures/harness.mjs';
import { isLongPaste, pasteName, toBase64, PASTE_CHARS, PASTE_LINES } from '../public/js/composer-paste-logic.js';
import { chatRefAt, filterChats, refLink, applyChatRef } from '../public/js/composer-chatref-logic.js';

const { ok, done } = counter();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'composer2-'));
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');

// ---- #100 paste logic ----
ok(!isLongPaste('x'.repeat(PASTE_CHARS)) && isLongPaste('x'.repeat(PASTE_CHARS + 1)), '#100 limit at 1500 characters');
ok(!isLongPaste('a\n'.repeat(PASTE_LINES - 1)) && isLongPaste('a\n'.repeat(PASTE_LINES + 1)), '#100 limit at 25 lines');
ok(!isLongPaste('short') && !isLongPaste(undefined) && !isLongPaste(5), '#100 short or missing text is not long');
ok(pasteName([]) === 'pasted-text.txt' && pasteName(['pasted-text.txt']) === 'pasted-text-2.txt' && pasteName(['pasted-text.txt', 'pasted-text-2.txt']) === 'pasted-text-3.txt', '#100 names do not collide');
const uni = 'héllo ✓ 日本\n'.repeat(500);
const enc = toBase64(uni);
ok(Buffer.from(enc.data, 'base64').toString('utf8') === uni && enc.size === Buffer.byteLength(uni), '#100 UTF-8 survives base64');
ok(toBase64('a'.repeat(300000)).size === 300000, '#100 big paste does not overflow the stack');

// ---- #99 reference logic ----
ok(JSON.stringify(chatRefAt('see @pro', 8)) === '{"start":4,"query":"pro"}', '#99 @query after a space');
ok(chatRefAt('@', 1)?.query === '' && chatRefAt('mail me@x', 9) === null && chatRefAt('a @b c', 6) === null, '#99 @ inside a word or followed by a space is no reference');
const list = [{ id: 'A', title: 'Proxmox backup' }, { id: 'B', title: 'Grafana panel' }, { id: 'C', title: 'Backup of pfSense' }];
ok(filterChats(list, 'back').map((c) => c.id).join() === 'A,C', '#99 filter on title');
ok(filterChats(list, 'back pf').map((c) => c.id).join() === 'C' && filterChats(list, '', 'A').map((c) => c.id).join() === 'B,C', '#99 all words must match; current chat left out');
ok(refLink({ id: 'X', title: 'a [b] c' }) === '[a b c](steward:chat/X)', '#99 brackets removed from the title');
const ap = applyChatRef('see @pro now', { start: 4, query: 'pro' }, 8, list[0]);
ok(ap.value === 'see [Proxmox backup](steward:chat/A)  now' && ap.caret === 4 + '[Proxmox backup](steward:chat/A) '.length, '#99 link replaces the @query');

// ---- #99 chat_info ----
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const { chatInfo, mayRead, TOTAL_CUT } = await import('../lib/chat-info.js');
const admin = makeUser(db, 'boss', 'admin'), alice = makeUser(db, 'alice', 'user'), bob = makeUser(db, 'bob', 'user');
const mk = (owner, title) => { const id = agent.fresh('ask', 'auto', '', { owner }); db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id); return id; };
const say = (id, role, text) => db.prepare('INSERT INTO messages (conversation, time, role, text) VALUES (?, ?, ?, ?)').run(id, Date.now(), role, text);
const a1 = mk(alice.id, 'Alice one'), a2 = mk(alice.id, 'Alice two'), b1 = mk(bob.id, 'Bob private plans'), ad = mk(admin.id, 'Admin chat');
say(a2, 'user', 'first question'); say(a2, 'assistant', 'the password: Hunter2xyz99 is stored'); say(a2, 'action', 'ACTION-NOISE');
for (let i = 0; i < 30; i++) say(a2, 'user', `filler ${i} ` + 'z'.repeat(900));
say(b1, 'user', 'bobs private message');
const own = chatInfo(a1, { chat: a2 });
ok(/Chat "Alice two"/.test(own) && /Level: ask/.test(own) && /Last 6 message/.test(own), '#99 own chat: title, level, last 6 by default', own.slice(0, 80));
ok(own.length <= TOTAL_CUT + 100, '#99 answer is capped', String(own.length));
ok(!/ACTION-NOISE/.test(own), '#99 only user and assistant messages');
const a3 = mk(alice.id, 'Alice secrets'); say(a3, 'assistant', 'the password: Hunter2xyz99 is stored');
const masked = chatInfo(a1, { chat: `steward:chat/${a3}` });
ok(!/Hunter2xyz99/.test(masked) && /\*\*\*/.test(masked), '#99 secrets masked; steward:chat/<id> link form accepted', masked.slice(-60));
ok(/Alice two/.test(chatInfo(a1, { chat: 'alice TWO' })), '#99 exact title, case-insensitive');
ok(chatInfo(a1, { chat: b1 }) === 'No such chat that you may read.', '#99 a stranger\'s chat by id: refused');
ok(chatInfo(a1, { chat: 'Bob private plans' }) === 'No such chat that you may read.' && chatInfo(a1, { chat: 'no such' }) === 'No such chat that you may read.', '#99 stranger\'s chat by title answers like a missing one');
ok(!/bobs private/.test(chatInfo(a1, { chat: b1 })) && chatInfo(a1, { chat: ad }) === 'No such chat that you may read.', '#99 nothing of a stranger or of the admin leaks to a user');
ok(/bobs private/.test(chatInfo(ad, { chat: b1 })), '#99 an admin chat may read any chat');
ok(!mayRead('', a2) && !mayRead(a1, '') && !mayRead(a1, 'x'), '#99 empty or unknown ids refused');
const sub = agent.fresh('ask', 'auto', '', { owner: null }); db.prepare('UPDATE conversations SET parent = ? WHERE id = ?').run(a1, sub);
ok(mayRead(sub, a2) && !mayRead(sub, b1), '#99 a sub-chat takes the owner of its parent');

// over the real MCP socket
const handle = await agent.startPermission({ socket: path.join(tmp, 'tool.sock') });
const ask = (conversation, args, name = 'chat_info') => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'permission-mcp.mjs')], { env: { ...process.env, STEWARD_CONVERSATION: conversation, STEWARD_SOCKET: path.join(tmp, 'tool.sock') } });
  let buf = '';
  p.stdout.on('data', (d) => { buf += d; const m = buf.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.id === 2); if (m) { p.kill(); resolve(m.result.content[0].text); } });
  p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })}\n`);
});
ok(/Chat "Alice two"/.test(await ask(a1, { chat: a2 })), '#99 tool over the socket: own chat');
ok(await ask(a1, { chat: b1 }) === 'No such chat that you may read.', '#99 tool over the socket: stranger refused');
ok(/Unknown/.test(await ask('no-such-chat', { chat: a2 })), '#99 tool over the socket: unknown calling chat refused');
handle.close?.();

// ---- #101 voice ----
const calls = [];
const stt = http.createServer((req, res) => {
  const parts = []; req.on('data', (d) => parts.push(d));
  req.on('end', () => { const body = Buffer.concat(parts); calls.push({ type: req.headers['content-type'], size: body.length, hasFile: /name="file"/.test(body.toString('latin1')) }); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ text: ' hello world ' })); });
});
await new Promise((r) => { stt.listen(0, '127.0.0.1', () => r(undefined)); });
const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (stt.address()).port}/inference`;
const { config } = await import('../lib/config.js');
const V = await import('../lib/voice.js');
ok(!V.enabled() && config.voice.stt_url === null, '#101 off by default');
const refused = await V.transcribe(Buffer.from('abc'), 'audio/webm').catch((e) => e);
ok(refused.status === 404 && calls.length === 0, '#101 off: refused, nothing sent anywhere');
config.voice.stt_url = url; config.voice.max_mb = 1;
const r1 = await V.transcribe(Buffer.alloc(2000, 1), 'audio/webm;codecs=opus');
ok(r1.text === 'hello world' && calls.length === 1 && calls[0].hasFile && /multipart\/form-data/.test(calls[0].type), '#101 forwards multipart, returns trimmed text');
ok((await V.transcribe(Buffer.alloc(2000), 'text/html').catch((e) => e)).status === 415, '#101 non-audio type refused');
ok((await V.transcribe(Buffer.alloc(1024 * 1024 + 1), 'audio/webm').catch((e) => e)).status === 413, '#101 over the size cap refused');
ok((await V.transcribe(Buffer.alloc(0), 'audio/webm').catch((e) => e)).status === 400, '#101 empty recording refused');
ok(calls.length === 1, '#101 refused clips never reach the STT server');
config.voice.stt_url = 'http://127.0.0.1:1/x'; config.voice.timeout_ms = 2000;
ok((await V.transcribe(Buffer.alloc(10), 'audio/webm').catch((e) => e)).status === 502, '#101 unreachable STT server: 502');
config.voice.stt_url = url;

const { default: Fastify } = await import('fastify');
const as = (role) => (_req, reply) => { if (role) return { role, name: 'u' }; reply.code(401).send({ error: 'Not logged in.' }); return null; };
for (const role of [null]) {
  const app = Fastify(); V.routes(app, as(role));
  ok((await app.inject({ url: '/api/voice/status' })).statusCode === 401, '#101 status needs a login');
  ok((await app.inject({ method: 'POST', url: '/api/voice/transcribe', headers: { 'content-type': 'audio/webm' }, payload: Buffer.alloc(100) })).statusCode === 401 && calls.length === 1, '#101 transcribe needs a login; nothing forwarded');
}
{
  const app = Fastify(); V.routes(app, as('user'));
  ok(JSON.parse((await app.inject({ url: '/api/voice/status' })).body).enabled === true, '#101 status: enabled');
  const r = await app.inject({ method: 'POST', url: '/api/voice/transcribe', headers: { 'content-type': 'audio/webm;codecs=opus' }, payload: Buffer.alloc(500, 2) });
  ok(r.statusCode === 200 && JSON.parse(r.body).text === 'hello world', '#101 route end to end', r.body.slice(0, 80));
  const big = await app.inject({ method: 'POST', url: '/api/voice/transcribe', headers: { 'content-type': 'audio/webm' }, payload: Buffer.alloc(1024 * 1024 + 10) });
  ok(big.statusCode === 413, '#101 route: body over the cap = 413', String(big.statusCode));
  const json = await app.inject({ method: 'POST', url: '/api/voice/transcribe', headers: { 'content-type': 'application/json' }, payload: '{}' });
  ok(json.statusCode !== 200, '#101 route: a JSON body is not audio', String(json.statusCode));
}
stt.close();
fs.rmSync(tmp, { recursive: true, force: true });
done();
