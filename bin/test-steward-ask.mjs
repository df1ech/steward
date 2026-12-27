// `steward-ask` (#120): argument parsing, the prompt with piped input and the JSON-schema instruction, JSON extraction
// and the small schema check, then the real CLI (bin/steward-ask.mjs) against the API-key hooks on a local listener,
// with a fake Claude CLI. Usage: node bin/test-steward-ask.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeFakeClaude, useFakeClaude } from './fixtures/fake-claude.mjs';
import { counter, makeUser } from './fixtures/harness.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-ask-'));
const answerFile = path.join(tmp, 'answer.txt');
const fake = writeFakeClaude(tmp, { answerFile, turnsLog: path.join(tmp, 'turns.log') });
useFakeClaude(fake, tmp);
process.env.STEWARD_API_KEYS = 'true'; // nosemgrep: node_api_key — a feature switch, not a key
const { ok, done } = counter();

const C = await import('../lib/ask-client.js');

// ---- lib/ask-client.js ----
const o = C.parseArgs(['-p', 'hi', '--level', 'ask', '--timeout', '5'], { STEWARD_URL: 'https://steward.example.lan', STEWARD_API_KEY: 'k' }); // nosemgrep: node_api_key — a dummy value for the parser test
ok(o.prompt === 'hi' && o.level === 'ask' && o.timeoutS === 5 && o.key === 'k', 'parseArgs reads flags and environment');
for (const bad of [['--level', 'all'], ['--level', 'plan'], ['--bogus'], ['-p']]) {
  let threw = false; try { C.parseArgs(bad, { STEWARD_URL: 'https://x' }); } catch { threw = true; }
  ok(threw, `parseArgs refuses ${bad.join(' ')}`);
}
let threw = false; try { C.parseArgs(['-p', 'x'], {}); } catch { threw = true; }
ok(threw, 'parseArgs needs a URL');
// The key goes along as a Bearer header: http:// only to this machine itself (steward #495).
for (const url of ['http://steward.example.lan', 'http://192.0.2.10:8443', 'http://localhost.evil.example', 'http://127.0.0.1@evil.example/', 'http://127.0.0.1.evil.example', 'HTTP://x', 'ftp://x', 'steward.example.lan', 'http://']) {
  let why = ''; try { C.parseArgs(['-p', 'x', '--url', url], {}); } catch (e) { why = e.message; }
  ok(/https:/.test(why), `parseArgs refuses ${url}`, why);
}
for (const url of ['https://steward.example.lan', 'HTTPS://steward.example.lan:8443/', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000/']) ok(C.parseArgs(['-p', 'x', '--url', url], {}).url === url, `parseArgs takes ${url}`);
const schema = { type: 'object', required: ['ok', 'disks'], additionalProperties: false, properties: { ok: { type: 'boolean' }, disks: { type: 'integer' }, state: { enum: ['green', 'red'] } } };
const p = C.buildPrompt('Check the disks', 'log line 1\n', schema);
ok(p.startsWith('Check the disks\n\nlog line 1') && p.includes('ONLY one JSON value') && p.includes('"required":["ok","disks"]'), 'buildPrompt: question, piped input, schema instruction');
ok(C.extractJson('{"a":1}').value.a === 1 && C.extractJson('```json\n{"a":2}\n```').value.a === 2 && C.extractJson('Sure! {"a":1}').error, 'extractJson: bare or one fence, no prose');
ok(C.validate(schema, { ok: true, disks: 2 }).length === 0, 'validate: a matching value');
ok(C.validate(schema, { ok: 'yes', disks: 2.5, extra: 1 }).length === 3, 'validate: wrong types and an extra field', JSON.stringify(C.validate(schema, { ok: 'yes', disks: 2.5, extra: 1 })));
ok(C.validate(schema, { ok: true }).some((x) => /missing disks/.test(x)) && C.validate(schema, { ok: true, disks: 1, state: 'blue' }).length === 1, 'validate: required and enum');
ok(C.validate({ type: 'array', items: { type: 'number' }, minItems: 1 }, []).length === 1 && C.validate({ type: 'array', items: { type: 'number' } }, [1, 'x']).length === 1, 'validate: arrays');
// ask() with a fake fetch: the level goes along, a timeout gives exit 4.
const sent = [];
const fakeFetch = (answer, doneAfter = 1) => { let polls = 0; return async (url, init) => { sent.push({ url: String(url), init }); const j = String(url).endsWith('/api/hooks/ask') ? { conversation: 'c1' } : (++polls >= doneAfter ? { done: true, status: 'done', answer } : { done: false, status: 'busy' }); return { ok: true, status: 200, json: async () => j }; }; };
let r = await C.ask({ ...o, level: 'ask' }, { prompt: 'q' }, { fetch: fakeFetch('plain'), sleep: async () => {}, pollMs: 0 });
ok(r.code === 0 && r.out === 'plain' && JSON.parse(sent[0].init.body).level === 'ask' && sent[0].init.headers.authorization === 'Bearer k', 'ask: plain answer, level and Bearer key sent');
r = await C.ask(o, { prompt: 'q', schema }, { fetch: fakeFetch('{"ok":true}'), sleep: async () => {}, pollMs: 0 });
ok(r.code === C.EXIT.invalid && /missing disks/.test(r.err), 'ask: an answer outside the schema gives exit 3');
let t = 0;
r = await C.ask({ ...o, timeoutS: 1 }, { prompt: 'q' }, { fetch: fakeFetch('x', 1e9), sleep: async () => { t += 600; }, now: () => t, pollMs: 0 });
ok(r.code === C.EXIT.timeout, 'ask: no answer in time gives exit 4');
// #783: a server that takes the connection and then says nothing; --timeout still ends the run.
{
  const silent = async (behave) => {
    const server = http.createServer(behave);
    await new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(null)));
    const begin = Date.now();
    const r = await C.ask({ ...o, url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`, timeoutS: 1.5 }, { prompt: 'q' }, { pollMs: 50 });
    server.closeAllConnections(); server.close();
    return { out: undefined, err: undefined, ...r, ms: Date.now() - begin };
  };
  const json = (res, j) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  const isAsk = (req) => req.url.endsWith('/ask');
  for (const [name, behave] of /** @type {[string, (req: any, res: any) => void][]} */ ([
    ['never answers the question', () => {}],
    ['sends headers but no body', (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{'); }],
    ['takes the question and then falls silent', (req, res) => { if (isAsk(req)) json(res, { conversation: 'c1' }); }],
    ['starts an answer to a poll and stops halfway', (req, res) => { if (isAsk(req)) json(res, { conversation: 'c1' }); else { res.writeHead(200); res.write('{"do'); } }],
    ['stays busy', (req, res) => json(res, isAsk(req) ? { conversation: 'c1' } : { done: false, status: 'busy' })],
  ])) {
    const r = await silent(behave);
    ok(r.code === C.EXIT.timeout && r.ms >= 1000 && r.ms < 6000, `#783 a server that ${name}: exit 4 after --timeout`, `${r.code} after ${r.ms} ms: ${r.err}`);
  }
  let polls = 0;
  const back = await silent((req, res) => { if (isAsk(req)) json(res, { conversation: 'c1' }); else if (++polls < 3) req.socket.destroy(); else json(res, { done: true, status: 'done', answer: 'late' }); });
  ok(back.code === 0 && back.out === 'late', '#783 control: a lost connection is asked again', JSON.stringify(back));
}
ok((await C.ask({ ...o, key: '' }, { prompt: 'q' }, {})).code === C.EXIT.usage, 'ask: no key = usage error');

// ---- the real CLI against the hooks ----
const { db } = await import('../lib/db.js');
const keys = await import('../lib/api-keys-store.js');
const hooks = await import('../lib/api-hooks.js');
const { default: Fastify } = await import('fastify');
const alice = makeUser(db, 'alice', 'user');
const { key } = keys.createKey({ name: 'cli', owner: alice.id, scope: { chat: true, level: 'read' } });
const app = Fastify();
hooks.hookRoutes(app);
await app.listen({ port: 0, host: '127.0.0.1' });
const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (app.server.address()).port}`;
const keyFile = path.join(tmp, 'key'); fs.writeFileSync(keyFile, `${key}\n`, { mode: 0o600 });
const schemaFile = path.join(tmp, 'schema.json'); fs.writeFileSync(schemaFile, JSON.stringify(schema));
const cli = (args, input = '') => new Promise((resolve) => {
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, STEWARD_URL: url }; delete env.STEWARD_API_KEY;
  const c = spawn(process.execPath, [path.join(import.meta.dirname, 'steward-ask.mjs'), ...args], { env });
  let out = '', err = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code) => resolve({ code, out, err }));
  c.stdin.end(input);
});
fs.writeFileSync(answerFile, '```json\n{"ok": true, "disks": 3}\n```');
r = await cli(['--key-file', keyFile, '--schema', schemaFile, '-p', 'How many disks?'], 'extra context');
ok(r.code === 0 && JSON.parse(r.out).disks === 3, 'CLI: schema answer printed as validated JSON', `${r.code} ${r.err.slice(0, 120)}`);
const chat = db.prepare("SELECT id, owner_user_id, level FROM conversations WHERE title LIKE '🔑 cli%' ORDER BY created DESC").get();
ok(chat?.owner_user_id === alice.id && chat.level === 'read', 'CLI: the chat belongs to the key owner at Reading free');
const q = db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'user'").get(chat.id)?.text || '';
ok(q.includes('How many disks?') && q.includes('extra context'), 'CLI: piped input is appended to the question');
fs.writeFileSync(answerFile, 'There are three disks.');
r = await cli(['--key-file', keyFile, '--schema', schemaFile, '-p', 'How many disks?']);
ok(r.code === 3 && /not JSON/.test(r.err), 'CLI: prose instead of JSON gives exit 3');
r = await cli(['--key-file', keyFile, '-p', 'Plain question']);
ok(r.code === 0 && r.out.trim() === 'There are three disks.', 'CLI: plain answer');
r = await cli(['--key-file', keyFile, '--level', 'all', '-p', 'x']);
ok(r.code === 64, 'CLI: --level all is a usage error');
fs.writeFileSync(keyFile, 'stw_000000000000_' + 'c'.repeat(43));
r = await cli(['--key-file', keyFile, '-p', 'x']);
ok(r.code === 1 && /Invalid or revoked/.test(r.err), 'CLI: a wrong key fails');

await app.close();
done();
