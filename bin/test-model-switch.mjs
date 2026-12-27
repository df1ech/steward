// #753: an answer from another model than the CLI process was started with is reported once, in the chat and for a
// work plan item also in its main chat.
import './fixtures/env.mjs';
import assert from 'node:assert/strict';

const { db } = await import('../lib/db.js');
await import('../lib/agent/schema.js');
const { noteModel } = await import('../lib/agent/stream.js');

let failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.slice(0, 300)}`); }
};
let n = 0;
const chat = (extra = {}) => {
  const id = `m${++n}`;
  db.prepare('INSERT INTO conversations (id, title, created, updated, model_choice, parent, plan_point) VALUES (?, ?, 1, 1, ?, ?, ?)')
    .run(id, id, extra.choice ?? '', extra.parent ?? null, extra.point ?? null);
  return id;
};
const answer = (model, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { model, content: [] } });
const lines = (id) => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system'").all(id).map((r) => r.text);
const proc = (model) => ({ o: { model } });
const FABLE = 'claude-fable-5-2';

const QUIET = {
  'the chosen model': [proc(FABLE), answer(FABLE)],
  'the chosen model with a date and a context suffix': [proc(FABLE), answer(`${FABLE}-20270101[1m]`)],
  'a suffix on the choice': [proc(`${FABLE}[1m]`), answer(FABLE)],
  'a sub-agent on its own model': [proc(FABLE), answer('claude-haiku-5-5', 'toolu_1')],
  'a synthetic message': [proc(FABLE), answer('<synthetic>')],
  'no model chosen (default)': [proc(undefined), answer('claude-opus-4-8')],
  'no model in the message': [proc(FABLE), answer(undefined)],
  'the local model': [proc('qwen'), answer('qwen4-35b'), 'lokaal-qwen4'],
};
for (const [name, [p, m, choice]] of Object.entries(QUIET)) {
  await test(`quiet: ${name}`, () => { const id = chat({ choice }); noteModel(id, p, m); assert.deepEqual(lines(id), []); });
}

await test('another model is said once, again after it went back and switched again', () => {
  const id = chat({ choice: FABLE }), say = (m) => noteModel(id, proc(FABLE), answer(m));
  say('claude-opus-4-8'); say('claude-opus-4-8');
  assert.equal(lines(id).length, 1);
  assert.match(lines(id)[0], /claude-opus-4-8 instead of the chosen Fable 5\.2/);
  say(FABLE); say('claude-opus-4-8');
  assert.equal(lines(id).length, 2);
});
await test('a work plan item also reports in the main chat', () => {
  const main = chat(), id = chat({ choice: FABLE, parent: main, point: 2 });
  noteModel(id, proc(FABLE), answer('claude-opus-5-6'));
  assert.match(lines(main)[0], /Item 2: Claude Code answers with Opus 5\.6/);
});
await test('another sub-chat does not write in its parent', () => {
  const main = chat(), id = chat({ parent: main });
  noteModel(id, proc(FABLE), answer('claude-opus-5-6'));
  assert.equal(lines(main).length, 0);
  assert.equal(lines(id).length, 1);
});
process.exit(failed ? 1 : 0);
