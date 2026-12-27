// gemini-review: skip  (a fake for the code review tests)
// Fake Forgejo on loopback for bin/test-code-review.mjs: repository, labels, issues and comments in memory. `forge` holds
// the state and what was asked (seen); failIssueAfter makes creating issues fail from that number on.
import http from 'node:http';

export async function codeReviewForgejo() {
  const forge = { issues: [], labels: [{ id: 1, name: 'bug' }], comments: [], seen: [], private: true, failIssueAfter: Infinity, nextLabel: 10 };
  const send = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  function listIssues(qs) {
    const want = qs.get('labels'), limit = Number(qs.get('limit')), page = Number(qs.get('page'));
    return forge.issues.filter((i) => i.labels.includes(want)).slice((page - 1) * limit, page * limit)
      .map((i) => ({ number: i.number, state: i.state, body: i.body, html_url: `http://f/${i.number}` }));
  }
  function newIssue(raw) {
    if (forge.issues.length >= forge.failIssueAfter) return [500, { message: 'disk full' }];
    const b = JSON.parse(raw);
    const i = { number: forge.issues.length + 100, state: 'open', title: b.title, body: b.body, labels: b.labels.map((id) => forge.labels.find((l) => l.id === id)?.name) };
    forge.issues.push(i);
    return [201, { number: i.number, html_url: `http://f/${i.number}` }];
  }
  // [method, test on the path, answer(raw body, query, path) → [status, json]]
  /** @type {[string, (u: string) => boolean, (raw: string, qs: URLSearchParams, u: string) => unknown[]][]} */
  const ROUTES = [
    ['GET', (u) => /^\/api\/v1\/repos\/[^/]+\/[^/]+$/.test(u), () => [200, { private: forge.private }]],
    ['GET', (u) => u.endsWith('/labels'), () => [200, forge.labels]],
    ['POST', (u) => u.endsWith('/labels'), (raw) => { const l = { id: forge.nextLabel++, name: JSON.parse(raw).name }; forge.labels.push(l); return [201, l]; }],
    ['GET', (u) => u.endsWith('/issues'), (_raw, qs) => [200, listIssues(qs)]],
    ['POST', (u) => u.endsWith('/issues'), (raw) => newIssue(raw)],
    ['POST', (u) => u.endsWith('/comments'), (raw, _qs, u) => { forge.comments.push({ n: Number(u.split('/').at(-2)), body: JSON.parse(raw).body }); return [201, {}]; }],
  ];
  const fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const [u, q] = req.url.split('?');
      forge.seen.push(`${req.method} ${u}${q ? `?${q}` : ''}`);
      const route = ROUTES.find(([m, test]) => m === req.method && test(u));
      const [code, body] = route ? route[2](Buffer.concat(chunks).toString(), new URLSearchParams(q || ''), u) : [404, { message: 'no' }];
      send(res, code, body);
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', () => r(undefined)));
  return { forge, close: () => fake.close(), url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (fake.address()).port}` };
}
