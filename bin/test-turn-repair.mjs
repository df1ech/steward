#!/usr/bin/env node
// Unit tests of the turn repairs (#164 #165 #167): the CLI is asked for thinking summaries, an empty thinking block still
// leaves a row with the duration, and a summary without markup still gets a title.
import './fixtures/env.mjs';
import fs from 'node:fs';
import { thinkLabel } from '../public/js/think-title.js';

const results = [];
const ok = (c, name, extra = '') => { results.push(Boolean(c)); console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${c || !extra ? '' : ` — ${extra}`}`); };

ok(thinkLabel('**Bold one**\nrest') === 'Bold one', 'thinkLabel: bold title wins');
ok(thinkLabel("I'm multiplying 17 by 23. Then I add.\n\nmore") === "I'm multiplying 17 by 23.", 'thinkLabel: first sentence of a plain summary', thinkLabel("I'm multiplying 17 by 23. Then I add."));
ok(thinkLabel('x'.repeat(200)).length === 80 && thinkLabel('') === '', 'thinkLabel: clipped, empty stays empty');

const permission = await import('../lib/permission.js');
for (const o of [permission.cliOptions(7), permission.cliOptions(7, { deny: true })]) {
  ok(JSON.parse(fs.readFileSync(o.settings, 'utf8')).showThinkingSummaries === true, 'CLI settings ask for thinking summaries', o.settings);
}
const local = JSON.parse(fs.readFileSync(permission.localSettings(), 'utf8'));
ok(local.showThinkingSummaries === true && local.hooks?.PreToolUse, 'local-model settings too, hook kept');
// The hook is one process; when it fails the CLI carries on, unless a rule in the same file asks for every tool (steward #494).
for (const file of [permission.cliOptions(7).settings, permission.cliOptions(7, { deny: true }).settings, permission.localSettings()]) {
  const { permissions, hooks } = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok(permissions?.ask?.includes('*') && !permissions.allow && hooks.PreToolUse[0].matcher === '*', 'the CLI settings ask for every tool by rule and by hook', file);
}

const agent = await import('../lib/agent.js');
const { db } = await import('../lib/db.js');
const { handleStreamMessage } = await import('../lib/agent/stream.js');
const ID = agent.fresh('ask', 'sonnet', 'low', {});
const now = Date.now();
const ctx = { id: ID, s: { taskList: new Map() }, local: false, base: 0, perMessage: new Map(), outPerMessage: new Map(), running: 0, lastUsage: null, p: {}, startedAt: now - 9000, mark: now - 7000, thinks: 'x' };
handleStreamMessage(ctx, { type: 'assistant', uuid: 'u1', message: { id: 'm1', content: [{ type: 'thinking', thinking: '', signature: 'abc' }, { type: 'text', text: 'Hi.' }], usage: { input_tokens: 1, output_tokens: 2 } } });
const rows = db.prepare('SELECT role, text, details FROM messages WHERE conversation = ? ORDER BY id').all(ID);
const t0 = rows.find((r) => r.role === 'thinking');
ok(t0 && t0.text === '' && JSON.parse(t0.details).durationMs >= 6900, 'an empty thinking block is kept with its duration', JSON.stringify(rows));

const bad = results.filter((r) => !r).length;
console.log(`\n${results.length - bad} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
