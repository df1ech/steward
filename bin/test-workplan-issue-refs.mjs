// Item verifier for ticket references (#298): only explicit references count, checked read-only against Forgejo.
// Usage: node bin/test-workplan-issue-refs.mjs
import './fixtures/env.mjs';
import { counter, tempData } from './fixtures/harness.mjs';
import { fakeForgejo } from './fixtures/forgejo-fake.mjs';
tempData('wp-refs');
const { ok, done } = counter();
const fake = await fakeForgejo('wr', (req, { path: u, json }) => {
  if (req.method !== 'GET') return json(405, {});
  const m = /\/repos\/projecten\/([\w-]+)\/issues\/(\d+)(\/comments)?$/.exec(u);
  if (!m) return json(404, { message: 'not found' });
  if (m[3]) return json(200, []);
  const n = Number(m[2]);
  if (m[1] === 'steward' && n === 298) return json(200, { number: 298, title: 't', state: 'open', body: 'text', labels: [], user: { login: 'u' } });
  if (m[1] === 'steward' && n === 300) return json(200, { number: 300, title: 'empty', state: 'open', body: '', labels: [], user: { login: 'u' } });
  if (m[1] === 'homelab-tools' && n === 5) return json(200, { number: 5, title: 't', state: 'open', body: 'x', labels: [], user: { login: 'u' } });
  return json(404, { message: 'not found' });
});
const { findRefs, verifyRefs, gateItem } = await import('../lib/workplan/issue-refs.js');
const nums = (t) => findRefs(t).map((r) => `${r.repo}#${r.number}`).sort().join(',');
ok(nums('see steward #298 and homelab-tools #5') === 'projecten/homelab-tools#5,projecten/steward#298', 'short names');
ok(nums('projecten/steward#298') === 'projecten/steward#298', 'org/repo#n');
ok(nums('https://git.example/projecten/steward/issues/298') === 'projecten/steward#298', 'URL');
ok(nums('issue #5, ticket #298, punt #7, color #123456, ## 5, step #2') === '', 'prose and bare numbers ignored');
ok(nums('voorbeeld #1 and other/steward #4 and rss-xs-nothing #3') === '', 'unknown repos ignored');
ok(nums('steward #298 steward #298') === 'projecten/steward#298', 'unique');
ok((await verifyRefs('steward #298')).status === 'ok', 'existing with body ok');
let r = await verifyRefs('steward #999');
ok(r.status === 'red' && /does not exist/.test(r.reason), 'missing = red');
r = await verifyRefs('steward #300');
ok(r.status === 'red' && /no body/.test(r.reason), 'empty body = red');
ok((await verifyRefs('no refs here, issue #5')).status === 'ok', 'no refs ok');
ok(fake.seen.every((s) => s.method === 'GET'), 'read-only');
r = await verifyRefs('steward #298', { get: async () => { throw new Error('connect ECONNREFUSED'); } });
ok(r.status === 'skipped', 'unreachable = skipped');
r = await verifyRefs('steward #298', { on: () => false });
ok(r.status === 'skipped', 'Forgejo off = skipped');
r = await verifyRefs('steward #298', { get: () => new Promise(() => {}), timeoutMs: 50 });
ok(r.status === 'skipped' && /time-out/.test(r.reason), 'time-out = skipped');
// gate in the item flow
const closed = [];
const h = { closePoint: (_r, _s, how, _ans, why) => closed.push({ how, why }) };
const wait = () => new Promise((res) => setTimeout(res, 300));
const mk = () => ({ run: { slots: [], name: 'p' }, slot: { current: 1 } });
let { run, slot } = mk(); run.slots.push(slot);
ok(gateItem(h, run, slot, {}, 'RESULT: klaar steward #999') === true, 'gate takes over'); await wait();
ok(closed.at(-1)?.how === 'failed', 'gate: red item fails');
({ run, slot } = mk()); run.slots.push(slot);
gateItem(h, run, slot, {}, 'RESULT: klaar steward #298'); await wait();
ok(closed.at(-1)?.how === 'done', 'gate: good item done');
({ run, slot } = mk()); run.slots.push(slot);
ok(gateItem(h, run, slot, {}, 'RESULT: klaar, issue #5') === false, 'gate: no refs = not taken over');
const auto = await import('../lib/auto.js');
ok(auto.pointChoice({ text: 'Zoek en controleer de Forgejo tickets, niets wijzigen', kind: 'small' }).model !== auto.pointChoice({ text: 'Zoek en controleer bestanden, niets wijzigen', kind: 'small' }).model, 'external item not on the smallest model');
ok(auto.pointChoice({ text: 'Zoek en controleer bestanden, niets wijzigen', kind: 'small' }).model.includes('haiku'), 'plain reading still Haiku');
// #910: a ticket without text is red only when the item made it; naming an older one is a warning.
const START = Date.parse('2026-05-01T12:00:00Z');
const ticket = (created, body = '') => async () => ({ body, created });
for (const [name, get, since, status, warned] of /** @type {[string, any, number, string, boolean][]} */ ([
  ['made before the item', ticket('2026-04-30T10:00:00Z'), START, 'ok', true],
  ['made during the item', ticket('2026-05-01T12:00:05Z'), START, 'red', false],
  ['creation time unknown', ticket(''), START, 'red', false],
  ['no start known', ticket('2026-04-30T10:00:00Z'), 0, 'red', false],
  ['older, with text', ticket('2026-04-30T10:00:00Z', 'x'), START, 'ok', false],
])) {
  const got = await verifyRefs('steward #12', { get, since, on: () => true });
  ok(got.status === status && !!got.warning === warned, `#910 ${name}: ${status}${warned ? ' with a warning' : ''}`, JSON.stringify(got));
}
fake.close();
done();
