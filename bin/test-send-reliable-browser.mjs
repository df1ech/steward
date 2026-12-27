#!/usr/bin/env node
// Browser test for reliable sending (#92 draft restore, #94 client id kept over a retry, #95 send-later button) at 360 and 1000 px.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, routeApi } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const stubChat = { id: 'c1', title: 'Draft chat', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', model: 'm', model_choice: '', effort: '', tokens: 0, context: 0, cost: 0, threshold: 0 };
const routes = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Draft chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubChat, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [{ id: 'm1', role: 'user', text: 'Hello', time: now - 2000 }] },
  '/api/conversations/c1/draft': { text: 'draft from the server', updated: now },
  '/api/conversations/c1/later': { items: [{ id: 'l1', text: 'scheduled one', at: now + 3600e3, kind: 'time', status: 'pending' }] },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
};
const calls = [];
let failNext = true;
const browser = await chromium.launch();
for (const width of [360, 1000]) {
  const ctx = await browser.newContext({ viewport: { width, height: 700 } });
  const answer = (req, p) => {
    if (req.method() === 'POST' && p.endsWith('/message') && failNext) { failNext = false; return { status: 500, body: '{"error":"lost"}' }; }
    return { status: 200, body: JSON.stringify(routes[p] ?? {}) };
  };
  await routeApi(ctx, calls, answer);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message.user', { timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => /** @type {HTMLTextAreaElement} */ (document.getElementById('text')).value.length > 0, null, { timeout: 3000 }).catch(() => {});
  ok(errors.length === 0, `w${width}: no script errors`, errors.join(' | ').slice(0, 200));
  ok((await page.locator('#text').inputValue()) === 'draft from the server', `w${width}: the draft of the server is restored`);
  await page.fill('#text', 'typing a draft');
  await page.waitForTimeout(1200);
  ok(calls.some(([m, u, b]) => m === 'PUT' && u === '/api/conversations/c1/draft' && b.includes('typing a draft')), `w${width}: typing saves the draft on the server`);
  // A failed send followed by the same text again keeps the client id (a retry, not a new message).
  calls.length = 0; failNext = true;
  await page.fill('#text', 'send me');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.fill('#text', 'send me');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const sends = calls.filter(([m, u]) => m === 'POST' && u === '/api/conversations/c1/message').map(([, , b]) => JSON.parse(b).clientId);
  ok(sends.length === 2 && sends[0] && sends[0] === sends[1], `w${width}: a retry keeps the client id`, JSON.stringify(sends));
  await page.fill('#text', 'send me');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const third = calls.filter(([m, u]) => m === 'POST' && u === '/api/conversations/c1/message').map(([, , b]) => JSON.parse(b).clientId);
  ok(third.length === 3 && third[2] !== third[1], `w${width}: after a success the next message gets a new client id`);
  // Send later.
  ok(await page.locator('#later').isVisible(), `w${width}: the send-later button is there`);
  await page.fill('#text', 'for later');
  await page.click('#later');
  await page.waitForSelector('#later-pop:not(.hidden)', { timeout: 3000 }).catch(() => {});
  await page.waitForSelector('#later-pop .later-item', { timeout: 3000 }).catch(() => {}); // the list loads after the popover opens
  ok((await page.locator('#later-pop').textContent()).includes('scheduled one'), `w${width}: scheduled messages are listed`);
  calls.length = 0;
  await page.getByText('Send when the session limit resets').click();
  await page.waitForTimeout(300);
  const post = calls.find(([m, u]) => m === 'POST' && u === '/api/conversations/c1/later');
  ok(!!post && JSON.parse(post[2]).reset === true && JSON.parse(post[2]).text === 'for later', `w${width}: "when the limit resets" posts the message`);
  const box = await page.locator('#later-pop').boundingBox();
  ok(!box || (box.x >= -1 && box.x + box.width <= width + 1), `w${width}: the popover stays inside the screen`, JSON.stringify(box));
  // Two devices (#382): the newest draft wins, whichever side has it.
  const reopen = async (mine, server) => {
    const kept = routes['/api/conversations/c1/draft'];
    routes['/api/conversations/c1/draft'] = server;
    calls.length = 0;
    await page.evaluate((d) => localStorage.setItem('steward-draft-c1', JSON.stringify(d)), mine);
    await page.reload();
    await page.waitForSelector('#messages .message.user', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(700);
    routes['/api/conversations/c1/draft'] = kept;
    return page.locator('#text').inputValue();
  };
  const sentElsewhere = await reopen({ text: 'already sent on the desktop', at: Date.now() - 60_000 }, { text: '', updated: now, age: 1000 });
  ok(sentElsewhere === '', `w${width}: a draft that was sent on another device does not come back`, sentElsewhere);
  const offline = await reopen({ text: 'typed while offline', at: Date.now() }, { text: 'older server text', updated: now, age: 3_600_000 });
  ok(offline === 'typed while offline' && calls.some(([m, u, b]) => m === 'PUT' && u === '/api/conversations/c1/draft' && b.includes('typed while offline')),
    `w${width}: a newer local draft wins and is sent to the server`, offline);
  await ctx.close();
}
await browser.close();
finish();
