#!/usr/bin/env node
// Deny with a reason (#145): POST /api/permission/:id with { allow: false, reason } passes the reason to Claude as the
// deny message on the real permission socket. The route caps it at 500 code points (no half emoji), answers 400 for a
// reason that is not text, and still accepts a missing or null reason (old clients) as a plain deny.
// Usage: node bin/test-deny-reason.mjs   (throwaway database, own permission socket, fastify.inject, no network)
import './fixtures/env.mjs';
import path from 'node:path';
import net from 'node:net';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';

const tmp = tempData('deny-reason');
const SOCKET = path.join(tmp, 'run', 'perm.sock');
process.env.STEWARD_PERMISSION = SOCKET;
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const { routes: chatRoutes, denyReason, DENY_REASON_MAX } = await import('../lib/chat-routes.js');
const { default: Fastify } = await import('fastify');
const server = await agent.startPermission({ socket: SOCKET });
const app = Fastify();
chatRoutes(app);
await app.ready();

const admin = makeUser(db, 'boss', 'admin');
const chat = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
const asked = [];
agent.subscribe((e) => { if (e.kind === 'permission') asked.push(e.data); });

// A write action in an 'ask' chat opens the dialog; → { id, answer } where answer resolves with the socket's answer.
let seq = 0;
async function ask() {
  const before = asked.length;
  const c = net.connect(SOCKET);
  let buf = '';
  const answer = new Promise((resolve, reject) => {
    c.on('data', (d) => { buf += d; if (buf.includes('\n')) { c.end(); resolve(JSON.parse(buf).answer); } });
    c.on('error', reject);
  });
  c.write(`${JSON.stringify({ id: ++seq, conversation: chat, tool_name: 'Bash', input: { command: 'rm -f /tmp/some-file' } })}\n`);
  for (let i = 0; i < 300 && asked.length <= before; i++) await new Promise((r) => setTimeout(r, 10));
  return { id: asked[asked.length - 1]?.id, answer, opened: asked.length > before };
}
const post = (id, payload) => app.inject({ method: 'POST', url: `/api/permission/${id}`, payload, headers: { cookie: admin.cookie, 'content-type': 'application/json' } });
const lastLine = () => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system' ORDER BY rowid DESC LIMIT 1").get(chat)?.text || '';

// 1. The reason arrives in Claude's deny answer and in the chat line.
let q = await ask();
ok(q.opened, 'the write action opens the permission dialog');
let res = await post(q.id, { allow: false, reason: 'use mv to /tmp/trash instead' });
let a = await q.answer;
ok(res.statusCode === 200, 'deny with a reason is accepted', String(res.statusCode));
ok(a.behavior === 'deny' && a.message.includes('use mv to /tmp/trash instead'), 'the reason reaches Claude as the deny message', a.message);
ok(lastLine().includes('use mv to /tmp/trash instead'), 'the chat line shows the reason', lastLine());

// 2. A reason of 2000 characters (emoji, two UTF-16 units each) is cut to 500 code points, not in half an emoji.
q = await ask();
res = await post(q.id, { allow: false, reason: '😀'.repeat(2000) });
a = await q.answer;
const sent = Array.from(a.message).filter((ch) => ch === '😀').length;
ok(res.statusCode === 200, 'a too long reason is accepted (and capped)', String(res.statusCode));
ok(sent === DENY_REASON_MAX && DENY_REASON_MAX === 500, 'the reason is capped at 500 characters', String(sent));
ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(a.message), 'no half emoji (lone surrogate) in the message');

// 3. Old clients: no reason or null → the plain deny text, as before.
for (const body of [{ allow: false }, { allow: false, reason: null }, { allow: false, reason: '   ' }]) {
  q = await ask();
  res = await post(q.id, body);
  a = await q.answer;
  ok(res.statusCode === 200 && a.message === 'The user denied this action.', `deny without reason works (${JSON.stringify(body)})`, a.message);
}

// 4. A reason that is not text is refused with 400 and decides nothing; the question stays open.
q = await ask();
for (const reason of [123, ['x'], { x: 1 }, true]) {
  res = await post(q.id, { allow: false, reason });
  ok(res.statusCode === 400, `reason of type ${Array.isArray(reason) ? 'array' : typeof reason} gives 400`, String(res.statusCode));
}
ok(agent.permissionChat(q.id) === chat, 'after a 400 the question is still open');
res = await post(q.id, { allow: false });
await q.answer;

// 5. Allow ignores a reason (it is only a deny message), and the pure helper agrees with the route.
q = await ask();
res = await post(q.id, { allow: true, reason: 'ignored' });
a = await q.answer;
ok(res.statusCode === 200 && a.behavior === 'allow', 'allow with a stray reason still allows', JSON.stringify(a).slice(0, 80));
ok(denyReason({ reason: ` ${'a'.repeat(600)} ` }).length === 500 && denyReason({}) === null && denyReason({ reason: 5 }) === undefined, 'denyReason(): cap, missing, wrong type');

await app.close();
await server.close();
done();
