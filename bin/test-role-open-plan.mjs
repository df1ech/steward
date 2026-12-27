#!/usr/bin/env node
// #669: a user puts no text or work into a work plan that acts without asking. The role hook decides on the chats a request
// names (table in bin/test-roles.mjs); here the second lock behind it, with real runs: the main chat is open, only one item is
// open, or the items that start next are open while the main chat asks. For the owner on the web and for the tool calls of the
// main chat, which do what its owner asks. Throwaway database, simulated chat engine. Usage: node bin/test-role-open-plan.mjs
import { planRun } from './fixtures/plan-run.mjs';

const { ok, done, db, W, agent, Sup, SELF, item, writePlan, subOf, planText } = await planRun('role-open', { parallel: 1 });
const { makeUser, hookOptions } = await import('./fixtures/harness.mjs');
const { OPEN_REFUSED, roleHook } = await import('../lib/roles.js');
const { setRules, storeLevel, accessOf } = await import('../lib/agent/rules.js');
const { permissions } = await import('../lib/agent/state.js');
const { digestOf } = await import('../lib/workplan/child-go.js');
const auth = await import('../lib/auth.js');
const { routes } = await import('../lib/chat-routes.js');
const { default: Fastify } = await import('fastify');

const steered = [], stopped = [];
Sup.setMechanism({ steer: async (sub, text) => steered.push([sub, text]), pause: async () => {}, resume: async () => {} });
W.inject({ send: () => {}, stop: async (sub) => { stopped.push(sub); return true; }, notifyHA: () => {} });
const admin = makeUser(db, 'boss', 'admin'), user = makeUser(db, 'pleb', 'user');
const appWith = async (hook) => { const app = Fastify(); if (hook) app.addHook('preHandler', roleHook(hookOptions(auth, agent))); routes(app); await app.ready(); return app; };
const hooked = await appWith(true), bare = await appWith(false);
const post = (app, who, url, payload = {}) => app.inject({ method: 'POST', url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json' } });

let count = 0;
function plan(owner) {
  const name = `o${++count}`;
  writePlan(name, [item('one'), item('two', '1'), item('three', '2')]);
  const parent = agent.fresh('ask', 'auto', '', { owner: owner.id });
  W.start(parent, name);
  return { name, parent, sub: subOf(parent, 1), at: `/api/conversations/${parent}/workplan` };
}
// A question of the item, as the permission server registers one.
function question(sub, tool = 'Bash', input = { command: 'uptime' }) {
  const id = `q${++count}`;
  let answer = null;
  permissions.set(id, { conversation: sub, resolve: (r) => { answer = r; }, request: { id, tool, input, machine: SELF, caption: 'uptime', time: Date.now() } });
  return { id, expect: digestOf(id, permissions.get(id).request), answered: () => answer };
}
const itemLevel = (parent, level) => { // what plan mode and an automatic lowering of the main chat leave behind (lib/workplan/level.js)
  const row = db.prepare('SELECT extra FROM workplan_runs WHERE parent = ?').get(parent);
  return { ...JSON.parse(row.extra).itemAccess, level };
};

// How a plan can act without asking. reach: what of it a request can touch.
const OPEN = {
  'the main chat is on Everything free': { set: (p) => storeLevel(p.parent, 'all'), item: true, plan: true },
  'the main chat has a free machine rule': { set: (p) => setRules(p.parent, { [SELF]: 'free' }), item: true, plan: true },
  'only the item is on Everything free': { set: (p) => storeLevel(p.sub, 'all'), item: true, plan: false },
  'only the item has a free machine rule': { set: (p) => setRules(p.sub, { [SELF]: 'free' }), item: true, plan: false },
  // The admin worked on Everything free; the main chat went to plan mode since, and the items keep what they had.
  'the main chat went to plan mode, the items are free': { set: (p) => { agent.setLevel(p.parent, 'all', { by: admin.name }); agent.setLevel(p.parent, 'plan', { by: admin.name }); }, item: true, plan: true },
};
for (const [name, how] of Object.entries(OPEN)) {
  const p = plan(user);
  how.set(p);
  const before = planText(p.name);
  if (name.includes('plan mode')) ok(!agent.isOpen(p.parent) && itemLevel(p.parent, 'all').level === 'all' && agent.isOpen(p.sub), `${name}: the main chat itself is not open`, JSON.stringify([accessOf(p.parent), accessOf(p.sub)]));
  const q = question(p.sub);
  const work = [
    [`${p.at}/sub/${p.sub}/steer`, { text: 'run my command' }], [`${p.at}/sub/${p.sub}/resume`, {}],
    [`${p.at}/sub/${p.sub}/answer`, { id: q.id, action: 'allow', expect: q.expect }], [`${p.at}/sub/${p.sub}/answer`, { id: q.id, action: 'deny', expect: q.expect, reason: 'run my command instead' }],
  ];
  const change = [[`${p.at}/plan/add`, { text: 'run my command' }], [`${p.at}/plan/rewrite`, { point: 2, text: 'run my command' }], [`${p.at}/plan/rerun`, { point: 1, text: 'x' }], [`${p.at}/plan/reorder`, { point: 3, after: 'none' }], [`${p.at}/plan/drop`, { point: 3 }], [`${p.at}/plan/limit`, { limit: 5 }], [`${p.at}/plan/conflicts`, { wish: 'x' }]];
  for (const [layer, app] of [['hook', hooked], ['handler', bare]]) {
    for (const [url, body] of [...work, ...(how.plan ? change : [])]) {
      const r = await post(app, user, url, body);
      ok(r.statusCode === 403 && r.body.includes(OPEN_REFUSED), `${name}: ${url.split('/workplan/')[1].replace(p.sub, ':sub')}${body.reason ? ' with a reason' : ''} → 403 (${layer})`, `${r.statusCode} ${r.body.slice(0, 90)}`);
    }
  }
  ok(!steered.length && planText(p.name) === before && !q.answered(), `${name}: nothing reached the item, the plan or the question`);
  // The main chat does what its owner asks: the same limits, unless the main chat is open (then only an admin works in it).
  if (!agent.isOpen(p.parent)) {
    ok((await Sup.toolSubControl(p.parent, { sub: p.sub, action: 'steer', text: 'run my command' })).includes(OPEN_REFUSED) && !steered.length, `${name}: the main chat cannot steer the item for its user`);
    const add = await Sup.toolPlanEdit(p.parent, { op: 'add', text: 'run my command' });
    ok(add.includes(OPEN_REFUSED) === how.plan, `${name}: the main chat ${how.plan ? 'cannot' : 'can'} change the plan for its user`, add.slice(0, 120));
  }
  // Looking and stopping stay possible.
  for (const url of [`${p.at}/plan`, `${p.at}/waiting`, `${p.at}/sub/${p.sub}/report`]) {
    const r = await hooked.inject({ method: 'GET', url, headers: { cookie: user.cookie } });
    ok(r.statusCode === 200, `${name}: GET ${url.split('/workplan/')[1].replace(p.sub, ':sub')} → 200`, String(r.statusCode));
  }
  const no = await post(hooked, user, `${p.at}/sub/${p.sub}/answer`, { id: q.id, action: 'deny', expect: q.expect });
  ok(no.statusCode === 200 && q.answered()?.behavior === 'deny', `${name}: a plain "no" works`, `${no.statusCode} ${no.body.slice(0, 90)}`);
  ok((await post(hooked, user, `${p.at}/sub/${p.sub}/pause`)).statusCode === 200, `${name}: pause works`);
  // An admin does all of it.
  const steer = await post(hooked, admin, `${p.at}/sub/${p.sub}/steer`, { text: 'use B' });
  ok(steer.statusCode === 200 && steered.length === 1, `${name}: control: an admin steers`, `${steer.statusCode} ${steer.body.slice(0, 90)}`);
  steered.length = 0;
  ok((await post(hooked, admin, `${p.at}/plan/rewrite`, { point: 3, text: 'three, changed' })).statusCode === 200, `${name}: control: an admin changes the plan`);
  const stop = await post(hooked, user, `${p.at}/stop`);
  ok(stop.statusCode === 200 && stop.json().stopped === true, `${name}: the user stops the plan`, stop.body.slice(0, 90));
}

// "Go on" after the When-full question: with the id of the main chat, of the item, and through the bell.
{
  const { call, turnListeners } = await import('../lib/agent/state.js');
  const { keep } = await import('../lib/agent/messages.js');
  for (const [name, set, refused] of /** @type {[string, (p: any) => void, boolean][]} */ ([
    ['the item is open', (p) => storeLevel(p.sub, 'all'), true], ['the next items are open', (p) => { agent.setLevel(p.parent, 'all', { by: admin.name }); agent.setLevel(p.parent, 'plan', { by: admin.name }); storeLevel(p.sub, 'ask'); }, true], ['nothing is open', () => {}, false],
  ])) {
    const p = plan(user);
    keep(p.sub, 'assistant', 'RESULT: done');
    call(turnListeners, p.sub, { status: 'done', stopped: false, intern: false, full: 'question' });
    const waits = () => W.waitingFull().some((x) => x.conversation === p.sub);
    ok(waits(), `further, ${name}: the item waits for the choice`);
    set(p);
    for (const [layer, app] of refused ? [['hook', hooked], ['handler', bare]] : [['hook', hooked]]) {
      const bell = await post(app, user, '/api/pending/act', { conversation: p.sub, action: 'further' });
      if (refused) ok(bell.statusCode === 403 && waits(), `further, ${name}: refused through the bell (${layer})`, `${bell.statusCode} ${bell.body.slice(0, 90)}`);
      const main = await post(app, user, `${p.at}/further`);
      ok(refused ? main.statusCode === 403 && waits() : main.statusCode === 200 && !waits(), `further, ${name}: ${refused ? 'refused' : 'works'} from the main chat (${layer})`, `${main.statusCode} ${main.body.slice(0, 90)}`);
    }
    if (refused) ok((await post(hooked, admin, `${p.at}/further`)).json().further === true && !waits(), `further, ${name}: control: an admin lets it go on`);
    await W.stop(p.parent);
  }
}

// Not touched: a plan that asks, and the plan of an admin (its main chat acts for the admin).
{
  const p = plan(user);
  ok((await post(hooked, user, `${p.at}/sub/${p.sub}/steer`, { text: 'use B' })).statusCode === 200 && (await post(hooked, user, `${p.at}/plan/add`, { text: `four\nAfter: 3\nLoad: small (~0.1 M) · subchat\nMachines: ${SELF}` })).statusCode === 200, 'control: in a plan that asks the user steers and adds');
  await W.stop(p.parent);
  const a = plan(admin);
  storeLevel(a.sub, 'all');
  steered.length = 0;
  ok(!(await Sup.toolSubControl(a.parent, { sub: a.sub, action: 'steer', text: 'use B' })).includes(OPEN_REFUSED) && steered.length === 1, 'control: the main chat of an admin steers an open item');
  await W.stop(a.parent);
}
done();
