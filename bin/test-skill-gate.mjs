#!/usr/bin/env node
// A large skill asks first (lib/agent/skill-gate.js, lib/agent/skill-size.js), over the real permission socket: the question
// at every level, its three answers, what a chat remembers, a skill the user typed, where nobody can answer (an item of an
// unattended plan, a scheduled task), and the size as measured from the stream of a turn.
// Usage: node bin/test-skill-gate.mjs   (throwaway database, fake CLI, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { tempData, counter, until } from './fixtures/harness.mjs';
import { chatEngine } from './fixtures/chat-engine.mjs';

const tmp = tempData('skill-gate'), plans = path.join(tmp, 'plans'), claude = path.join(tmp, 'claude');
fs.mkdirSync(plans);
for (const [name, size] of Object.entries({ 'own-large': 40_000, 'own-small': 4000 })) {
  fs.mkdirSync(path.join(claude, 'skills', name), { recursive: true });
  fs.writeFileSync(path.join(claude, 'skills', name, 'SKILL.md'), 'x'.repeat(size));
}
const SOCKET = path.join(tmp, 'perm.sock');
const { db, agent, W, idle, server, msgs } = await chatEngine(tmp, { STEWARD_PERMISSION: SOCKET, STEWARD_WORKPLANS: plans, STEWARD_REPORTS: path.join(tmp, 'reports'), STEWARD_CLAUDE_DIR: claude, STEWARD_MEASUREMENTS: path.join(tmp, 'm.csv') });
const { config } = await import('../lib/config.js');
const { keep } = await import('../lib/agent/messages.js');
const { permissions } = await import('../lib/agent/state.js');
const { recordSize, sizeOf } = await import('../lib/agent/skill-size.js');
const { skillAllowed } = await import('../lib/agent/skill-gate.js');
const { parsePlan } = await import('../lib/workplan/plan.js');
const { ok, done } = counter();

const HANG_MS = 3000;
let seq = 0;
// A Skill call over the socket. → { asked: the open question or null, answer(): what the CLI hears }
async function call(conversation, skill) {
  let answer = null;
  const c = net.connect(SOCKET);
  let buf = '';
  c.on('data', (d) => { buf += d; if (buf.includes('\n')) { answer = JSON.parse(buf).answer; c.end(); } });
  c.write(`${JSON.stringify({ id: ++seq, conversation, tool_name: 'Skill', input: { skill } })}\n`);
  const open = () => [...permissions.values()].find((t) => t.conversation === conversation)?.request ?? null;
  await until(() => answer || open(), HANG_MS);
  return { asked: answer ? null : open(), answer: async () => { await until(() => answer, HANG_MS); return answer; } };
}
const verdictOf = async (conversation, skill) => { // answers a question with deny
  const r = await call(conversation, skill);
  if (r.asked) agent.decision(r.asked.id, false, null, 'test');
  const a = await r.answer();
  return r.asked ? (r.asked.skill ? 'size' : 'ask') : a?.behavior ?? 'hangs';
};
const lastLine = (id) => msgs(id, 'system').at(-1)?.text || '';

// ---------- the question, at every level ----------
for (const level of ['ask', 'read', 'all', 'plan']) {
  const id = agent.fresh(level, '');
  const r = await call(id, 'claude-api');
  ok(r.asked?.skill?.name === 'claude-api' && r.asked.skill.tokens === 54_000, `${level}: a large skill asks, with its size`, JSON.stringify(r.asked?.skill));
  ok(/load skill claude-api: about 54.000 tokens/.test(r.asked?.caption || ''), `${level}: the size is in the text of the bell and the notification`, r.asked?.caption);
  agent.decision(r.asked.id, false, null, 'test');
  const a = await r.answer();
  ok(a.behavior === 'deny' && /not loaded/.test(a.message) && /54000 tokens/.test(a.message) && /Do not call it again/.test(a.message) && /documentation/.test(a.message), `${level}: "do not load" tells Claude why and what to do instead`, a.message);
}
{
  const id = agent.fresh('all', '');
  const r = await call(id, 'claude-api');
  agent.decision(r.asked.id, false, null, 'test', { reason: 'only the price table' });
  ok(/Their reason: only the price table/.test((await r.answer()).message), 'a reason of the user goes along');
  const again = await call(id, 'claude-api');
  agent.decision(again.asked.id, true, null, 'test');
  ok((await again.answer()).behavior === 'allow', '"load" loads it');
  ok(await verdictOf(id, 'claude-api') === 'size', '"load" counts for this time only');
}

