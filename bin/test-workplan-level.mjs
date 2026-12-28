// The access (permission level and machine rules) of a work plan (lib/workplan/level.js): what of a change in the main
// chat reaches the running items, what an item that starts later gets, and Everything free granted in a sub-chat
// (#308, #315, #481, #483). On a temporary database with a simulated chat engine (no CLI).
// Usage: node bin/test-workplan-level.mjs
import './fixtures/env.mjs';
import { allowFreedoms } from './fixtures/freedoms.mjs';
import './fixtures/strict-clock.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const AFTER_RESTART = process.env.LEVEL_TEST_RESTART || ''; // second process: the runs come back from the database
const tmp = AFTER_RESTART || fs.mkdtempSync(path.join(os.tmpdir(), 'wp-level-'));
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans, { recursive: true });
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
allowFreedoms(process.env.STEWARD_DATA);
process.env.STEWARD_WORKPLANS = plans; process.env.STEWARD_REPORTS = path.join(tmp, 'reports');
process.env.STEWARD_MEASUREMENTS = path.join(tmp, 'measurements.csv');
process.env.STEWARD_WORKPLAN_PARALLEL = '2';
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const guard = await import('../lib/send-guard.js');
const { call, permissions, turnListeners } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const { addPrefixRule, listPrefixRules } = await import('../lib/agent/approvals-prefix.js');
const { levelOf, rulesOf, setRules } = await import('../lib/agent/rules.js');
const { makeUser } = await import('./fixtures/harness.mjs');
(await import('../lib/agent/rule-seal.js')).sealPermissions(); // as server.js does: a write past the seal would show up here as Strict

W.inject({ send: () => {}, stop: async () => true, notifyHA: () => {} });
W.init();

