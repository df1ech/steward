#!/usr/bin/env node
// Chat display, the parts without a page: the running answer and event number a chat is fetched with (#581, #328),
// colours and progress lines of output (#587), loose Markdown marks (#589) and the queue of held events (#328).
import './fixtures/env.mjs';
import { reporter } from './fixtures/browser.mjs';
import { ansiRuns, stripAnsi } from '../public/js/ansi.js';
import { tooSlow } from '../public/js/markdown-guard.js';
import { holdEvents, inOrder, releaseEvents } from '../public/js/load-queue.js';

const { ok, finish } = reporter();

// ANSI
const colon = ansiRuns('\x1b[38:2::255:0:0mx');
ok(colon.length === 1 && colon[0].fg === 9 && !colon[0].dim && !colon[0].ul, 'a true colour with colons is that colour, not other codes', JSON.stringify(colon));
ok(ansiRuns('\x1b[38;5;46mx')[0].fg === 10 && ansiRuns('\x1b[38;5;244mx')[0].fg !== null && ansiRuns('\x1b[48;5;3mx')[0].bg === 3, 'a 256 colour becomes the nearest of the 16');
ok(stripAnsi('10%\r50%\r100%\ndone\r\nnext\r') === '100%\ndone\nnext', 'a progress line shows what was written last', JSON.stringify(stripAnsi('10%\r50%\r100%\ndone\r\nnext\r')));

// loose marks
ok(tooSlow('*a '.repeat(10000)) && tooSlow('_a '.repeat(10000)), 'thousands of loose marks are too slow');
ok(!tooSlow(`text\n\n\`\`\`py\n${'a_b_c = 1\n'.repeat(3000)}\`\`\`\n`) && !tooSlow('**bold** and _it_ '.repeat(20)), 'code blocks and ordinary text are not');

// held events
const ran = [];
holdEvents('c1');
inOrder('c1', 5, () => ran.push(5));
inOrder('c2', 6, () => ran.push('other'));
inOrder('c1', 9, () => ran.push(9));
holdEvents('c1'); // the same chat fetched again keeps what waits
releaseEvents(7);
inOrder('c1', 10, () => ran.push(10));
ok(ran.join() === 'other,9,10', 'held events: another chat runs at once, what the fetched state has is skipped', ran.join());

// the server side
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const { state } = await import('../lib/agent/state.js');
const { keepAnswerText } = await import('../lib/agent/stream.js');
const id = agent.fresh('read', '', '', { noOpen: true });
Object.assign(state(id), { status: 'busy', liveText: 'Half an ans' });
const g = agent.retrieve(id);
ok(g.live === 'Half an ans' && g.seq === agent.currentSeqNo(), 'a chat is fetched with the running answer and the event number', JSON.stringify([g.live, g.seq]));
keepAnswerText(id, { message: { content: [{ type: 'text', text: 'Half an answer' }], model: 'm' }, uuid: 'u' }, false);
ok(state(id).liveText === '' && db.prepare('SELECT COUNT(*) FROM messages WHERE conversation = ? AND role = \'assistant\'').pluck().get(id) === 1, 'the whole answer ends the running text');
Object.assign(state(id), { status: 'done', liveText: 'left over' });
ok(agent.retrieve(id).live === '', 'a chat that is not working has no running answer');

finish();
