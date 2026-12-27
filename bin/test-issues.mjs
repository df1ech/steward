// gemini-review: skip  (fake tokens for the fake Forgejo on purpose)
// Report bug / Request feature: the Forgejo client against a fake Forgejo server, POST /api/issues (validation,
// repo list, masking, labels, attachment, rate limit, failure path), the pre-filled context and the chat ownership of it.
// Usage: node bin/test-issues.mjs   (throwaway database and credential folder, fake Forgejo on a loopback port)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';
import { fakeForgejo, FAKE_TOKEN } from './fixtures/forgejo-fake.mjs';
const tmp = tempData('issues');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const TOKEN = FAKE_TOKEN;

// Fake Forgejo: records every request; `mode` switches the answer of POST issues.
const labels = [{ id: 7, name: 'bug' }];
let nextLabel = 20, mode = 'ok';
const fake = await fakeForgejo('issues', (req, { path: u, raw, json }) => {
  if (req.method === 'GET' && u.endsWith('/labels')) return json(200, labels);
  if (req.method === 'POST' && u.endsWith('/labels')) { const l = { id: nextLabel++, name: JSON.parse(raw.toString()).name }; labels.push(l); return json(201, l); }
  if (req.method === 'POST' && u.endsWith('/issues')) {
    if (mode === 'deny') return json(403, { message: 'token does not have write:issue' });
    return json(201, { number: 42, html_url: `http://forgejo.test/${u.split("/")[4]}/${u.split("/")[5]}/issues/42` });
  }
  if (req.method === 'POST' && u.endsWith('/assets')) return mode === 'noasset' ? json(500, { message: 'disk' }) : json(201, { browser_download_url: 'http://forgejo.test/a.png' });
  return json(404, { message: 'no' });
});
const { seen } = fake;

const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const issues = await import('../lib/issues.js');
const agent = await import('../lib/agent.js');
const { roleHook } = await import('../lib/roles.js');
const { routes: chatRoutes } = await import('../lib/chat-routes.js');
const { default: Fastify } = await import('fastify');
const { config } = await import('../lib/config.js');

ok(config.forgejo.active && config.forgejo.default_repo === 'projecten/steward', 'config: active, default repo is the first one');

const app = Fastify();
app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
chatRoutes(app);
await app.ready();
const alice = makeUser(db, 'alice', 'user');
const bob = makeUser(db, 'bob', 'user');
const call = (who, method, url, payload) => app.inject({ method, url, payload, headers: { ...(who ? { cookie: who.cookie } : {}), 'content-type': 'application/json' } });
const post = (who, payload) => call(who, 'POST', '/api/issues', payload);
const issueCalls = () => seen.filter((x) => x.method === 'POST' && x.url.endsWith('/issues'));

// Settings for the page.
let r = await call(alice, 'GET', '/api/issues/config');
ok(r.statusCode === 200 && r.json().enabled && r.json().repos.length === 2 && r.json().defaultRepo === 'projecten/steward', 'config route: enabled, repos, default');
ok((await call(null, 'GET', '/api/issues/config')).statusCode === 401, 'config route needs a login');
ok((await post(null, { type: 'bug', title: 'x' })).statusCode === 401, 'create needs a login');

// Validation: nothing reaches Forgejo.
const bad = [
  [{ type: 'bug', title: '' }, 'empty title'], [{ type: 'idea', title: 'x' }, 'unknown type'], [{ type: 'bug', title: 'x', repo: 'evil/other' }, 'repo outside the list'],
  [{ type: 'bug', title: 'x'.repeat(201) }, 'long title'], [{ type: 'bug', title: 'x', screenshot: { type: 'text/html', data: 'AAAA' } }, 'screenshot type'],
  [{ type: 'bug', title: 'x', screenshot: { type: 'image/png', data: '' } }, 'empty screenshot'],
];
for (const [b, name] of bad) { r = await post(alice, b); ok(r.statusCode === 400, `refused: ${name}`, String(r.statusCode)); }
ok(seen.length === 0, 'refused requests never reach Forgejo');