const item = (t, after, last = 'middel (~1 M) · subchat') => `- [ ] ${t}\n  Na: ${after}\n  Last: ${last}\n  Machines: geen\n`;
const FOUR = [['one', 'geen'], ['two', 'geen'], ['three', '1'], ['four', '2']];
let count = 0;
// A running plan with a main chat of its own: { parent, sub(n), finish(n), levels(), lines(re) }.
/** @param {{ level?: string, rules?: object, items?: any[][], owner?: number }} [options] */
function plan({ level = 'read', rules = {}, items = FOUR, owner } = {}) {
  const name = `p${++count}`;
  fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${items.map((i) => item(i[0], i[1], i[2])).join('')}`);
  const parent = agent.fresh(level, 'auto', '', { owner });
  setRules(parent, rules);
  W.start(parent, name);
  return handle(parent, name);
}
function handle(parent, name) {
  const sub = (n) => W.state(parent)?.active.find((a) => a.point === n)?.sub;
  const finish = (n) => { const id = sub(n); keep(id, 'assistant', 'RESULTAAT: klaar ok'); call(turnListeners, id, { status: 'done', stopped: false, intern: false, full: null }); return id; };
  const lines = (re) => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system' ORDER BY id").all(parent).map((r) => r.text).filter((t) => re.test(t));
  return { parent, name, sub, finish, lines, levels: () => [sub(1), sub(2)].map(levelOf).join(), set: (level) => agent.setLevel(parent, level) };
}
let asked = 0;
// An open question in a chat; → { id, verdict() }.
function question(conversation, request = {}) {
  let verdict = null;
  const id = `q${++asked}`;
  permissions.set(id, { conversation, request: { id, tool: 'Bash', machine: 'lokaal (CT 116)', input: { command: 'rm -f /srv/x' }, caption: 'rm', ...request }, resolve: (v) => { verdict = v.behavior; } });
  return { id, verdict: () => verdict };
}
const FOLLOWS = /also applies to running item/, KEPT = /changes only this chat/;

if (AFTER_RESTART) {
  W.recover({ send: () => {} });
  const { parent, name } = JSON.parse(process.env.LEVEL_TEST_PLAN);
  const p = handle(parent, name);
  p.finish(1);
  console.log(JSON.stringify({ main: levelOf(parent), later: levelOf(p.sub(3)), rules: rulesOf(p.sub(3)) }));
  process.exit(0);
}

// ---------- a level the user chooses reaches the running items ----------
{
  const p = plan(), other = agent.fresh('read', 'auto', '');
  ok(p.sub(1) && p.sub(2) && p.levels() === 'read,read', 'two items run on the level of the main chat', p.levels());
  const q = question(p.sub(1));
  p.set('all');
  ok(p.levels() === 'all,all', 'looser: the running items follow', p.levels());
  ok(q.verdict() === 'allow', 'an open permission question of a running item is released');
  ok(p.lines(FOLLOWS).length === 1 && /item 1, 2: /.test(p.lines(FOLLOWS)[0]), 'one line in the main chat names the items', p.lines(FOLLOWS).join('|'));
  ok(levelOf(other) === 'read', 'another chat keeps its level');
  p.set('all');
  ok(p.lines(FOLLOWS).length === 1, 'the same level again changes nothing when the items have it');
  p.set('read');
  ok(p.levels() === 'read,read', 'stricter: the running items follow', p.levels());
  agent.setLevel(p.sub(1), 'all');
  ok(p.levels() === 'all,read' && levelOf(p.parent) === 'read', 'a level chosen in a sub-chat stays in that sub-chat', p.levels());
  p.set('read');
  ok(p.levels() === 'read,read', '#315 the same level again brings an item back that had another one', p.levels());
  p.set('all');
  const one = p.finish(1);
  ok(p.sub(3) && levelOf(p.sub(3)) === 'all', 'an item that starts later has the new level');
  p.set('read');
  ok(levelOf(one) === 'read' && levelOf(p.sub(2)) === 'read', '#741 a stricter level reaches the finished item too');
  p.set('all');
  ok(levelOf(one) === 'read' && levelOf(p.sub(2)) === 'all', '#741 a finished item never gets a wider level');
}

// ---------- #315: Strict after plan mode, chosen or through the approval of a plan ----------
{
  const p = plan({ level: 'all' });
  p.set('plan');
  ok(p.levels() === 'all,all' && p.lines(KEPT).length === 1 && /item 1: EVERYTHING FREE.*item 2: EVERYTHING FREE.*start later: EVERYTHING FREE/.test(p.lines(KEPT)[0]), '#315 plan mode leaves the items alone and a line says what they run on', p.lines(KEPT).join('|'));
  p.set('ask');
  ok(p.levels() === 'ask,ask', '#315 a chosen Strict after plan mode reaches the running items', p.levels());
}
{
  const p = plan({ level: 'all' });
  p.set('plan');
  const q = question(p.parent, { tool: 'ExitPlanMode', input: {} });
  agent.decision(q.id, true, 'run', 'jan');
  ok(levelOf(p.parent) === 'ask' && p.levels() === 'all,all', '#315 approving a plan ends plan mode of the main chat only', `${levelOf(p.parent)} ${p.levels()}`);
  ok(/item 1: EVERYTHING FREE.*start later: strict/.test(p.lines(KEPT).at(-1)), '#315 ... with a line that names what goes on', p.lines(KEPT).at(-1));
  p.finish(1);
  ok(levelOf(p.sub(3)) === 'ask', '#315 ... and an item that starts after it is on Strict, like the main chat');
  p.set('ask');
  ok(levelOf(p.sub(2)) === 'ask', '#315 choosing the Strict that is already shown reaches the item that was left');
}
{
  const p = plan({ level: 'read' });
  p.set('plan');
  agent.decision(question(p.parent, { tool: 'ExitPlanMode', input: {} }).id, true, 'run-all', 'jan');
  ok(levelOf(p.parent) === 'all' && p.levels() === 'all,all', 'approving with Everything free is a choice: the items follow', p.levels());
}
{
  const p = plan({ level: 'ask' });
  setRules(p.sub(1), { pfSense: 'free' });
  addPrefixRule(p.sub(2), { tool: 'Bash', machine: 'lokaal (CT 116)', input: { command: 'uptime' } }, 'uptime');
  p.set('ask');
  ok(JSON.stringify(rulesOf(p.sub(1))) === '{}' && listPrefixRules(p.sub(2)).length === 0, '#315 a chosen Strict clears the rules of an item that is on Strict already');
  p.set('plan');
  ok(p.lines(KEPT).length === 0, 'no line about items that ask for everything');
}
{
  const p = plan({ level: 'read' });
  const [one, two] = [p.sub(1), p.sub(2)];
  db.exec(`CREATE TRIGGER broken BEFORE UPDATE OF level ON conversations WHEN NEW.id = '${one}' BEGIN SELECT RAISE(ABORT, 'broken sub-chat'); END`);
  p.set('ask');
  db.exec('DROP TRIGGER broken');
  ok(levelOf(two) === 'ask' && p.lines(/item 1 did not take over the new permissions: broken/).length === 1, 'an error in one sub-chat does not keep the others from following, and is said', p.lines(/did not/).join('|'));
}

// ---------- #481: an item that starts while the main chat is in plan mode ----------
{
  const p = plan({ level: 'all', rules: { pfSense: 'free', 'Proxmox-host': 'read' } });
  p.set('plan');
  p.finish(1);
  ok(levelOf(p.sub(3)) === 'all' && rulesOf(p.sub(3)).pfSense === 'free', '#481 it starts at the level from before plan mode', levelOf(p.sub(3)));
  agent.setAllRules(p.parent, { 'Proxmox-host': 'read' });
  p.finish(2);
  ok(levelOf(p.sub(4)) === 'all' && JSON.stringify(rulesOf(p.sub(4))) === '{"Proxmox-host":"read"}', '#481 a rule withdrawn during plan mode counts for the next item', JSON.stringify(rulesOf(p.sub(4))));
}
{
  const p = plan({ level: 'plan' });
  ok(p.levels() === 'ask,ask', '#481 a plan started from a chat in plan mode: Strict, never plan mode', p.levels());
}
{
  const p = plan({ level: 'all' });
  p.set('plan'); p.set('read'); p.set('plan');
  p.finish(1);
  ok(levelOf(p.sub(3)) === 'read', '#481 the last level before plan mode counts, not an older one', levelOf(p.sub(3)));
}
const restarted = (p) => JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { encoding: 'utf8', env: { ...process.env, LEVEL_TEST_RESTART: tmp, LEVEL_TEST_PLAN: JSON.stringify({ parent: p.parent, name: p.name }) } }).trim().split('\n').pop());
{
  const p = plan({ level: 'read', rules: { pfSense: 'free' } });
  p.set('plan');
  for (const n of [1, 2]) db.prepare("UPDATE conversations SET sdk_session = 's' WHERE id = ?").run(p.sub(n));
  const copy = db.prepare('SELECT extra FROM workplan_runs WHERE parent = ?').pluck().get(p.parent);
  const after = restarted(p);
  ok(after.main === 'plan' && after.later === 'read' && after.rules.pfSense === 'free', '#481 the level for later items survives a restart', JSON.stringify(after));
  ok(JSON.parse(copy).itemAccess?.level === 'read', '#481 it is stored with the run');
}
// A run that was stored before itemAccess existed resumes: later items follow the main chat, on Strict when it is in plan mode.
for (const [level, want] of [['all', 'all'], ['plan', 'ask']]) {
  const p = plan({ level: 'all' });
  p.set(level);
  for (const n of [1, 2]) db.prepare("UPDATE conversations SET sdk_session = 's' WHERE id = ?").run(p.sub(n));
  const { itemAccess: _gone, ...extra } = JSON.parse(db.prepare('SELECT extra FROM workplan_runs WHERE parent = ?').pluck().get(p.parent));
  db.prepare('UPDATE workplan_runs SET extra = ? WHERE parent = ?').run(JSON.stringify(extra), p.parent);
  const after = restarted(p);
  ok(after.main === level && after.later === want, `a run stored without itemAccess, main chat on ${level}: later items start on ${want}`, JSON.stringify(after));
}

// ---------- #483: a machine rule withdrawn in the main chat ----------
{
  const p = plan({ rules: { pfSense: 'free', 'Proxmox-host': 'free', workstation: 'read' } });
  setRules(p.sub(2), { ...rulesOf(p.sub(2)), own: 'free' });
  agent.setAllRules(p.parent, { 'Proxmox-host': 'read', workstation: 'read' });
  ok(JSON.stringify(rulesOf(p.sub(1))) === '{"Proxmox-host":"read","workstation":"read"}', '#483 a rule removed or lowered in the main chat is removed or lowered in a running item', JSON.stringify(rulesOf(p.sub(1))));
  ok(JSON.stringify(rulesOf(p.sub(2))) === '{"Proxmox-host":"read","workstation":"read","own":"free"}', '#483 a rule given in the sub-chat itself stays', JSON.stringify(rulesOf(p.sub(2))));
  ok(p.lines(/withdrawn from running item 1, 2: pfSense, Proxmox-host/).length === 1, '#483 a line in the main chat names the items and machines', p.lines(/withdrawn/).join('|'));
  agent.setAllRules(p.parent, { 'Proxmox-host': 'free', workstation: 'free', HomeAssistant: 'free' });
  ok(JSON.stringify(rulesOf(p.sub(1))) === '{"Proxmox-host":"read","workstation":"read"}', '#483 more freedom through a rule is not passed on to a running item');
  addPrefixRule(p.sub(1), { tool: 'Bash', machine: 'lokaal (CT 116)', input: { command: 'uptime' } }, 'uptime');
  agent.clearRules(p.parent);
  ok([1, 2].every((n) => JSON.stringify(rulesOf(p.sub(n))) === '{}') && listPrefixRules(p.sub(1)).length === 0, '#483 clearing all rules in the main chat clears those of the running items');
  ok(p.lines(/running item 1, 2 are cleared/).length === 1, '#483 ... with a line in the main chat');
}

// ---------- #741: the sub-chat of a finished item only ever gets stricter ----------
{
  const rules = { pfSense: 'free', 'Proxmox-host': 'free' };
  const p = plan({ level: 'all', rules });
  const one = p.finish(1);
  agent.setAllRules(p.parent, { 'Proxmox-host': 'read' });
  ok(JSON.stringify(rulesOf(one)) === '{"Proxmox-host":"read"}', '#741 a rule withdrawn in the main chat is withdrawn from a finished item', JSON.stringify(rulesOf(one)));
  ok(p.lines(/withdrawn from finished item 1: pfSense, Proxmox-host/).length === 1, '#741 ... with a line in the main chat', p.lines(/withdrawn/).join('|'));
  agent.setAllRules(p.parent, rules);
  ok(JSON.stringify(rulesOf(one)) === '{"Proxmox-host":"read"}', '#741 a rule given again is not passed on to it');
  agent.clearRules(p.parent);
  ok(JSON.stringify(rulesOf(one)) === '{}' && p.lines(/rules of finished item 1 are cleared/).length === 1, '#741 clearing all rules clears those of a finished item', JSON.stringify(rulesOf(one)));
  p.set('plan');
  ok(levelOf(one) === 'all', '#741 plan mode is about the main chat only');
  p.set('read');
  p.set('ask');
  ok(levelOf(one) === 'ask' && p.lines(/also applies to finished item 1: /).length === 2, '#741 every stricter level reaches it', levelOf(one));
  p.set('read');
  ok(levelOf(one) === 'ask', '#741 and no wider one', levelOf(one));
}

// ---------- an automatic lowering is not a choice of the user ----------
{
  const p = plan({ level: 'all', rules: { pfSense: 'free' } });
  guard.apply(p.parent, { ok: true, lowered: true, level: 'read', rules: {} });
  ok(levelOf(p.parent) === 'read' && p.levels() === 'all,all' && rulesOf(p.sub(1)).pfSense === 'free', '#399 a lowering for a held-back message leaves the running items alone', p.levels());
  ok(p.lines(KEPT).length === 1, '#399 ... with a line that says what they run on');
  p.finish(1);
  ok(levelOf(p.sub(3)) === 'all' && rulesOf(p.sub(3)).pfSense === 'free', '#399 an item that starts later keeps the level of the plan');
  p.set('read');
  p.finish(2);
  ok(levelOf(p.sub(3)) === 'read' && levelOf(p.sub(4)) === 'read' && JSON.stringify(rulesOf(p.sub(4))) === '{}', '#399 choosing the level that is shown applies it to all items');
}

// ---------- #308: Everything free as the answer to a question of an item ----------
// #740: it counts for the items of the plan only; the main chat keeps its level, its rules and its open question.
for (const level of ['ask', 'read']) {
  const p = plan({ level });
  const q = question(p.sub(1)), waits = question(p.sub(2)), own = question(p.parent);
  agent.decision(q.id, true, 'all', 'jan');
  ok(levelOf(p.parent) === level && p.levels() === 'all,all', `#740 main chat on ${level}: it keeps that level, the running items get Everything free`, `${levelOf(p.parent)} ${p.levels()}`);
  ok(waits.verdict() === 'allow', '#308 an open question of another item is released');
  ok(own.verdict() === null, '#740 an open question of the main chat itself stays open', String(own.verdict()));
  ok(p.lines(/item 1 got Everything free in its sub-chat \(jan\)/).length === 1, '#308 a line in the main chat says which item and who');
  p.finish(1);
  ok(levelOf(p.sub(3)) === 'all', '#308 the next item starts without asking');
  const two = p.finish(2);
  p.finish(3); p.finish(4);
  ok(W.state(p.parent) === null && levelOf(p.parent) === level, `#740 after the plan the main chat is still on ${level}`, `${levelOf(p.parent)} ${levelOf(two)}`);
}
// What the user does in the main chat after the grant: [name, action, level of an item that starts later]
for (const [name, act, later] of /** @type {[string, (p: any) => unknown, string][]} */ ([
  ['a rule given', (p) => agent.setAllRules(p.parent, { pfSense: 'read' }), 'all'],
  ['rules cleared', (p) => agent.clearRules(p.parent), 'all'],
  ['plan mode', (p) => p.set('plan'), 'all'],
  ['plan mode and a rule', (p) => { p.set('plan'); agent.setAllRules(p.parent, { pfSense: 'read' }); }, 'all'],
  ['Strict chosen', (p) => p.set('ask'), 'ask'],
  ['Read free chosen', (p) => p.set('read'), 'read'],
  ['plan mode, then Strict', (p) => { p.set('plan'); p.set('ask'); }, 'ask'],
])) {
  const p = plan({ level: 'read' });
  agent.decision(question(p.sub(1)).id, true, 'all', 'jan');
  act(p);
  p.finish(1);
  ok(levelOf(p.sub(3)) === later, `#740 after the grant, ${name}: an item that starts later runs on ${later}`, levelOf(p.sub(3)));
}
{
  const p = plan({ level: 'read' });
  p.set('plan');
  agent.decision(question(p.sub(1)).id, true, 'all', 'jan');
  p.finish(1);
  ok(levelOf(p.parent) === 'plan' && levelOf(p.sub(2)) === 'all' && levelOf(p.sub(3)) === 'all', '#308 a main chat in plan mode stays there; its items follow', `${levelOf(p.parent)} ${levelOf(p.sub(2))} ${levelOf(p.sub(3))}`);
}
{
  const p = plan({ level: 'read', owner: makeUser(db, 'eva', 'user').id });
  agent.decision(question(p.sub(1)).id, true, 'all', 'jan');
  ok(levelOf(p.parent) === 'read' && p.levels() === 'all,read', '#308 the main chat of a user without the admin role never gets Everything free this way', `${levelOf(p.parent)} ${p.levels()}`);
}
{
  const p = plan({ level: 'read' });
  agent.decision(question(p.sub(1)).id, true, 'machine', 'jan');
  ok(rulesOf(p.sub(1))['lokaal (CT 116)'] === 'free' && JSON.stringify(rulesOf(p.parent)) === '{}', 'a machine rule given in a sub-chat stays in that sub-chat');
}

