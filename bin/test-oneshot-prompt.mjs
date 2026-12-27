// A side question, a handoff and the answer check (lib/agent/oneshot.js) start the CLI with the system prompt of the chat
// they belong to, or the cache of that chat is of no use (#784); and chat_info finds a chat by its title whatever the
// capitals and accents (#785, lib/chat-info.js). Usage: node bin/test-oneshot-prompt.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { counter, planData, until } from './fixtures/harness.mjs';
import { chatEngine } from './fixtures/chat-engine.mjs';

const { tmp } = planData('oneshot-prompt');
const { ok, done } = counter();
// A CLI that writes down its options and the prompt file, then goes on as the fake CLI.
const log = path.join(tmp, 'started.log');
const fake = path.join(tmp, 'claude.mjs'), engine = path.join(import.meta.dirname, 'fixtures', 'fake-claude-control.mjs');
fs.writeFileSync(fake, `#!${process.execPath}
import fs from 'node:fs';
const a = process.argv, of = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : null);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ prompt: fs.readFileSync(of('--append-system-prompt-file'), 'utf8'), off: of('--disallowed-tools').split(/[ ,]+/).sort(), once: a.includes('--no-session-persistence') }) + '\\n');
await import(${JSON.stringify(engine)});
`, { mode: 0o755 });
const { db, agent, idle } = await chatEngine(tmp, { STEWARD_CLAUDE_BIN: fake });
const { runLoose } = await import('../lib/agent/oneshot.js');
const { profilePromptOf } = await import('../lib/agent/profile-prompt.js');
const { newSub } = await import('../lib/agent/subchats.js');
const { saveSwitches, switchesOf } = await import('../lib/agent/switches.js');

const main = agent.fresh('read', 'claude-sonnet-5-6');
const withProfile = agent.fresh('read', 'claude-sonnet-5-6');
profilePromptOf(withProfile); // makes the column
db.prepare("UPDATE conversations SET profile_prompt = 'Always answer with a checklist.' WHERE id = ?").run(withProfile);
const planner = agent.fresh('read', 'claude-sonnet-5-6');
saveSwitches(planner, { ...switchesOf(planner), workplan: true });
const item = newSub(main, 1, 'item', null, { last: 'small', text: 'x' });
const code = newSub(main, 2, 'code item', null, { last: 'small', text: 'x', kind: 'code' });
const started = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

for (const [name, id] of [['a plain chat', main], ['a chat with a profile', withProfile], ['work plan mode', planner], ['an item sub-chat', item], ['a code item', code]]) {
  fs.rmSync(log, { force: true });
  agent.send(id, 'hello');
  await until(() => idle(id));
  await runLoose('a question', db.prepare('SELECT * FROM conversations WHERE id = ?').get(id));
  const [chat, loose] = [started().find((x) => !x.once), started().find((x) => x.once)];
  ok(chat && loose && loose.prompt === chat.prompt, `#784 ${name}: the same system prompt as the chat`, `${chat?.prompt.length} / ${loose?.prompt.length}`);
  ok(chat?.off.every((t) => loose?.off.includes(t)), `#784 ${name}: nothing is on that is off in the chat`, JSON.stringify([chat?.off, loose?.off]));
}

// ---------- #785: titles ----------
const { chatInfo } = await import('../lib/chat-info.js');
const user = Number(db.prepare("INSERT INTO users (name, password, created, role) VALUES ('anna', 'x', 1, 'admin')").run().lastInsertRowid);
const caller = agent.fresh('read', '', '', { owner: user });
for (const [title, ref] of [['Één Überblick', 'één überblick'], ['één überblick 2', 'ÉÉN ÜBERBLICK 2'], ['Straße Ñandú', 'straße ñandú'], ['Обзор Сети', 'обзор сети'], ['ΣΕΛΊΔΑ', 'σελίδα'], ['Plain Title', 'plain title'], ['Cafe\u0301 plan', 'Café Plan'], ['Résumé', 're\u0301sume\u0301'], ['100% _x_', '100% _X_']]) {
  const id = agent.fresh('read');
  db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id);
  ok(chatInfo(caller, { chat: ref }).includes(`(${id})`), `#785 "${ref}" finds "${title}"`);
}
for (const ref of ['een uberblick', 'überblick', 'Plain', '%', 'plain title x']) ok(/No such chat/.test(chatInfo(caller, { chat: ref })), `#785 "${ref}" finds nothing: the title must be the same`);
done();
