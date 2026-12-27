// #677: a running session keeps the system prompt it started with, so a part that changes later goes along once with the
// next message: work plan mode on and off, the working rules, the instructions of the installation.
import './fixtures/env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFakeClaude, useFakeClaude, until } from './fixtures/fake-claude.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-prompt-'));
const answerFile = path.join(tmp, 'answer.txt'), turnsLog = path.join(tmp, 'turns.log'), memory = path.join(tmp, 'memory');
fs.mkdirSync(memory);
fs.writeFileSync(answerFile, 'ok');
fs.writeFileSync(path.join(memory, 'werkregels.md'), 'RULE-ONE');
process.env.STEWARD_MEMORY = memory;
useFakeClaude(writeFakeClaude(tmp, { answerFile, turnsLog }), path.join(tmp, 'data'));
fs.mkdirSync(path.join(tmp, 'data'));

const agent = await import('../lib/agent.js');
const { setSwitches, switchesOf, saveSwitches } = await import('../lib/agent/switches.js');
const { promptUpdate, afterCut } = await import('../lib/agent/prompt-update.js');
const { instructions } = await import('../lib/agent/prompts.js');
const { db } = await import('../lib/db.js');

let failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.slice(0, 400)}`); }
};
const sent = () => fs.readFileSync(turnsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const answers = (id) => db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation = ? AND role = 'assistant'").get(id).n;
const say = async (id, text) => {
  const before = answers(id);
  agent.send(id, text);
  assert.ok(await until(() => answers(id) > before && !agent.list().find((c) => c.id === id)?.busy), 'turn ended');
  await new Promise((r) => setTimeout(r, 50));
  return sent().at(-1);
};
const rules = /# Work plan \(switch on for this chat\)/;

const id = agent.fresh();
await test('a new chat gets everything in the system prompt, nothing behind the message', async () => {
  assert.doesNotMatch(await say(id, 'one'), /changed since this chat started/);
});
await test('work plan switched on in a running chat: the rules go along once', async () => {
  setSwitches(id, { workplan: true });
  assert.match(await say(id, 'two'), rules);
  assert.doesNotMatch(await say(id, 'three'), rules);
});
await test('work plan switched off again: that is said once', async () => {
  setSwitches(id, { workplan: false });
  assert.match(await say(id, 'four'), /Work plan mode: switched off/);
  assert.doesNotMatch(await say(id, 'five'), /Work plan mode/);
});
await test('on and off before a message: nothing to say', async () => {
  setSwitches(id, { workplan: true }); setSwitches(id, { workplan: false });
  assert.doesNotMatch(await say(id, 'six'), /Work plan/);
});
await test('changed working rules go along once; a slash command is left alone', async () => {
  fs.writeFileSync(path.join(memory, 'werkregels.md'), 'RULE-TWO');
  assert.equal(await say(id, '/context'), '/context');
  assert.match(await say(id, 'seven'), /Working rules: changed[\s\S]*RULE-TWO/);
  assert.doesNotMatch(await say(id, 'eight'), /RULE-TWO/);
  assert.match(instructions(id), /RULE-TWO/);
});
await test('after the session is cut back the current parts go again', async () => {
  saveSwitches(id, afterCut(switchesOf(id)));
  assert.match(await say(id, 'nine'), /RULE-TWO/);
});
await test('a chat from before this version: only work plan mode that is on is sent', () => {
  const old = agent.fresh();
  setSwitches(old, { workplan: true });
  const s = switchesOf(old); delete s.promptSeen; delete s.promptSent; saveSwitches(old, s);
  const text = promptUpdate(old, true);
  assert.match(text, rules);
  assert.doesNotMatch(text, /RULE-TWO/);
  assert.equal(promptUpdate(old, true), '');
  const s2 = switchesOf(old); delete s2.promptSeen; delete s2.promptSent; saveSwitches(old, s2);
  setSwitches(old, { workplan: false });
  assert.match(promptUpdate(old, true), /Work plan mode: switched off/);
});
await test('without a session (new, handed over, rewound to the start) nothing is added', () => {
  assert.equal(promptUpdate(id, false), '');
  assert.equal(switchesOf(id).promptSent, undefined);
});
process.exit(failed ? 1 : 0);
