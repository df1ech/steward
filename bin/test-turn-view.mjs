#!/usr/bin/env node
// Unit tests of the turn structure (#138-#141): the thinking title, and the backend part: duration/tokens/cost added to the
// closing answer, the thinking time, and that nothing else in the details of existing messages is touched.
import './fixtures/env.mjs';
import { thinkTitle } from '../public/js/think-title.js';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${!c && extra ? ` — ${extra}` : ''}`); };

ok(thinkTitle('**Checking the disk usage**\nLet me look.') === 'Checking the disk usage', 'thinkTitle: first bold phrase');
ok(thinkTitle('some words\n## Plan the change\nmore') === 'Plan the change', 'thinkTitle: heading');
ok(thinkTitle('no title here') === '' && thinkTitle('') === '' && thinkTitle(null) === '', 'thinkTitle: none → empty');
ok(thinkTitle('**' + 'x'.repeat(200) + '**').length === 80, 'thinkTitle: clipped to 80');
ok(thinkTitle('a ** b') === '', 'thinkTitle: unclosed bold gives nothing');

const agent = await import('../lib/agent.js');
const { db } = await import('../lib/db.js');
const { handleStreamMessage } = await import('../lib/agent/stream.js');
const { subscribe } = await import('../lib/agent/events.js');
const ID = agent.fresh('ask', 'sonnet', 'low', {});
const events = []; subscribe((e) => events.push(e));
const now = Date.now();
const ctx = { id: ID, s: { taskList: new Map() }, local: false, base: 0, perMessage: new Map(), outPerMessage: new Map(), running: 0, lastUsage: null, p: {}, startedAt: now - 5000, mark: now - 3000, thinks: 'x' };
const msg = (content, id, out) => ({ type: 'assistant', uuid: `u-${id}`, message: { id, content, usage: { input_tokens: 10, output_tokens: out } } });
handleStreamMessage(ctx, msg([{ type: 'thinking', thinking: '**Looking**\nhmm' }, { type: 'text', text: 'Done.' }], 'm1', 120));
const rows = db.prepare('SELECT role, details FROM messages WHERE conversation = ? ORDER BY id').all(ID);
const think = JSON.parse(rows[0].details);
ok(rows[0].role === 'thinking' && think.durationMs >= 2900 && think.durationMs < 20000, 'thinking message carries durationMs', rows[0].details);
handleStreamMessage(ctx, { type: 'result', subtype: 'success', duration_ms: 4200, total_cost_usd: 0.031, usage: { output_tokens: 1 } });
const answer = db.prepare("SELECT details FROM messages WHERE conversation = ? AND role = 'assistant'").get(ID);
const d = JSON.parse(answer.details);
ok(d.turn?.durationMs === 4200 && d.turn.outTokens === 120 && Math.abs(d.turn.cost - 0.031) < 1e-9, 'closing answer gets {durationMs, outTokens, cost}', answer.details);
ok(d.uuid === 'u-m1', 'existing details keys are kept (additive)');
ok(events.some((e) => e.kind === 'turn-stats' && e.data.turn.durationMs === 4200 && e.data.conversation === ID), "a 'turn-stats' event tells open pages");

// a second turn in the same chat only touches its own answer
const ctx2 = { ...ctx, perMessage: new Map(), outPerMessage: new Map(), running: 0, startedAt: Date.now(), mark: Date.now(), p: { costUntil: 0.031 } };
handleStreamMessage(ctx2, msg([{ type: 'text', text: 'Second.' }], 'm2', 7));
handleStreamMessage(ctx2, { type: 'result', subtype: 'success', duration_ms: 900, total_cost_usd: 0.04, usage: {} });
const all = db.prepare("SELECT text, details FROM messages WHERE conversation = ? AND role = 'assistant' ORDER BY id").all(ID).map((r) => JSON.parse(r.details));
ok(all.length === 2 && all[0].turn.durationMs === 4200 && all[1].turn.outTokens === 7 && Math.abs(all[1].turn.cost - 0.009) < 1e-9, 'a later turn leaves the earlier answer alone and uses the cost difference', JSON.stringify(all));

console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