// ---------- small, own and unknown skills ----------
recordSize('small-one', '2.1.357', 16_000);
const free = agent.fresh('all', ''), strict = agent.fresh('ask', '');
ok(await verdictOf(free, 'small-one') === 'allow', 'a small skill loads without a question on Everything free');
ok(await verdictOf(strict, 'small-one') === 'ask', 'a small skill on Strict gets the ordinary question');
ok(await verdictOf(free, 'never-seen') === 'allow', 'a skill of unknown size loads');
ok(await verdictOf(free, 'own-large') === 'size' && await verdictOf(free, 'own-small') === 'allow', 'an own skill counts by its SKILL.md');
ok(sizeOf('../skills/own-large') === null && sizeOf('constructor') === null, 'a name that is no skill folder has no size');
ok(await verdictOf(free, '/claude-api') === 'size', 'a slash before the name changes nothing');

// ---------- the threshold ----------
const limit = config.limits.skill_ask_tokens;
ok(limit === 10_000, 'the default threshold is 10,000 tokens', String(limit));
recordSize('edge', '1', 26_000);
ok(await verdictOf(free, 'edge') === 'allow', 'exactly the threshold asks nothing');
recordSize('edge', '1', 26_003);
ok(await verdictOf(free, 'edge') === 'size', 'just above it asks');
config.limits.skill_ask_tokens = 0;
ok(await verdictOf(free, 'claude-api') === 'allow', '0 = never ask');
config.limits.skill_ask_tokens = limit;

// ---------- always in this chat ----------
{
  const id = agent.fresh('ask', ''), other = agent.fresh('all', '');
  const [one, two] = [await call(id, 'claude-api'), await call(id, 'claude-api')];
  agent.setLevel(id, 'all');
  ok(permissions.has(one.asked.id), 'Everything free does not answer the open question about the size');
  for (const rule of ['all', 'machine', 'fixed']) {
    let refused = false;
    try { agent.decision(one.asked.id, true, rule, 'test'); } catch { refused = true; }
    ok(refused && permissions.has(one.asked.id), `the rule '${rule}' does not fit this question`);
  }
  agent.decision(one.asked.id, true, 'skill', 'test');
  ok((await one.answer()).behavior === 'allow' && (await two.answer()).behavior === 'allow', '"always in this chat" loads it, and a second open question for it too');
  ok(skillAllowed(id, 'claude-api') && !skillAllowed(other, 'claude-api'), 'the choice is kept with this chat only');
  ok(await verdictOf(id, 'claude-api') === 'allow', 'from then on it loads without a question');
  ok(/skill always allowed in this chat/.test(lastLine(id)), 'and the chat says so', lastLine(id));
  ok(await verdictOf(id, 'own-large') === 'size', 'another large skill still asks');
  ok(await verdictOf(other, 'claude-api') === 'size', 'another chat still asks');
  agent.setLevel(id, 'ask');
  ok(await verdictOf(id, 'claude-api') === 'size', 'back to Strict clears it');
  const bash = agent.fresh('ask', '');
  const q = await call(bash, 'small-one');
  let refused = false;
  try { agent.decision(q.asked.id, true, 'skill', 'test'); } catch { refused = true; }
  ok(refused, 'the rule for a skill does not fit an ordinary question');
  agent.decision(q.asked.id, false, null, 'test');
}

