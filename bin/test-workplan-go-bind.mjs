// #12 + #239 + #76 together: a permission question of a work plan sub-chat is answered from the main chat (go route) while the
// permission socket binds every request to the sub-chat's own stream (bind: true). A tool outside FREE_TOOLS
// (mcp__steward__workplan_control) must pass the claimCall approval check only after "allow" from the main chat; without
// any answer, or after "deny", the call is refused ("Unknown request.").
// Usage: node bin/test-workplan-go-bind.mjs   (throwaway database, own socket, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';
const tmp = tempData('wp-go-bind');
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
const SOCKET = path.join(tmp, 'run', 'perm.sock');
Object.assign(process.env, { STEWARD_WORKPLAN_PARALLEL: '2', STEWARD_PERMISSION: SOCKET, STEWARD_WORKPLANS: plans, STEWARD_MEASUREMENTS: path.join(tmp, 'metingen.csv'), STEWARD_REPORTS: path.join(tmp, 'reports') });
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) Reflect.deleteProperty(process.env, k);
const { ok, done } = counter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [{ db }, agent, W, { config }, { permissions, state }, { handleStreamMessage }, { default: Fastify }, { routes }] = await Promise.all([
  import('../lib/db.js'), import('../lib/agent.js'), import('../lib/workplan.js'), import('../lib/config.js'), import('../lib/agent/state.js'),
  import('../lib/agent/stream.js'), import('fastify'), import('../lib/chat-routes.js')]);

const noop = () => {};
W.inject({ send: noop, notifyHA: noop, stop: async () => true });
W.init();
const server = await agent.startPermission({ socket: SOCKET, bind: true, bindWaitMs: 300 });

fs.writeFileSync(path.join(plans, 'gb.md'), `# Werkplan: gb\n\nOnbewaakt: nee\n\n- [ ] one\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: ${config.self.name}\n`);
const alice = makeUser(db, 'alice', 'user');
const plain = Fastify();
routes(plain);
await plain.ready();
const req = (method, url, payload = {}) => plain.inject({ method, url, payload, headers: { origin: 'x', cookie: alice.cookie, 'content-type': 'application/json' } });

const parent = agent.fresh('ask', 'main', '', { owner: alice.id });
W.start(parent, 'gb');
const sub = (W.state(parent)?.active || [])[0]?.sub;
db.prepare("UPDATE conversations SET level = 'ask' WHERE id = ?").run(sub);
const go = () => W.state(parent)?.go || [];

let seq = 0;
const send = (frame) => new Promise((resolve, reject) => {
  const c = net.connect(SOCKET); let buf = '';
  c.on('data', (d) => { buf += d; if (buf.includes('\n')) { c.end(); resolve(JSON.parse(buf).answer); } });
  c.on('error', reject);
  c.write(`${JSON.stringify({ id: ++seq, ...frame })}\n`);
});
const ctx = { id: sub, s: Object.assign(state(sub), { taskList: new Map(), openTools: new Set() }), perMessage: new Map(), running: 0, base: 0, thinks: 'thinking' };
const stream = (toolUseId, input) => handleStreamMessage(ctx, { type: 'assistant', uuid: `u${++seq}`, parent_tool_use_id: null, message: { id: `m${seq}`, content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__steward__workplan_control', input }] } });
const TOOL = 'mcp__steward__workplan_control';
const call = (toolUseId, input) => send({ conversation: sub, op: 'workplan_control', input, tool_use_id: toolUseId });
const answer = (id, action) => req('POST', `/api/conversations/${parent}/workplan/sub/${sub}/answer`, { id, action, expect: go()[0]?.digest, reason: 'no' });
const REFUSED = 'Unknown request.';

// 1. allow from the main chat → the call passes the approval check
const inA = { sub: '1', action: 'status' };
stream('toolu_allow', inA);
let verdictA = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null);
send({ conversation: sub, tool_name: TOOL, input: inA, tool_use_id: 'toolu_allow' }).then((v) => { verdictA = v; });
await sleep(100);
const idA = [...permissions].filter(([, t]) => t.conversation === sub).map(([id]) => id)[0];
ok(!!idA && verdictA === null && go().length === 1, 'the sub-chat question for workplan_control waits and shows in the go list of the main chat');
ok(await call('toolu_allow', inA) === REFUSED, 'before the answer the call is refused (dialog still open)');
const a1 = await answer(idA, 'allow');
await sleep(50);
ok(a1.statusCode === 200 && verdictA?.behavior === 'allow', 'allow from the main chat resolves the request', `${a1.statusCode} ${JSON.stringify(verdictA)}`);
const r1 = await call('toolu_allow', inA);
ok(typeof r1 === 'string' && r1 !== REFUSED, 'after allow from the main chat the call passes claimCall', String(r1).slice(0, 80));
ok(await call('toolu_allow', inA) === REFUSED, 'the same tool_use cannot be called twice');

// 2. deny from the main chat → refused
const inB = { sub: '1', action: 'status', text: 'b' };
stream('toolu_deny', inB);
let verdictB = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null);
send({ conversation: sub, tool_name: TOOL, input: inB, tool_use_id: 'toolu_deny' }).then((v) => { verdictB = v; });
await sleep(100);
const idB = [...permissions].filter(([, t]) => t.conversation === sub).map(([id]) => id)[0];
const b1 = await answer(idB, 'deny');
await sleep(50);
ok(b1.statusCode === 200 && verdictB?.behavior === 'deny', 'deny from the main chat resolves the request as denied');
ok(await call('toolu_deny', inB) === REFUSED, 'after deny the call is refused');

// 3. no request at all → refused
stream('toolu_none', { sub: '1', action: 'status', text: 'c' });
ok(await call('toolu_none', { sub: '1', action: 'status', text: 'c' }) === REFUSED, 'without any permission request the call is refused');

await W.stop(parent);
server.close?.();
done();
