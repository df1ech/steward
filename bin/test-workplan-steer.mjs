#!/usr/bin/env node
// Audit 1.95, steering and changing a running plan (#686, #736-#739, #742, #786, #790, #792, #898, #903, #904, #908, #909).
// Each case is a table of variants. Throwaway database and a simulated chat engine (no CLI).
// Usage: node bin/test-workplan-steer.mjs
import { planRun, sleep } from './fixtures/plan-run.mjs';

const run = await planRun('wp-steer', { parallel: 2 });
const { ok, done, db, W, agent, SELF, planText, writePlan, start, subOf, rowOf, lines, finish, edit, control } = run;
const { call, turnListeners } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const { currentOf } = await import('../lib/model-catalog.js');
const { readForce } = await import('../lib/workplan/force.js');
const { createPause } = await import('../lib/workplan/pause.js');
const { createTurns } = await import('../lib/workplan/turns.js');
const { createLaunch } = await import('../lib/workplan/launch.js');
const sent = [];
W.inject({ send: (sub, text) => { keep(sub, 'user', text); sent.push({ sub, text }); }, stop: async () => false, notifyHA: () => {} });

const opus = currentOf('opus'), fable = currentOf('fable'), sonnet = currentOf('sonnet'), haiku = currentOf('haiku');
const item = (title, after = 'geen', extra = '') => run.item(title, after, { extra });
const messages = (id) => lines(id).map((m) => m.text).join('\n');
const inRun = (parent, n) => JSON.parse(rowOf(parent).open).find((p) => p.number === n);
const extraOf = (parent) => JSON.parse(rowOf(parent).extra);
const NEW = (t, more = '') => `${t}\nAfter: none\nLoad: small (~0.1 M) · subchat\nMachines: ${SELF}${more}`;
const titleOfChat = (id) => db.prepare('SELECT title FROM conversations WHERE id = ?').pluck().get(id);
let count = 0;
function plan(items, options) { const name = `s${++count}`; writePlan(name, items); return { name, parent: start(name, options) }; }
async function failedAndWaiting(first = '') {
  const p = plan([item('one', 'geen', first), item('two')]);
  const one = subOf(p.parent, 1);
  await edit(p.parent, { op: 'limit', limit: 1 });
  finish(one, 'RESULT: FAILED broken');
  await sleep(30);
  return { ...p, one, again: async () => { finish(subOf(p.parent, 2), 'RESULT: done'); await sleep(30); return subOf(p.parent, 1); } };
}

// ---- #736: a rewrite of an item that waits for its second attempt ----
for (const [name, extra, want] of /** @type {[string, string, (c: any) => boolean][]} */ ([
  ['Model line', '\nModel: haiku low (approved)', (c) => c.model === haiku && c.effort === 'low'],
  ['Model line without effort', '\nModel: fable (approved)', (c) => c.model === fable],
  ['Effort line', '\nEffort: max (approved)', (c) => c.effort === 'max' && c.model !== haiku],
])) {
  const p = await failedAndWaiting();
  ok(/1\. \[waiting to be tried again \(was failed\)\]/.test(await edit(p.parent, { op: 'view' })), `#736 ${name}: view says that the item waits for its retry`);
  await edit(p.parent, { op: 'rewrite', point: 1, text: NEW('one again', extra) });
  const sub = await p.again(), choice = agent.switchesOf(sub).workplanChoice;
  ok(sub && want(choice), `#736 ${name}: the second attempt runs with the new choice`, JSON.stringify(choice));
}

