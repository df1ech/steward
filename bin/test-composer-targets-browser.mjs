#!/usr/bin/env node
// Browser test for where typed text, attachments and answers end up (audit 16, point 11): another chat opened while a
// request is under way, failed requests, the drafts of a new chat, own commands with text, the slash menu, Escape, the
// question card, "Send later" and the start popup of a work plan.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation, watchProblems } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const row = (id, title) => ({ id, title, status: 'done', created: now, updated: now, fixed: 0, archived: 0 });
const chat = (id, extra = {}) => ({ conversation: { ...stubConversation, id, title: id }, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [], ...extra });
const long = `${'long line of an earlier message\n'.repeat(800)}THE END`;
const api = {
  '/api/conversations': { conversations: [row('c1', 'One'), row('c2', 'Two'), row('c3', 'Three'), row('c4', 'Four')], archived: 0, more: false },
  '/api/conversations/c1': chat('c1', { messages: [{ id: 'm1', role: 'user', text: long, time: now - 9000 }, { id: 'm2', role: 'assistant', text: 'ok', time: now - 8000 }] }),
  '/api/conversations/c2': chat('c2'),
  '/api/conversations/c3': chat('c3', { permissions: [{ id: 'p1', conversation: 'c3', tool: 'Bash', input: { command: 'ls /tmp' }, machine: 'example.lan', caption: 'List files', uncertain: false }], status: 'busy', turnAge: 3_600_000 }),
  '/api/conversations/c4': chat('c4', { permissions: [{ id: 'q1', conversation: 'c4', tool: 'AskUserQuestion', questions: [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] }], status: 'waiting' }),
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null },
  '/api/commands': [],
  '/api/pending': { items: [] },
};
const browser = await chromium.launch();
const posts = [];
const ctx = await stubbedContext(browser, api, posts, { width: 1100, height: 800 });
const page = await ctx.newPage();
const problems = watchProblems(page);
const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
// A request that is held until release() is called, then answered with `body`.
async function hold(path, method, body, status = 200) {
  let release, arrived;
  const gate = new Promise((r) => { release = r; }), seen = new Promise((r) => { arrived = r; });
  const handler = async (route) => {
    const q = route.request();
    if (q.method() !== method) return route.fallback();
    posts.push([method, new URL(q.url()).pathname, q.postData() || '']);
    arrived(); await gate;
    return route.fulfill(json(body, status));
  };
  await page.route(`**${path}`, handler);
  return { seen, release: async () => { release(); await page.waitForTimeout(300); }, off: () => page.unroute(`**${path}`, handler) };
}
const field = () => page.locator('#text').inputValue();
// Not a mouse click: an open permission window lies over the sidebar.
const open = async (id) => { await page.locator(`#conversations [data-id="${id}"]`).dispatchEvent('click'); await page.waitForTimeout(250); };
const newChat = async () => { await page.click('#new'); await page.waitForTimeout(150); };
const sent = (path) => posts.filter(([m, u]) => m === 'POST' && u === path).map(([, , b]) => JSON.parse(b || '{}'));
const toasts = () => page.evaluate(() => [...document.querySelectorAll('.toast')].map((x) => x.textContent).join(' | '));
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });

await page.goto('http://stub.test/');
await page.waitForSelector('#conversations [data-id="c1"]');

// #431 #442: text and attachments of a new chat stay its own
await newChat();
await page.fill('#text', 'for a new chat');
await page.setInputFiles('#attachment-input', file('new.txt', 'n'));
await open('c2');
ok((await field()) === '' && (await page.locator('#attachments .attachment').count()) === 0, '#431 #442 another chat starts with its own (empty) input', await field());
await page.fill('#text', 'typed in two');
await newChat();
ok((await field()) === 'for a new chat' && (await page.locator('#attachments .name').allTextContents()).join() === 'new.txt', '#431 #442 the new chat has its text and attachment back', await field());
await open('c2');
ok((await field()) === 'typed in two', '#431 the draft of the other chat is not overwritten', await field());
await page.fill('#text', '');
await newChat();
await page.locator('#attachments .remove').click();
await page.fill('#text', '');

// #429: the message of a new chat stays with the new chat, also when another one is opened meanwhile
api['/api/conversations/n1'] = chat('n1');
const make = await hold('/api/conversations', 'POST', { id: 'n1' });
await page.fill('#text', 'first message');
await page.keyboard.press('Enter');
await make.seen;
await open('c2');
await make.release();
await make.off();
ok(sent('/api/conversations/n1/message')[0]?.text === 'first message' && sent('/api/conversations/c2/message').length === 0, '#429 the message goes to the new chat, not to the one opened meanwhile', JSON.stringify(posts.slice(-3)));
ok(sent('/api/conversations/n1/message')[0]?.fromDraft === true, '#591 a message from the input says so to the server');

