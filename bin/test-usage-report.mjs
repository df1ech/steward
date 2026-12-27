// Proof script for #122: usage analytics (lib/usage-report.js) per day, model, chat, kind and work plan, and the
// route /api/usage/stats (a user only sees their own chats). Usage: node bin/test-usage-report.mjs (throwaway database)
import './fixtures/env.mjs';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';
tempData('usage-report');
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { roleHook } = await import('../lib/roles.js');
const agent = await import('../lib/agent.js');
const usage = await import('../lib/usage-report.js');
const { default: Fastify } = await import('fastify');

const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const DAY = 86400000;
const now = new Date(2026, 11, 20, 12, 0, 0).getTime();
const chatA = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
const chatB = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
db.prepare("UPDATE conversations SET model = 'claude-opus-x', title = 'Admin chat' WHERE id = ?").run(chatA);
db.prepare("UPDATE conversations SET model = 'claude-sonnet-x', title = 'Alice chat', plan_name = 'plan-a' WHERE id = ?").run(chatB);

// Old history: cost_log only (before usage_turns existed), two days back.
db.prepare('INSERT INTO cost_log (time, conversation, amount) VALUES (?, ?, ?)').run(now - 2 * DAY, chatA, 1.5);
usage.recordTurn(chatA, { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10 }, 0.25, now - DAY);
usage.recordTurn(chatB, { input_tokens: 10, output_tokens: 5 }, 0.5, now);
usage.recordTurn(chatB, {}, 0, now); // nothing used: no line
ok(db.prepare('SELECT COUNT(*) AS n FROM usage_turns').get().n === 2, 'a turn without tokens or cost leaves no line');
db.prepare('INSERT INTO cost_log (time, conversation, amount) VALUES (?, ?, ?)').run(now, chatB, 0.5); // the same turn, also in cost_log
const q = { from: String(now - 10 * DAY), to: String(now + 1000) };

let r = usage.report({ ...q, group: 'day' }, null, now);
ok(r.rows.length === 3 && r.rows[0].cost === 1.5 && r.rows[2].cost === 0.5, 'per day: old cost_log day plus two usage days; a turn in both tables counts once', JSON.stringify(r.rows.map((x) => [x.key, x.cost])));
ok(Math.abs(r.total.cost - 2.25) < 1e-9 && r.total.tokens === 1175, 'totals of cost and tokens', JSON.stringify(r.total));
r = usage.report({ ...q, group: 'model' }, null, now);
const opus = r.rows.find((x) => x.key === 'claude-opus-x');
ok(opus && Math.abs(opus.cost - 1.75) < 1e-9 && opus.cache_read === 1000 && r.rows[0].key === 'claude-opus-x', 'per model, most expensive first; old cost uses the chat model', JSON.stringify(r.rows.map((x) => [x.key, x.cost])));
r = usage.report({ ...q, group: 'chat' }, null, now);
ok(r.rows.find((x) => x.key === chatB)?.label === 'Alice chat', 'per chat with the chat title');
r = usage.report({ ...q, group: 'workplan' }, null, now);
ok(r.rows.find((x) => x.key === 'plan-a')?.cost === 0.5 && r.rows.find((x) => x.key === '')?.cost === 1.75, 'per work plan (empty = no plan)');
r = usage.report({ ...q, group: 'kind' }, null, now);
ok(r.rows.find((x) => x.key === 'workplan') && r.rows.find((x) => x.key === 'chat'), 'per kind: work plan vs plain chat', JSON.stringify(r.rows.map((x) => x.key)));
r = usage.report({ ...q, group: 'day' }, alice.id, now);
ok(r.rows.length === 1 && r.total.cost === 0.5, 'a user only gets the usage of their own chats');
r = usage.report({ group: 'nonsense', from: 'x', to: '-5' }, null, now);
ok(r.group === 'day' && r.to === now && r.from === now - 30 * DAY, 'unknown group and bad range fall back to day and the last 30 days');
r = usage.report({ from: '0', to: String(now) }, null, now);
ok(r.from === now - 400 * DAY, 'the range is capped at 400 days');

const app = Fastify();
app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
usage.routes(app);
await app.ready();
const call = (who, url) => app.inject({ method: 'GET', url, headers: who ? { cookie: who.cookie } : {} });
const range = `from=${now - 10 * DAY}&to=${now + 1000}`;
let res = await call(null, `/api/usage/stats?${range}`);
ok(res.statusCode === 401 || res.statusCode === 403, 'without a login: refused', String(res.statusCode));
res = await call(alice, `/api/usage/stats?group=chat&${range}`);
const body = res.json();
ok(res.statusCode === 200 && body.rows.length === 1 && body.rows[0].key === chatB && !JSON.stringify(body).includes('Admin chat'), 'user via the route: only their own chat, no title of the admin chat', JSON.stringify(body.rows));
res = await call(admin, `/api/usage/stats?group=chat&${range}`);
ok(res.statusCode === 200 && res.json().rows.length === 2, 'admin via the route: all chats');
done();