// ---- #737: an Effort line alone keeps the model of the running plan ----
for (const [name, planLine, popup, text, model, effort] of /** @type {[string, string, any, string, string, string][]} */ ([
  ['popup model, new effort', '', { model: fable, effort: '' }, '\nEffort: high (approved)', fable, 'high'],
  ['popup model over the plan line', '  Model: sonnet (approved)\n', { model: fable, effort: '' }, '\nEffort: high (approved)', fable, 'high'],
  ['popup auto over the plan line', '  Model: sonnet (approved)\n', { model: '', effort: '' }, '\nEffort: high (approved)', '', 'high'],
  ['popup model, invalid effort', '', { model: fable, effort: 'max' }, '\nEffort: hgih', fable, ''],
  ['plan model, new effort', '  Model: opus low (approved)\n', null, '\nEffort: high (approved)', opus, 'high'],
  ['a Model line still wins', '  Model: opus (approved)\n', null, '\nModel: sonnet high (approved)', sonnet, 'high'],
])) {
  const p = plan([item('one'), item('two', '1', planLine)], popup ? { models: { 2: popup } } : {});
  await edit(p.parent, { op: 'rewrite', point: 2, text: `two, changed${text}` });
  const force = inRun(p.parent, 2).force;
  ok((force?.model || '') === model && (force?.effort || '') === effort, `#737 ${name}`, JSON.stringify(force));
}

// ---- #742: a Model/Effort line that is not read is said ----
for (const [line, warns] of /** @type {[string, boolean][]} */ ([
  ['Model: opus xhig (approved)', true], ['Model: opus (approved) extra-high', true], ['Model: opsu', true], ['Effort: hgih', true], ['- Model: opus xhigh (approved)', true],
  ['* Effort: high (approved)', true], ['**Model:** opus', true], ['**Model**: opus', true], ['Model : opus', true],
  ['Model: opus xhigh (approved)', false], ['- Model: the database schema of the new table', false], ['Models: see below', false],
])) ok((readForce([line]).warnings.length > 0) === warns, `#742 "${line}": ${warns ? 'warning' : 'no warning'}`, JSON.stringify(readForce([line])));
ok(readForce(['Model: opus (approved)', '- Model: sonnet (approved)']).warnings.length === 0, '#742 a near line beside a valid line of its kind says nothing');
for (const line of ['Model: opus xhig (approved)', '- Model: opus xhigh (approved)']) {
  const p = plan([item('one', 'geen', `  ${line}\n`)]);
  ok(/⚠ item 1: .*(Model|model)/.test(messages(p.parent)), `#742 start with "${line}": a line in the main chat`, messages(p.parent).slice(0, 300));
  const q = plan([item('one'), item('two', '1')]);
  for (const [op, input] of /** @type {[string, object][]} */ ([['rewrite', { point: 2, text: `two\n${line}` }], ['add', { text: NEW('three', `\n${line}`) }]])) {
    const r = await edit(q.parent, { op, ...input });
    ok(/⚠/.test(r), `#742 ${op} with "${line}": the answer warns`, r);
  }
  ok(/⚠ item 2: /.test(messages(q.parent)) && /⚠ item 3: /.test(messages(q.parent)), `#742 workplan_edit with "${line}": lines in the main chat`);
}

// ---- #903: a version number at the start of a title stays ----
for (const [text, title] of [['1.96 delivery', '1.96 delivery'], ['2.0: release', '2.0: release'], ['3. third', 'third'], ['4) fourth', 'fourth'], ['- [ ] 5. fifth', 'fifth'], ['10.1.2 rollout', '10.1.2 rollout']]) {
  const p = plan([item('one'), item('two', '1')]);
  await edit(p.parent, { op: 'add', text: NEW(text) });
  ok(planText(p.name).includes(`- [ ] 3. ${title}\n`), `#903 add "${text}" → "${title}"`, planText(p.name).split('\n').filter((l) => /3\./.test(l)).join());
  const view = await edit(p.parent, { op: 'view' });
  ok(view.includes(`] ${title}`), `#903 view shows "${title}"`, view);
}