// A bug with a secret in title and text, an attachment and "let Claude investigate".
const leaked = 'password=hunter2hunter2x9';
r = await post(alice, { type: 'bug', repo: 'projecten/homelab-tools', title: `Crash ${leaked}`, body: `Details\n${leaked}\nBearer abcdefghijklmnopqrstuvwxyz0123`, investigate: true, screenshot: { name: 'a b.png', type: 'image/png', data: Buffer.from('PNGDATA').toString('base64') } });
const a = r.json();
ok(r.statusCode === 200 && a.number === 42 && a.url.endsWith('/projecten/homelab-tools/issues/42') && a.attachment === true, 'bug created with attachment', r.body.slice(0, 120));
ok(/Investigate projecten\/homelab-tools#42/.test(a.prompt || '') && a.prompt.includes(a.url), 'investigate: prompt names the issue and its link');
const created = issueCalls()[0];
const sentBody = JSON.parse(created.raw.toString());
ok(created.auth === `token ${TOKEN}` && seen.every((x) => x.auth === `token ${TOKEN}`), 'token only in the Authorization header');
ok(!created.raw.includes('hunter2') && !created.raw.includes('abcdefghijklmnopqrstuvwxyz0123') && sentBody.title.includes('***'), 'secrets in title and body are masked before they leave');
ok(sentBody.labels.length === 2 && sentBody.labels.includes(7) && labels.some((l) => l.name === 'onderzoek' && sentBody.labels.includes(l.id)), 'labels: bug exists, onderzoek was created, both on the issue');
const asset = seen.find((x) => x.url.includes('/assets'));
ok(asset?.type.startsWith('multipart/form-data') && asset.raw.includes('PNGDATA') && asset.url.includes('/issues/42/assets'), 'screenshot uploaded as multipart attachment');
ok(!JSON.stringify(a).includes(TOKEN), 'answer to the page never holds the token');

// Feature without investigate: label only "feature", created on demand.
seen.length = 0;
r = await post(alice, { type: 'feature', title: 'Nice thing', body: 'please' });
ok(r.statusCode === 200 && !r.json().prompt && r.json().repo === 'projecten/steward' && issueCalls()[0].url.includes('/repos/projecten/steward/issues'), 'feature: default repo, no investigate prompt');
ok(labels.some((l) => l.name === 'feature') && JSON.parse(issueCalls()[0].raw.toString()).labels.length === 1, 'feature label created on demand, one label');

// Failure paths: Forgejo refuses → 502 with the reason, no token; attachment failure keeps the issue.
mode = 'deny';
r = await post(alice, { type: 'bug', title: 'will fail', body: 'keep this text' });
ok(r.statusCode === 502 && /HTTP 403/.test(r.json().error) && !r.body.includes(TOKEN), 'refusal by Forgejo: 502 with reason, page can keep the text', r.body.slice(0, 100));
mode = 'noasset';
r = await post(alice, { type: 'bug', title: 'asset fails', screenshot: { type: 'image/png', data: Buffer.from('x').toString('base64') } });
ok(r.statusCode === 200 && r.json().number === 42 && r.json().attachment === false, 'attachment failure: the issue is still reported as created');
mode = 'ok';

// Rate limit: 10 per user per window; another user is unaffected.
issues.resetRate();
let last;
for (let i = 0; i < 10; i++) last = await post(bob, { type: 'bug', title: `n${i}` });
ok(last.statusCode === 200, 'ten issues in the window are fine');
r = await post(bob, { type: 'bug', title: 'eleventh' });
ok(r.statusCode === 429, 'the eleventh is rate limited', String(r.statusCode));
ok((await post(alice, { type: 'bug', title: 'other user' })).statusCode === 200, 'the limit is per user');
ok(issues.rateLimited('u', 0) === false && issues.rateLimited('u', 1) === false, 'rateLimited counts per user');

// Origin: the global hook of server.js refuses a foreign Origin before any route; checked on the real hook there.
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
ok(/req\.headers\.origin !== ORIGIN/.test(serverSrc), 'server.js origin check applies to every non-GET request, including /api/issues');

// Context: version, browser, chat, errors, journal only for admins, masked; foreign chats answer 404.
const chat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const ctx = (who, body) => call(who, 'POST', '/api/issues/context', body);
r = await ctx(alice, { conversation: chat, errors: ['boom', `failed token=abcdef123456789012`], browser: { ua: 'UA/1', page: '/' }, journal: true }); // gitleaks:allow (made-up value)
const text = r.json().text || '';
ok(r.statusCode === 200 && /Steward version: \d/.test(text) && text.includes('UA/1') && text.includes(`Chat: ${chat}`) && text.includes('boom'), 'context holds version, browser, chat and UI errors');
ok(!text.includes('abcdef123456789012') && !text.includes('Journal'), 'context is masked; a user gets no journal');
r = await ctx(bob, { conversation: chat });
ok(r.statusCode === 404, 'context of someone else\'s chat answers 404');
const lines = await issues.bugContext({ journal: true }, { admin: true, journalLines: async () => ['{"level":50,"msg":"x token=zzzzzzzzzzzzzz123"}'] });
ok(lines.includes('### Journal') && !lines.includes('zzzzzzzzzzzzzz123'), 'admin context holds the journal, masked');

// Without a token the feature is off and creating is refused.
fs.rmSync(path.join(String(process.env.CREDENTIALS_DIRECTORY), 'forgejo-token'));
ok(!issues.settings().enabled && (await post(alice, { type: 'bug', title: 'x' })).statusCode === 503, 'no token: buttons off, create refused with 503');
fake.close();
done();
