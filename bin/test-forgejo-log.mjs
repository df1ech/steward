// gemini-review: skip  (fake tokens for the fake Forgejo on purpose)
// #826: on Forgejo everything stands under the account of Steward; the history says which user did it. Every write (create an
// issue, attach a screenshot, comment, close) leaves a line with user, action, repository and number, a failed one too, and
// never the text (lib/forgejo-log.js). Also the tickets of a code review.
// Usage: node bin/test-forgejo-log.mjs   (throwaway database, fake Forgejo on a loopback port)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';
import { fakeForgejo } from './fixtures/forgejo-fake.mjs';
const tmp = tempData('forgejo-log');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();

let broken = []; // the ends of the addresses that answer 500
let known = []; // the tickets that exist already
const fake = await fakeForgejo('fl', (req, { path: u, json }) => {
  if (broken.some((x) => x === `${req.method} ${u.split('/').pop()}`)) return json(500, { message: 'disk full' });
  if (req.method === 'GET' && u.endsWith('/projecten/steward')) return json(200, { private: true });
  if (req.method === 'GET' && u.endsWith('/issues')) return json(200, known);
  if (u.endsWith('/labels')) return json(req.method === 'GET' ? 200 : 201, req.method === 'GET' ? [{ id: 7, name: 'bug' }] : { id: 8, name: 'x' });
  if (req.method === 'POST' && u.endsWith('/issues')) return json(201, { number: 42, html_url: 'http://forgejo.test/42' });
  if (req.method === 'POST' && u.endsWith('/assets')) return json(201, { browser_download_url: 'http://forgejo.test/a.png' });
  if (req.method === 'POST' && u.endsWith('/comments')) return json(201, { html_url: 'http://forgejo.test/c/1' });
  if (req.method === 'PATCH') return json(201, { number: 5, state: 'closed' });
  return json(404, { message: 'no' });
});
const { app, db } = await chatApp();
const root = makeUser(db, 'root', 'admin'), alice = makeUser(db, 'alice', 'user');
const post = (who, url, payload) => app.inject({ method: 'POST', url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json' } });
const REPO = 'projecten/steward', TEXT = 'words of the reporter';
const lines = () => db.prepare("SELECT text, details FROM events WHERE kind = 'forgejo' ORDER BY id").all().map((r) => ({ text: r.text, ...JSON.parse(r.details || '{}') }));
const shot = { name: 'a.png', type: 'image/png', data: Buffer.from('png').toString('base64') };

const ISSUE = { type: 'bug', title: `Title: ${TEXT}`, body: TEXT };
for (const [name, who, url, body, down, want] of /** @type {[string, any, string, any, string[], string[]][]} */ ([
  ['a user creates an issue', alice, '/api/issues', ISSUE, [], ['alice create 42']],
  ['with a screenshot', alice, '/api/issues', { ...ISSUE, screenshot: shot }, [], ['alice create 42', 'alice attach 42']],
  ['an admin comments', root, '/api/forgejo-issues/5/comment', { body: TEXT }, [], ['root comment 5']],
  ['an admin closes', root, '/api/forgejo-issues/5/close', {}, [], ['root close 5']],
  ['an admin closes with a comment', root, '/api/forgejo-issues/5/close', { body: TEXT }, [], ['root comment 5', 'root close 5']],
  ['creating fails', alice, '/api/issues', ISSUE, ['POST issues'], ['alice create - failed']],
  ['the screenshot fails', alice, '/api/issues', { ...ISSUE, screenshot: shot }, ['POST assets'], ['alice create 42', 'alice attach 42 failed']],
  ['commenting fails', root, '/api/forgejo-issues/5/comment', { body: TEXT }, ['POST comments'], ['root comment 5 failed']],
  ['the comment goes out, closing fails', root, '/api/forgejo-issues/5/close', { body: TEXT }, ['PATCH 5'], ['root comment 5', 'root close 5 failed']],
  ['refused by the role', alice, '/api/forgejo-issues/5/close', { body: TEXT }, [], []],
  ['refused before anything went out', alice, '/api/issues', { ...ISSUE, title: '' }, [], []],
])) {
  broken = down;
  const n = lines().length;
  const r = await post(who, url, body);
  const got = lines().slice(n);
  ok(got.map((l) => `${l.user} ${l.action} ${l.number ?? '-'}${l.failed ? ' failed' : ''}`).join() === want.join(), `${name}: ${want.length ? want.join(', ') : 'no line'}`, `${r.statusCode} ${JSON.stringify(got)}`);
  ok(got.every((l) => l.repo === REPO && l.text.includes(l.user) && l.text.includes(REPO) && (!l.number || l.text.includes(`#${l.number}`)) && !JSON.stringify(l).includes(TEXT)), `${name}: the line names user, repository and issue, not the text`, got.map((l) => l.text).join(' | '));
}
// The tickets of a code review: the user who started it (or asked for the ticket) and the review.
{
  const { file } = await import('../lib/code-review/tickets.js');
  const { fingerprintMark } = await import('../lib/code-review/triage.js');
  const finding = (n) => ({ n, file: 'lib/a.js', line: n, klass: 'bug', severity: 'low', category: 'x', confidence: 1, title: TEXT, failure_scenario: TEXT, suggestion: TEXT, fingerprint: String(n).repeat(32), triage: { verdict: 'confirmed', reason: TEXT } });
  known = [{ number: 7, state: 'open', html_url: 'http://forgejo.test/7', body: fingerprintMark(finding(1).fingerprint, 'bug') }];
  const ctx = { reviewId: 'r1', by: 'root', project: 'proj', range: 'a..b', version: '1', alreadyCreated: 0 };
  const run = async (down) => { broken = down; const n = lines().length; await file([finding(1), finding(2)], { project: { forgejo_repo: REPO, forgejo_repo_private_checked: true }, ctx, max: 5 }); return lines().slice(n); };
  const say = (l) => `${l.user} ${l.action} ${l.number ?? '-'}${l.failed ? ' failed' : ''}`;
  const good = await run([]);
  ok(good.map(say).join() === 'root (code review r1) comment 7,root (code review r1) create 42' && !JSON.stringify(good).includes(TEXT), 'code review: a known finding and a new one', JSON.stringify(good));
  ok((await run(['POST issues'])).map(say).join() === 'root (code review r1) comment 7,root (code review r1) create - failed', 'code review: creating fails');
  broken = [];
}
// The answer and the error of the write go through unchanged.
{
  const { logged } = await import('../lib/forgejo-log.js');
  const what = { by: 'root', action: /** @type {'close'} */ ('close'), repo: REPO, number: 9 };
  ok((await logged(what, async () => 'answer')) === 'answer', 'the answer of the write comes back');
  const err = new Error('boom');
  ok((await logged(what, async () => { throw err; }).catch((e) => e)) === err && lines().at(-1).failed === true, 'its error too, with a line');
}
// No write to Forgejo goes around it: outside the client itself every call stands in logged().
{
  const ROOT = path.join(import.meta.dirname, '..', 'lib');
  const files = fs.readdirSync(ROOT, { recursive: true }).map(String).filter((f) => f.endsWith('.js') && !/^forgejo(-extra)?\.js$/.test(f));
  const calls = files.flatMap((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => /\b(?:forgejo|extra)\.(?:createIssue|attach|commentIssue|closeIssue|comment)\(/.test(l)).map((l) => ({ f, l })));
  ok(calls.length >= 6, 'the calls that write to Forgejo are found', String(calls.length));
  ok(calls.every(({ l }) => /logged\(\{[^}]*\bby\b/.test(l)), 'each of them is logged with its user', calls.filter(({ l }) => !/logged\(\{[^}]*\bby\b/.test(l)).map(({ f }) => f).join(', '));
  const writers = files.filter((f) => /request\('(?:POST|PATCH|PUT|DELETE)', `\/repos\//.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  ok(!writers.length, 'no other module writes to Forgejo by itself', writers.join(', '));
}
fake.close();
done();