// ---- #904: a text that is too long is refused, never cut ----
{
  const p = plan([item('one'), item('two', '1')]);
  const long = (n) => `two\n${'x'.repeat(n - 4 - 9)}\nAfter: 1`;
  const before = planText(p.name);
  for (const [op, input] of /** @type {[string, object][]} */ ([['rewrite', { point: 2, text: long(8001) }], ['add', { text: long(9000) }]])) {
    const r = await edit(p.parent, { op, ...input });
    ok(/^Refused: The item text is \d{4} characters/.test(r) && planText(p.name) === before, `#904 ${op} over the limit: refused, plan unchanged`, r.slice(0, 120));
  }
  const fits = await edit(p.parent, { op: 'rewrite', point: 2, text: long(8000) });
  ok(/^Item 2 rewritten/.test(fits), '#904 at the limit: accepted', fits.slice(0, 120));
  const steer = await control(p.parent, subOf(p.parent, 1), 'steer', 'y'.repeat(2001));
  ok(/^Refused: The steer text is 2001 characters/.test(steer), '#904 a steer text over the limit: refused, not cut', steer);
  const wish = await edit(p.parent, { op: 'conflicts', wish: 'z'.repeat(2001) });
  ok(/^Refused: The wish is 2001 characters/.test(wish), '#904 a wish over the limit: refused, not cut', wish.slice(0, 120));
}

// ---- #738: a check without overlap does not lift an open proposal ----
{
  const p = plan([item('build the sorting feature'), item('cleanup', '1')]);
  finish(subOf(p.parent, 1), 'RESULT: done sorting feature built');
  await sleep(100);
  const r = await edit(p.parent, { op: 'conflicts', wish: 'remove the sorting feature again' });
  const id = /proposal ([0-9a-f]{8})/.exec(r)?.[1];
  for (const wish of ['please make the coffee', 'water the plants']) {
    ok(/^No overlap/.test(await edit(p.parent, { op: 'conflicts', wish })), `#738 "${wish}": no overlap`);
    for (const [op, input] of /** @type {[string, object][]} */ ([['add', { text: NEW('more') }], ['limit', { limit: 1 }]])) {
      const got = await edit(p.parent, { op, ...input });
      ok(/^Refused: A conflict proposal/.test(got), `#738 after it, ${op} still waits for the choice`, got.slice(0, 120));
    }
  }
  await edit(p.parent, { op: 'confirm', proposal: id, choice: 'continue' });
  ok(/^Item 3 added/.test(await edit(p.parent, { op: 'add', text: NEW('more') })), '#738 the choice lifts it');
}

// ---- #739, #908: pause ----
{
  const notes = [];
  const hooks = { report: (_i, t) => notes.push(t), keepRun() {}, sendState() {}, runs: new Map(), sendDelayMs: 0, agent: { isBusy: () => true, taskRunning: () => false, lastAnswerSince: () => '' } };
  for (const [name, state, refused] of /** @type {[string, object, boolean][]} */ ([['Check: runs', { checking: true }, true], ['ticket check runs', { refsBusy: true }, true], ['neither', {}, false]])) {
    const slot = { current: 1, sub: 'P', ...state }, r = { parent: 'M', slots: [slot] };
    const pause = createPause(hooks, () => ({ run: r, slot }));
    let error = '';
    try { pause.pause('P'); } catch (e) { error = e.message; }
    ok(refused ? /being checked/.test(error) && !slot.paused : !error && slot.paused === 'pending', `#739 pause while ${name}: ${refused ? 'refused' : 'taken'}`, error);
  }
  for (const [name, info, paused, after] of /** @type {[string, object, string, string][]} */ ([
    ['internal turn, pause pending', { intern: true }, 'pending', 'paused'], ['ordinary turn, pause pending', {}, 'pending', 'paused'], ['internal turn, paused already', { intern: true }, 'paused', 'paused'],
  ])) {
    const slot = { current: 1, sub: 'P', paused }, r = { parent: 'M', slots: [slot] };
    const took = createPause(hooks, () => ({ run: r, slot })).onTurn(r, slot, info);
    ok(took === true && slot.paused === after, `#908 ${name}: ${after}`, `${took} ${slot.paused}`);
  }
  // #739: a bundled item never inherits the pause of the item before it
  const slot = { current: 1, sub: 'P', paused: 'pending' }, r = { parent: 'M', name: 'x', slots: [], open: [], results: [], total: 2 };
  const launch = createLaunch({ ...hooks, closePoint() {}, agent: { contextOf: () => 0, contextMeasurement: () => ({}), restartPeak() {}, setSubPoint() {}, setWorkplanLast() {}, switchesOf: () => ({}), setSwitches() {}, emit() {}, MCP_SYSTEMS: {}, send() {} }, sendDelayMs: 100000 }, { reuseAccess() {} });
  try { launch.bundle(r, slot, { number: 2, text: 'two', deps: [], kind: 'code' }); } catch { /* texts of a made-up run */ }
  ok(slot.current === 2 && slot.paused === null, '#739 a bundled item starts without a pause', `${slot.current} ${slot.paused}`);
}

