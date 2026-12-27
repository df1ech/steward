#!/usr/bin/env node
// Open permission questions when a level or rule changes (lib/agent/approvals.js): what is released, what stays open, the
// line and the audit event of a release, and which rule fits which question (#346, #492, #493). Over the real permission
// socket, on a throwaway database.
// Usage: node bin/test-approvals-release.mjs
import './fixtures/env.mjs';
import { connect } from 'node:net';
import { tempData, counter } from './fixtures/harness.mjs';

const SOCKET = `${tempData('approvals-release')}/perm.sock`;
Object.assign(process.env, { STEWARD_PERMISSION: SOCKET });
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const rules = await import('../lib/agent/rules.js');
(await import('../lib/agent/rule-seal.js')).sealPermissions(); // as server.js does: a write past the seal would show up here as Strict
const server = await agent.startPermission({ socket: SOCKET });

/** @type {[string, any]} */
const REMOTE = ['Bash', { command: 'ssh workstation systemctl restart nginx' }];
/** @type {[string, any]} */
const LOCAL_WRITE = ['Bash', { command: 'rm -f /srv/some-file' }];
/** @type {[string, any]} */
const CARD = ['AskUserQuestion', { questions: [{ question: 'Which one?', header: 'Pick', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] }];
/** @type {[string, any]} */
const EXIT_PLAN = ['ExitPlanMode', { plan: '# plan' }];

const opened = [];
agent.subscribe((e) => { if (e.kind === 'permission') opened.push(e.data); });
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); } return null; };
let seq = 0;
// Opens a question that stays open. → { id, verdict() } with verdict() null while nobody (and nothing) answered it.
async function open(conversation, [tool_name, input]) {
  const before = opened.length;
  let answer = null, buf = '';
  const c = connect(SOCKET);
  c.on('data', (d) => { buf += d; if (buf.includes('\n')) { answer = JSON.parse(buf).answer.behavior; c.end(); } });
  c.write(`${JSON.stringify({ id: ++seq, conversation, tool_name, input })}\n`);
  await until(() => opened.length > before);
  return { id: opened.at(-1)?.id, verdict: () => answer };
}
const isOpen = (chat, q) => agent.retrieve(chat).permissions.some((p) => p.id === q.id);
const released = (q) => until(() => q.verdict() === 'allow');
const threw = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const lines = (chat) => agent.retrieve(chat).messages.filter((m) => m.role === 'system').map((m) => m.text);
const audits = (chat) => db.prepare("SELECT text, details FROM events WHERE kind = 'permission' AND details IS NOT NULL ORDER BY id").all().map((r) => ({ text: r.text, ...JSON.parse(r.details) })).filter((r) => r.conversation === chat);

// ---------- #346: a question card of Claude does not stop the others ----------
{
  const chat = agent.fresh('ask', '');
  const card = await open(chat, CARD), action = await open(chat, LOCAL_WRITE);
  ok(threw(() => agent.setLevel(chat, 'all')) === '', '#346 Everything free with an open question card: no error');
  ok(await released(action) && !isOpen(chat, action), '#346 the other open question is released');
  ok(isOpen(chat, card) && card.verdict() === null, '#346 the card itself stays open for a person');
  agent.decision(card.id, false, null, 'test');
}
{
  const a = agent.fresh('ask', ''), b = agent.fresh('ask', '');
  const card = await open(a, CARD), waits = await open(b, REMOTE), asked = await open(b, REMOTE);
  ok(threw(() => agent.decision(asked.id, true, 'fixed', 'test')) === '', '#346 a permanent rule with a card open in another chat: no error');
  ok(await released(waits) && isOpen(a, card), '#346 the permanent rule releases what it frees; the card stays');
  rules.setFixedRules([]);
  agent.decision(card.id, false, null, 'test');
}

// ---------- #492: plan mode, the line and the audit event ----------
{
  const planning = agent.fresh('plan', ''), other = agent.fresh('ask', '');
  const inPlan = await open(planning, REMOTE), asked = await open(other, REMOTE), second = await open(other, REMOTE);
  agent.decision(asked.id, true, 'fixed', 'jan');
  ok(await released(second), '#492 the same rule releases a question of a chat outside plan mode');
  ok(isOpen(planning, inPlan) && inPlan.verdict() === null, '#492 a rule releases nothing in a chat in plan mode');
  const line = lines(other).find((x) => /Open question allowed/.test(x)) || '';
  ok(/^Open question allowed without asking \(permanent rule\): .*systemctl restart nginx/.test(line), '#492 the line names the release and why', line);
  const audit = audits(other).find((x) => x.released);
  ok(audit?.released === 'permanent rule' && audit.command === REMOTE[1].command && audit.user === 'jan' && audit.allow === true, '#492 a release leaves an audit event with the command and who gave the rule', JSON.stringify(audit));
  rules.setFixedRules([]);
  agent.decision(inPlan.id, false, null, 'test');
}
{
  const chat = agent.fresh('ask', '');
  const q = await open(chat, LOCAL_WRITE);
  agent.setLevel(chat, 'all', { by: 'jan' });
  await released(q);
  ok(audits(chat).some((x) => x.released === 'everything free'), '#492 a release by the level leaves an audit event too');
}

// ---------- #493: which rule fits which question ----------
const PLAN_RULES = [null, 'run', 'run-all'], ACTION_RULES = [null, 'machine', 'fixed', 'all'];
for (const [name, action, fits] of /** @type {[string, [string, any], any[]][]} */ ([['a plan', EXIT_PLAN, PLAN_RULES], ['an action', REMOTE, ACTION_RULES]])) {
  for (const rule of new Set([...PLAN_RULES, ...ACTION_RULES, 'prefix', 'fallback', 'nonsense'])) {
    if (action === REMOTE && ['prefix', 'fallback'].includes(rule)) continue; // these fit, but not this command
    const chat = agent.fresh(action === EXIT_PLAN ? 'plan' : 'ask', '');
    const q = await open(chat, action);
    const error = threw(() => agent.decision(q.id, true, rule, 'test'));
    const taken = fits.includes(rule);
    ok(taken ? error === '' && await released(q) : /does not fit/.test(error) && isOpen(chat, q), `#493 ${name} answered with rule ${rule}: ${taken ? 'taken' : 'refused, the question stays open'}`, error);
    if (!taken) {
      ok(rules.levelOf(chat) === (action === EXIT_PLAN ? 'plan' : 'ask') && rules.fixedRules().length === 0, '... and nothing changed');
      agent.decision(q.id, false, null, 'test');
    }
    rules.setFixedRules([]);
  }
}
{
  const chat = agent.fresh('ask', '');
  const q = await open(chat, REMOTE);
  ok(threw(() => agent.decision(q.id, false, 'run', 'test')) === '' && await until(() => q.verdict() === 'deny'), '#493 a denial goes through whatever rule comes with it');
}

await server.close();
done();
