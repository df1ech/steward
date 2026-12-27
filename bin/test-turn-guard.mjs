#!/usr/bin/env node
// #240: every turn ends through finishTurn (lib/agent/turn.js, lib/agent/turn-finish.js), also when it fails before the
// CLI process runs. An exception while starting the process (here: the MCP config file cannot be written) must not leave
// the chat busy, the queue must drain, and a refused turn (local model not running, the same path as the CLI version
// guard) must reach the turn listeners at once, so a work plan subchat fails right away with the reason instead of
// "no RESULT line" after the watchdog grace.
// Usage: node bin/test-turn-guard.mjs   (throwaway data folder, fake Claude CLI, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFakeClaude, useFakeClaude, until } from './fixtures/fake-claude.mjs';
import { counter } from './fixtures/harness.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-guard-test-'));
const answerFile = path.join(tmp, 'answer.txt');
fs.writeFileSync(answerFile, 'Answer from the fake CLI');
useFakeClaude(writeFakeClaude(tmp, { answerFile, turnsLog: path.join(tmp, 'turns.jsonl') }), path.join(tmp, 'data'));

const { ok, done } = counter();

const agent = await import('../lib/agent.js');
const { LOCAL } = await import('../lib/agent/models.js');
const { DATA } = await import('../lib/db.js');
const { mcpChatFile } = await import('../lib/agent/switches.js');
const texts = (id, role) => agent.retrieve(id).messages.filter((m) => m.role === role).map((m) => m.text);
const ready = [];
agent.onTurnReady((id, info) => ready.push({ id, ...info }));

// ---------- openProcess throws: the MCP config file is a directory, so writing it fails ----------
const c = agent.fresh('all', '');
const blocked = [path.join(DATA, 'mcp.json'), mcpChatFile(c)]; // shared file and the chat's own (servers off)
for (const f of blocked) { fs.rmSync(f, { force: true }); fs.mkdirSync(path.join(f, 'block'), { recursive: true }); }
agent.send(c, 'first');
agent.send(c, 'second'); // queued behind the first
ok(await until(() => texts(c, 'error').length >= 2 && agent.statusOf(c) === 'error'), 'lib/agent/turn.js: an exception while starting the process ends the turn in error (not busy) and the queued message runs too',
  `${agent.statusOf(c)}, ${texts(c, 'error').length} error line(s)`);
ok(ready.filter((r) => r.id === c).length >= 1 && ready.filter((r) => r.id === c).every((r) => r.status === 'error'), 'the turn listeners hear about the failed turn', JSON.stringify(ready.filter((r) => r.id === c)));
ok(!agent.isBusy(c), 'the chat is not busy any more');
for (const f of blocked) fs.rmSync(f, { recursive: true, force: true });
agent.send(c, 'third');
ok(await until(() => agent.statusOf(c) === 'done' && texts(c, 'assistant').includes('Answer from the fake CLI')), 'after the cause is gone the next turn runs normally');

// ---------- a refused turn (local model not running) reaches the listeners at once ----------
const l = agent.fresh('all', LOCAL);
const t0 = Date.now();
agent.send(l, 'anyone there?');
ok(await until(() => ready.some((r) => r.id === l)), 'lib/agent/turn-finish.js: a refused turn is reported to the turn listeners (work plan) at once', `${Date.now() - t0} ms`);
const r = ready.find((x) => x.id === l);
ok(r?.status === 'error' && agent.statusOf(l) === 'error', 'the refused turn ends in error, so a work plan item fails with that reason', JSON.stringify(r));
ok(texts(l, 'error').some((t) => t.includes('local model is not running')), 'the refusal text is in the chat');
ok(!agent.isBusy(l), 'the refused chat is not busy');

done();