// ---------- a bundled item ----------
{
  const small = 'klein (~0.1 M) · bundel';
  const p = plan({ level: 'all', items: [['one', 'geen', small], ['two', '1', small]] });
  p.set('plan');
  agent.decision(question(p.parent, { tool: 'ExitPlanMode', input: {} }).id, true, 'run', 'jan');
  const one = p.finish(1);
  ok(p.sub(2) === one && levelOf(one) === 'ask', 'an item bundled into a looser sub-chat runs on the level of the main chat', `${p.sub(2) === one} ${levelOf(one)}`);
}

// #756: a bundled item takes the rules of the main chat, and the sub-chat says so when that changes something.
/** @type {[string, object, (sub: string, p: any) => void, RegExp[], RegExp | null][]} */
const BUNDLED = [
  ['rules the user took away in the sub-chat', { pfSense: 'free', workstation: 'read' }, (sub) => agent.setLevel(sub, 'ask'), [/^Machine rules for the next item, taken from the main chat of the work plan: pfSense: everything, workstation: read-only$/], /rules of the main chat set for the next item \(pfSense: free, workstation: read\)/],
  ['one rule less', { pfSense: 'free', workstation: 'read' }, (sub) => setRules(sub, { workstation: 'read' }), [/taken from the main chat/], /set for the next item/],
  ['a rule of the sub-chat itself', {}, (sub) => setRules(sub, { pfSense: 'free' }), [/^The next item starts without machine rules/], /\(none\)/],
  ['a prefix rule', { pfSense: 'free' }, (sub) => prefixRule(sub), [/^Prefix rules given for the item before this one are removed: ls \(lokaal \(CT 116\)\)$/], /prefix rule \d+ removed/],
  ['a prefix rule and a rule', {}, (sub) => { prefixRule(sub); setRules(sub, { pfSense: 'read' }); }, [/^Prefix rules given/, /^The next item starts without/], /\(none\)/],
  ['nothing', { pfSense: 'free', workstation: 'read' }, () => {}, [], null],
  ['only the order', { pfSense: 'free', workstation: 'read' }, (sub) => setRules(sub, { workstation: 'read', pfSense: 'free' }), [], null],
];
const prefixRule = (sub) => addPrefixRule(sub, { tool: 'Bash', input: { command: 'ls /srv' }, machine: 'lokaal (CT 116)' }, 'ls', 'jan');
for (const [kind, rules, change, said, logged] of BUNDLED) {
  const small = 'klein (~0.1 M) · bundel', p = plan({ level: 'read', rules, items: [['one', 'geen', small], ['two', '1', small]] }), sub = p.sub(1);
  change(sub, p);
  const texts = () => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system' ORDER BY id").all(sub).map((r) => r.text).filter((x) => /next item|item before this one/.test(x));
  const events = db.prepare('SELECT COALESCE(MAX(id), 0) n FROM events').get().n;
  p.finish(1);
  const lines = texts(), log = db.prepare('SELECT text FROM events WHERE id > ?').all(events).map((r) => r.text).filter((x) => x.includes(sub) && /machine rules of the main chat|prefix rule/.test(x));
  ok(p.sub(2) === sub && JSON.stringify(Object.entries(rulesOf(sub)).sort()) === JSON.stringify(Object.entries(rules).sort()) && listPrefixRules(sub).length === 0, `#756 ${kind}: the next item has the rules of the main chat and no prefix rule`, JSON.stringify(rulesOf(sub)));
  ok(lines.length === said.length && said.every((re, i) => re.test(lines[i])), `#756 ${kind}: ${said.length ? 'the sub-chat says so' : 'no line'}`, lines.join(' | '));
  ok(logged ? log.some((x) => logged.test(x)) : log.length === 0, `#756 ${kind}: ${logged ? 'it is in the log' : 'nothing in the log'}`, log.join(' | '));
}

console.log(`${good} OK, ${bad} FAIL`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