// #430: a failed send goes back to its own chat, next to newer text
let fail = await hold('/api/conversations/c1/message', 'POST', { error: 'boom' }, 502);
await open('c1');
await page.fill('#text', 'will fail');
await page.setInputFiles('#attachment-input', file('a.txt', 'a'));
await page.waitForSelector('#attachments .attachment:not(.busy)');
await page.keyboard.press('Enter');
await fail.seen;
await open('c2');
await page.fill('#text', 'other work');
await fail.release();
ok((await field()) === 'other work' && (await page.locator('#attachments .attachment').count()) === 0, '#430 the failed text does not land in another chat', await field());
await open('c1');
ok((await field()) === 'will fail' && (await page.locator('#attachments .name').allTextContents()).join() === 'a.txt', '#430 it waits in its own chat, with the attachment', await field());
await fail.off();
await page.locator('#attachments .remove').click();
fail = await hold('/api/conversations/c1/message', 'POST', { error: 'boom' }, 502);
await page.fill('#text', 'old');
await page.keyboard.press('Enter');
await fail.seen;
await page.fill('#text', 'typed since');
await fail.release();
ok((await field()) === 'old\n\ntyped since', '#430 newer text is kept', JSON.stringify(await field()));
await fail.off();

// #592: a shortcut adds to the typed text
await page.fill('#text', 'keep me');
await page.keyboard.press('Alt+b');
ok((await field()) === '/aside keep me', '#592 Alt+B keeps the typed text', await field());
await page.fill('#text', '');

// #601: arrow up gives the whole message
await page.locator('#text').press('ArrowUp');
ok((await field()) === long, '#601 a long message comes back complete', String((await field()).length));
await page.fill('#text', '');

// #437: text behind a command
posts.length = 0;
await page.fill('#text', '/plan split the networks');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
const order = posts.map(([m, u]) => `${m} ${u}`).filter((x) => /PATCH|message/.test(x));
ok(!posts.some(([m, u, b]) => m === 'PUT' && u.endsWith('/draft') && b.includes('/plan')), '#437 #591 the command does not come back as a draft', JSON.stringify(posts));
ok(order.join() === 'PATCH /api/conversations/c1,POST /api/conversations/c1/message' && sent('/api/conversations/c1/message')[0]?.text === 'split the networks', '#437 /plan sets the level first and then sends the text', JSON.stringify(posts));
posts.length = 0;
await page.fill('#text', '/context and more');
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
ok((await field()) === '/context and more' && sent('/api/conversations/c1/message').length === 0 && /takes no text/.test(await toasts()), '#437 a command without argument leaves the text and says why', await toasts());

// #434: the slash menu starts at the top again
await page.fill('#text', '');
await page.locator('#text').pressSequentially('/');
for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
await page.fill('#text', '');
await page.locator('#text').pressSequentially('/');
ok(/^\/aside/.test(await page.locator('#slash .chosen .name').textContent()), '#434 the old choice is forgotten', await page.locator('#slash .chosen .name').textContent());
await page.fill('#text', '');

// #432: send later
posts.length = 0;
await page.click('#later');
await page.fill('#text', 'later please');
await page.setInputFiles('#attachment-input', file('b.txt', 'b'));
await page.waitForSelector('#attachments .attachment:not(.busy)');
if (!(await page.locator('#later-pop').isVisible())) await page.click('#later');
await page.locator('#later-pop button', { hasText: 'limit resets' }).click();
ok(sent('/api/conversations/c1/later').length === 0 && /cannot be scheduled/.test(await toasts()), '#432 with an attachment nothing is scheduled, and it says so', await toasts());
await page.locator('#attachments .remove').click();
const later = await hold('/api/conversations/c1/later', 'POST', { id: 'l1' });
if (!(await page.locator('#later-pop').isVisible())) await page.click('#later');
await page.locator('#later-pop button', { hasText: 'limit resets' }).dblclick();
await later.seen;
await open('c2');
await page.fill('#text', 'untouched');
await later.release();
ok(sent('/api/conversations/c1/later').length === 1 && (await field()) === 'untouched', '#432 one message, and the other chat keeps its text', `${sent('/api/conversations/c1/later').length} ${await field()}`);
await later.off();

