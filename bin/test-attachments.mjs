// Test: body limit of the message route and total attachment size. Usage: node bin/test-attachments.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.STEWARD_MAX_MESSAGE_MB = '1';
process.env.STEWARD_ATTACHMENTS = fs.mkdtempSync(path.join(os.tmpdir(), 'att-'));
const { default: Fastify } = await import('fastify');
const att = await import('../lib/attachments.js');
let good = 0, bad = 0;
const ok = (c, n, x = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); };
const app = Fastify({ bodyLimit: 1024 * 1024 });
app.post('/api/conversations/:id/message', att.MESSAGE_ROUTE, async (_req, reply) => reply.code(401).send({ error: 'Not logged in.' })); // stand-in handler (the real one needs the DB)
const id = '00000000-0000-0000-0000-000000000000';
const post = (bytes) => app.inject({ method: 'POST', url: `/api/conversations/${id}/message`, headers: { 'content-type': 'application/json' },
  payload: JSON.stringify({ text: 'x', attachments: [{ name: 'a.bin', type: 'application/octet-stream', data: 'A'.repeat(bytes) }] }) });
const under = await post(att.BODY_LIMIT - 4096 - 2000);
ok(under.statusCode === 401, 'just under the limit passes the body check (401 = reaches the handler)', String(under.statusCode));
const over = await post(att.BODY_LIMIT + 10);
ok(over.statusCode === 413 && /too large/.test(over.json().error) && /MB/.test(over.json().error), 'just over the limit: 413 with a clear message', over.body.slice(0, 120));
ok(att.BODY_LIMIT < 3 * 1024 * 1024, 'BODY_LIMIT follows the env (1 MB total -> ~2.4 MB)', String(att.BODY_LIMIT));
const raw = (n) => Buffer.alloc(n, 1).toString('base64');
try { att.keepAttachments(id, [{ name: 'a', data: raw(700 * 1024) }, { name: 'b', data: raw(700 * 1024) }]); ok(false, 'total over MAX_TOTAL refused'); }
catch (e) { ok(/together/.test(e.message), 'total over MAX_TOTAL refused', e.message); }
ok(att.keepAttachments(id, [{ name: 'a', data: raw(500 * 1024) }, { name: 'b', data: raw(400 * 1024) }]).length === 2, 'total under MAX_TOTAL accepted');
fs.rmSync(process.env.STEWARD_ATTACHMENTS, { recursive: true, force: true });
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