// ---- #786: the stop at 2x leaves an item alone that is being checked ----
for (const [name, state, stops] of /** @type {[string, object, boolean][]} */ ([['Check: runs', { checking: true }, false], ['ticket check runs', { refsBusy: true }, false], ['still working', {}, true]])) {
  const slot = { current: 1, sub: 'R', tokensStart: -1_000_000, ...state };
  const r = { parent: 'M', rem: true, open: [{ number: 1, last: { estimate: 10 } }], slots: [slot] };
  const assessed = [];
  const turns = createTurns({ runs: new Map([['M', r]]), ofSub: () => ({}), report() {}, keepRun() {}, sendState() {}, assess: (...a) => assessed.push(a),
    agent: { isBusy: () => false, statusOf: () => 'done', lastActivity: () => Date.now(), lastAnswerSince: () => '', toolRunning: () => false } },
  { unattended: () => false, quietStop() {}, pauser: { watch: () => false }, restartWait: { watch: () => false }, bg: { watch: () => false, hold: () => false }, childGo: {} });
  turns.watchdog();
  await sleep(10);
  ok(!!slot.remStopped === stops && (assessed.length > 0) === stops, `#786 ${name}: ${stops ? 'stopped' : 'left alone'}`, `${slot.remStopped} ${assessed.length}`);
}

