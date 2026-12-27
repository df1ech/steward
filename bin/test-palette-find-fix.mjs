#!/usr/bin/env node
// Browser test for the handtest fixes: #163 (palette rows of waiting chats show the real text, not "[object Object]")
// and #168 (find in chat counts every hit, also several inside one message). Desktop and phone viewport.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const chat = (id, title, age) => ({ id, title, status: 'done', created: now - age, updated: now - age, fixed: 0, archived: 0 });
const chats = [chat('c1', 'Stub chat', 0), chat('c2', 'Quarterly invoice review', 5)];
// m2 holds two hits for "zebra", m3 one.
const assistant = (id, text, age) => ({ id, role: 'assistant', text, time: now - age, model: 'claude-sonnet-5-6' });
const messages = [{ id: 'm1', role: 'user', text: 'Hello stub', time: now - 3000 }, assistant('m2', 'zebra and another zebra here', 2000), assistant('m3', 'one more zebra', 1000)];
// The real /api/pending gives text as { s, w } (lib/text.js) for permissions, a plain string for "context is full".
const api = {
  '/api/conversations': { conversations: chats, archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, status: 'done', messages, permissions: [], queue: [], tasks: [], todos: [], workplan: null, activity: '' },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [],
  '/api/pending': { items: [
    { conversation: 'c2', id: 'p9', title: 'Quarterly invoice review', kind: 'permission', text: { s: 'run command on {m}: {o}', w: { m: 'here', o: 'ls -la' } } },
    { conversation: 'c1', key: 'full:c1', title: 'Stub chat', kind: 'full', text: 'The context is full' },
  ] },
  '/api/search': { conversations: [], messages: [] },
};
const browser = await chromium.launch();
const NO_BANNER = () => setInterval(() => { const c = document.getElementById('connection'); if (c) c.style.display = 'none'; }, 30);
for (const [width, phone] of [[1000, false], [360, true]]) {
  const w = `w${width}`;
  const ctx = await stubbedContext(browser, api, [], { width, height: 800 });
  await ctx.route('**/api/search*', (r) => {
    const u = new URL(r.request().url());
    const list = u.searchParams.get('q') === 'zebra' ? [{ id: 'm2', role: 'assistant', time: 1 }, { id: 'm3', role: 'assistant', time: 2 }] : [];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: list, total: list.length, offset: 0 }) });
  });
  await ctx.addInitScript(NO_BANNER);
  const page = await ctx.newPage();
  await page.goto('http://stub.test/#g=c1'); await page.waitForSelector('[data-id="m3"]');
  await page.waitForTimeout(300);
  // #163
  await page.keyboard.press('Control+k');
  await page.waitForSelector('#palette[open] .palette-row');
  await page.waitForFunction(() => /Quarterly/.test(document.querySelector('#palette')?.textContent || ''));
  const rows = await page.locator('#palette .palette-row').allTextContents();
  ok(rows.length >= 2 && !rows.some((r) => r.includes('[object Object]')), `${w}: no "[object Object]" in the palette`, rows.join(' | '));
  ok(rows.some((r) => r.includes('run command on here: ls -la')), `${w}: the waiting permission shows what it waits for`, rows.join(' | '));
  ok(rows.some((r) => r.includes('The context is full')), `${w}: a plain-string text still shows`, rows.join(' | '));
  await page.keyboard.press('Escape');
  // #168: m2 holds two hits, m3 one: 3 hits, next/previous walk through them and wrap
  if (phone) { await page.click('#actions-button'); await page.click('#action-find'); } else await page.keyboard.press('Control+f');
  await page.waitForSelector('#find-bar:not(.hidden)');
  const count = () => page.evaluate(() => document.querySelector('.find-count')?.textContent);
  const is = (v) => page.waitForFunction((x) => document.querySelector('.find-count')?.textContent === x, v, { timeout: 4000 }).then(() => true, () => false);
  await page.fill('#find-input', 'zebra');
  ok(await is('1 / 3'), `${w}: two hits in one message plus one in another count as 3`, await count());
  await page.keyboard.press('Enter'); ok(await is('2 / 3'), `${w}: next goes to the second hit of the same message`, await count());
  ok((await page.locator('mark.find-hit.current').count()) === 1, `${w}: exactly one current mark`);
  await page.keyboard.press('Enter'); ok(await is('3 / 3'), `${w}: next goes to the next message`, await count());
  await page.keyboard.press('Enter'); ok(await is('1 / 3'), `${w}: next wraps around`, await count());
  await page.keyboard.press('Shift+Enter'); ok(await is('3 / 3'), `${w}: previous wraps around`, await count());
  await page.keyboard.press('Shift+Enter'); ok(await is('2 / 3'), `${w}: previous returns to the second hit`, await count());
  await ctx.close();
}
await browser.close();
finish();