// #439: a failed stop keeps the request on screen; #435: Escape and the back button never answer it; #600: the clock
await page.fill('#text', '');
await open('c3');
await page.waitForSelector('#permission:not(.hidden)');
ok(/^1:00:0/.test(await page.locator('#activity-meter .am-time').textContent()), '#600 the clock goes on from the start of the turn', await page.locator('#activity-meter .am-time').textContent());
posts.length = 0;
const stop = await hold('/api/conversations/c3/stop', 'POST', { error: 'boom' }, 502);
await page.evaluate(() => document.getElementById('stop').click());
await stop.seen;
await stop.release();
await stop.off();
ok((await page.locator('#permission').isVisible()) && /boom/.test(await toasts()), '#439 a failed stop says so and keeps the request', await toasts());
await page.keyboard.press('Escape');
await page.goBack();
await page.waitForTimeout(300);
ok(!posts.some(([, u]) => u.startsWith('/api/permission/')) && (await page.locator('#permission').isVisible()), '#435 Escape and back leave the request open', JSON.stringify(posts));

// #436: the question card keeps what was typed
await open('c4');
await page.waitForSelector('#ask-card:not(.hidden)');
await page.fill('#ask-card .ask-other', 'my own answer');
const answer = await hold('/api/permission/q1', 'POST', { error: 'boom' }, 502);
await page.waitForTimeout(600);
await page.click('#ask-card .ask-submit');
await answer.seen;
await answer.release();
await answer.off();
ok((await page.locator('#ask-card .ask-other').inputValue()) === 'my own answer', '#436 a failed answer keeps the text');

ok(problems.length === 0, 'no script or policy errors', problems.join(' | ').slice(0, 300));

// Where the 1.93 patches meet: a new chat after a reload, a chat that cannot be opened and one that is gone.
const mergeApi = {
  '/api/conversations': { conversations: [row('c1', 'One'), row('c2', 'Two')], archived: 0, more: false },
  '/api/conversations/c1': chat('c1'),
  '/api/conversations/c2': chat('c2'),
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null },
  '/api/commands': [],
  '/api/pending': { items: [] },
};
for (const [label, width] of [['desktop', 1100], ['phone', 390]]) {
  const ctx = await stubbedContext(browser, mergeApi, [], { width, height: 800 });
  const page = await ctx.newPage();
  const problems = watchProblems(page);
  const json = (body, status) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const field = () => page.locator('#text').inputValue();
  const openChat = async (id) => { await page.locator(`#conversations [data-id="${id}"]`).dispatchEvent('click'); await page.waitForTimeout(300); };
  let status = 500;
  await page.route('**/api/conversations/c2?*', (r) => (status ? r.fulfill(json({ error: 'broken' }, status)) : r.fallback()));
  await page.route('**/api/conversations/gone**', (r) => r.fulfill(json({ error: 'Unknown conversation' }, 404)));

  await page.goto('http://stub.test/');
  await page.waitForSelector('#conversations [data-id="c1"]', { state: 'attached' });
  await page.fill('#text', 'typed for a new chat');
  await page.goto('http://stub.test/?again');
  await page.waitForTimeout(500);
  ok((await field()) === 'typed for a new chat', `${label}: the text of a new chat is back after a reload`, await field());

  await openChat('c2');
  ok((await page.locator('.open-failed').count()) === 1, `${label}: a failed open says so`);
  ok((await page.locator('#messages[aria-busy="true"]').count()) === 0 && (await page.textContent('#title')) === 'Two', `${label}: a failed open does not stay loading`, await page.textContent('#title'));
  status = 0;
  await page.locator('.open-failed button').click();
  await page.waitForTimeout(300);
  ok((await page.locator('.open-failed').count()) === 0 && (await page.locator('#messages[aria-busy="true"]').count()) === 0, `${label}: try again opens the chat`, await page.textContent('#messages'));

  await page.goto('http://stub.test/?gone#g=gone');
  await page.waitForTimeout(600);
  const toasts = await page.evaluate(() => [...document.querySelectorAll('.toast')].map((x) => x.textContent).join(' | '));
  ok(/no longer exists/.test(toasts) && (await page.textContent('#title')) === 'New chat', `${label}: a chat that is gone gives a message and a new chat`, `${toasts} / ${await page.textContent('#title')}`);
  ok((await field()) === 'typed for a new chat', `${label}: that new chat has the kept text`, await field());
  // The 500 and the 404 above are asked for by this test.
  const bad = problems.filter((p) => !/status of (404|500)/.test(p));
  ok(bad.length === 0, `${label}: no script or policy errors`, bad.join(' | ').slice(0, 300));
  await ctx.close();
}
await browser.close();
finish();