// ---------- typed by the user ----------
for (const [text, user, want] of [['please use /claude-api, for the prices', 'boss', 'allow'], ['see /srv/claude-api or claude-api', 'boss', 'size'], ['use /claude-api-old', 'boss', 'size'], ['use /claude-api', null, 'size'], ['use /claude-api', 'main chat', 'size']]) {
  const id = agent.fresh('all', '');
  keep(id, 'user', text, user ? { user } : null);
  ok(await verdictOf(id, 'claude-api') === want, `message "${text}" from ${user || 'nobody'}: ${want}`);
}

// ---------- where nobody can answer ----------
const refusedAtOnce = async (id, name) => {
  const start = Date.now(), r = await call(id, 'claude-api'), a = r.asked ? null : await r.answer();
  ok(a?.behavior === 'deny' && /Nobody is here/.test(a.message) && /Do not call it again/.test(a.message) && Date.now() - start < HANG_MS, `${name}: refused at once, with the reason`, a?.message || 'a question');
  ok(agent.statusOf(id) !== 'waiting' && /nobody here to ask/.test(lastLine(id)), `${name}: never waiting, and the chat says why`, lastLine(id));
};
await refusedAtOnce(agent.fresh('all', '', '', { planning: 'task-1' }), 'a scheduled task');
{
  const id = agent.fresh('all', '');
  agent.setSwitches(id, { fullSelf: true });
  await refusedAtOnce(id, 'the main chat of an unattended run');
}
const item = (extra = '') => `- [ ] one${extra ? ' x' : ''}\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n${extra}`;
W.inject({ send: () => {}, stop: async () => true, notifyHA: () => {} });
function plan(name, head, extra) {
  fs.writeFileSync(path.join(plans, `${name}.md`), `# Plan\n\n${head}\n${item(extra)}`);
  const parent = agent.fresh('all', 'auto', '');
  W.start(parent, name);
  return W.state(parent).active[0].sub;
}
await refusedAtOnce(plan('alone', 'Unattended: yes'), 'an item of an unattended plan');
ok(await verdictOf(plan('alone-listed', 'Unattended: yes', '  Skills: dataviz, claude-api\n'), 'claude-api') === 'allow', 'an unattended item that lists the skill loads it');
ok(await verdictOf(plan('attended', 'Unattended: no'), 'claude-api') === 'size', 'an item of an attended plan asks');
const skillsOf = (line) => JSON.stringify(parsePlan(`x\n${item(line)}`).points[0].skills);
ok(skillsOf('  Skills: /claude-api, dataviz.\n') === '["claude-api","dataviz"]' && skillsOf('  Skills: none\n') === '[]' && skillsOf('') === '[]', 'the "Skills:" line of an item is read');

// ---------- the measured size ----------
{
  const id = agent.fresh('all', '');
  const turn = async (text) => { agent.send(id, text); await until(() => idle(id)); };
  await turn('SKILL measured 52000');
  ok(sizeOf('measured') === 20_000, 'the size is measured from the stream', String(sizeOf('measured')));
  await turn('SKILL measured 0');
  ok(sizeOf('measured') === 20_000, 'a skill that is still in the context keeps its size', String(sizeOf('measured')));
  await turn('SKILL measured 78000');
  ok(sizeOf('measured') === 30_000, 'the next time it is loaded the size is updated', String(sizeOf('measured')));
  await turn('SKILL refused -1');
  ok(sizeOf('refused') === null, 'a refused call measures nothing');
  ok(await verdictOf(free, 'measured') === 'size', 'an unknown skill that turned out large asks the next time');
  await turn('SKILL claude-api 13000');
  ok(sizeOf('claude-api') === 5000 && await verdictOf(free, 'claude-api') === 'allow', 'a measured size goes before the start value');
  recordSize('two-versions', '1.0.0', 2600);
  await new Promise((r) => setTimeout(r, 5)); // measured at another moment
  recordSize('two-versions', '2.0.0', 5200);
  ok(sizeOf('two-versions', '1.0.0') === 1000 && sizeOf('two-versions', '2.0.0') === 2000 && sizeOf('two-versions', '3.0.0') === 2000, 'the size counts per CLI version; a new version starts with the last one');
}

db.pragma('wal_checkpoint');
await server.close?.();
done();