// ---- #909: resume without a CLI session sends the assignment again ----
for (const [name, session, want] of /** @type {[string, string | null, RegExp][]} */ ([['no session yet', null, /## Task/], ['with a session', 's-1', /^This item was paused/]])) {
  const p = plan([item('one')]);
  const sub = subOf(p.parent, 1);
  db.prepare('UPDATE conversations SET sdk_session = ? WHERE id = ?').run(session, sub);
  await control(p.parent, sub, 'pause');
  sent.length = 0;
  await control(p.parent, sub, 'resume');
  await sleep(1200);
  ok(sent.length === 1 && want.test(sent[0].text), `#909 resume, ${name}`, (sent[0]?.text || '(nothing)').slice(0, 80));
}

// ---- #792: a turn error after a good RESULT line ----
for (const [status, subtype] of [['error', undefined], ['done', 'error_max_turns'], ['done', 'error_during_execution']]) {
  for (const [name, answer, want] of [['done', 'RESULT: done delivered', 'done'], ['FAILED', 'RESULT: FAILED broken', 'failed'], ['no RESULT line', 'half an answer', 'failed']]) {
    const p = plan([item('one'), item('two', '1')]);
    const sub = subOf(p.parent, 1);
    keep(sub, 'assistant', answer);
    call(turnListeners, sub, { status, subtype, stopped: false, intern: false, full: null });
    await sleep(20);
    const result = extraOf(p.parent).results?.[0] || JSON.parse(rowOf(p.parent).results)[0];
    ok(result?.outcome === want, `#792 ${subtype || status} with ${name}: ${want}`, result?.outcome);
    if (want === 'done') ok(/✓ item 1 done \(the turn ended with/.test(messages(p.parent)), '#792 the final line says what happened', messages(p.parent).split('\n').filter((l) => /✓|✗/.test(l)).join());
  }
}

// ---- #898: a later attempt has a title of its own ----
{
  const p = plan([item('one')]);
  const first = subOf(p.parent, 1);
  finish(first, 'RESULT: FAILED broken');
  await sleep(30);
  const second = subOf(p.parent, 1);
  ok(second && titleOfChat(first) !== titleOfChat(second) && /\(attempt 2\)/.test(titleOfChat(second)), '#898 the retry says so in its title', `${titleOfChat(first)} / ${titleOfChat(second)}`);
  finish(second, 'RESULT: FAILED again');
  await sleep(30);
  ok(/Item 1 \(attempt 1\): one[\s\S]*Item 1 \(attempt 2\): one/.test(messages(p.parent)), '#898 the summary numbers the attempts');
  const q = plan([item('one'), item('two', '1')]);
  const a = subOf(q.parent, 1);
  finish(a, 'RESULT: done');
  await sleep(30);
  await edit(q.parent, { op: 'rerun', point: 1 });
  await sleep(30);
  const b = subOf(q.parent, 1);
  ok(b && b !== a && /\(attempt 2\)/.test(titleOfChat(b)), '#898 a rerun too', titleOfChat(b));
}

// ---- #790: a wrong "Level:" leaves no empty chat behind ----
for (const level of ['alles', 'full', 'everything', 'strikt maar niet echt']) {
  writePlan(`lvl${++count}`, [item('one')], `Onbewaakt: ja\nNiveau: ${level}\n\n`);
  const source = agent.fresh('all', 'auto', '');
  let id = null, error = '';
  try { id = W.openNew(source, `lvl${count}`, { accessQuestion: true }).id; } catch (e) { error = e.message; }
  ok(!!id && /could not start.*Level/s.test(messages(id)) && titleOfChat(id) === `lvl${count}`, `#790 Niveau: ${level}: a chat with the reason, no error`, error || messages(id).slice(-200));
}
// ---- #686: deleting a chat of a running plan ----
for (const [name, prepare] of /** @type {[string, (p: any) => unknown][]} */ ([
  ['running', () => {}],
  ['paused', (p) => control(p.parent, subOf(p.parent, 1), 'pause')],
  ['with its sub-chats', () => {}],
])) {
  const p = plan([item('one'), item('two', '1')]);
  await prepare(p);
  const sub = subOf(p.parent, 1);
  await agent.remove(p.parent, { withSub: name === 'with its sub-chats' });
  await sleep(30);
  ok(W.state(p.parent) === null, `#686 main chat deleted, ${name}: the plan has ended`);
  const q = start(p.name);
  ok(!!subOf(q, 1) && subOf(q, 1) !== sub, `#686 ... and can be started again elsewhere`);
  await W.stop(q);
  await sleep(30);
}
for (const [name, prepare] of /** @type {[string, (p: any) => unknown][]} */ ([['running', () => {}], ['paused', (p) => control(p.parent, subOf(p.parent, 1), 'pause')]])) {
  const p = plan([item('one'), item('two', '1')]);
  await prepare(p);
  await agent.remove(subOf(p.parent, 1));
  await sleep(30);
  ok(!subOf(p.parent, 1) && /■ item 1 stopped: its sub-chat was deleted/.test(messages(p.parent)) && !/retrying/.test(messages(p.parent)), `#686 the sub-chat of a ${name} item deleted: stopped, no second attempt`, messages(p.parent).split('\n').filter((l) => /item 1/.test(l)).join(' | '));
}

done();
process.exit(process.exitCode || 0);
