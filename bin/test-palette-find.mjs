#!/usr/bin/env node
// Browser test for the command palette (#150) and find in this chat (#151), at 1000 px (desktop) and 360 px (phone).
// Stub API, real files of public/ under the real Content-Security-Policy.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation, staticResponse, shotPath } from './fixtures/browser.mjs';

import fs from 'node:fs';
// The runner shows only the last lines of a failing test: keep the whole trace with the screenshots as well.
const TRACE = shotPath('trace.txt');
const log = console.log;
console.log = (...a) => { log(...a); try { fs.appendFileSync(TRACE, `${a.join(' ')}\n`); } catch { /* optional */ } };
const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const chats = [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }, { id: 'c2', title: 'Quarterly invoice review', status: 'done', created: now - 5, updated: now - 5, fixed: 0, archived: 0 }];
const messages = [
  { id: 'm1', role: 'user', text: 'Hello stub', time: now - 3000 },
  { id: 'm2', role: 'assistant', text: 'First zebra answer', time: now - 2000, model: 'claude-sonnet-5-6' },
  { id: 'm3', role: 'assistant', text: 'Second zebra answer', time: now - 1000, model: 'claude-sonnet-5-6' },
];
const api = {
  '/api/conversations': { conversations: chats, archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
  '/api/conversations/c2': { conversation: { ...stubConversation, id: 'c2', title: 'Quarterly invoice review' }, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [] },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [],
  '/api/pending': { items: [{ conversation: 'c2', id: 'p9', title: 'Quarterly invoice review', kind: 'permission', text: 'Bash ls' }] },
  '/api/search': { conversations: [], messages: [{ id: 5, conversation: 'c2', role: 'assistant', time: now, title: 'Quarterly invoice review', fragment: 'the \u0001zebra\u0002 here' }] },
};
const COMMANDS = '/static/js/commands.js'; // the page's module URL: it exists in the page, not on this disk
const FINDS = { 'zebra': [{ id: 'm2', role: 'assistant', time: 1 }, { id: 'm3', role: 'assistant', time: 2 }] };
const browser = await chromium.launch();
// The refused event stream shows a "connection lost" banner that would cover the buttons; CSSOM changes pass the CSP.
const NO_BANNER = () => setInterval(() => { const c = document.getElementById('connection'); if (c) c.style.display = 'none'; }, 30);


// The login page has no palette and, with every /api call refused, no console error of ours.
{
  const ctx = await browser.newContext();
  await ctx.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p.startsWith('/api/')) return r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"no"}' });
    return r.fulfill(staticResponse(p) || { status: 404, body: '' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/login');
  await page.waitForTimeout(500);
  await page.keyboard.press('Control+k');
  ok(errors.length === 0, 'login page: 0 console errors with every /api call refused (401)', errors.join(' | ').slice(0, 200));
  ok((await page.locator('#palette, #palette-open').count()) === 0, 'login page: no palette');
  await ctx.close();
}

for (const [width, phone] of [[1000, false], [360, true]]) {
  const w = `w${width}`;
  const posts = [];
  const ctx = await stubbedContext(browser, api, posts, { width, height: 800 });
  const requests = [];
  await ctx.route('**/api/search*', (r) => {
    const u = new URL(r.request().url()); requests.push(u.pathname + u.search);
    const conv = u.searchParams.get('conversation');
    const body = conv ? { messages: FINDS[u.searchParams.get('q')] || [], total: (FINDS[u.searchParams.get('q')] || []).length, offset: 0 } : api['/api/search'];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await ctx.addInitScript(NO_BANNER);
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|violates|Refused/i.test(m.text())) problems.push(m.text()); });
  page.on('request', (r) => requests.push(new URL(r.url()).pathname + new URL(r.url()).search));
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('[data-id="m3"]', { timeout: 5000 });
  await page.waitForTimeout(300);
  ok(problems.length === 0, `${w}: no script or CSP errors`, problems.join(' | ').slice(0, 200));
  ok(!requests.some((r) => r.startsWith('/api/conversations?view=active&limit=100')), `${w}: palette.js made no /api request before the first Ctrl+K`, requests.join(' ').slice(0, 200));

  // Palette: opens, "Needs you" is the first group (the bell loads /api/pending by itself, so count it before and after)
  const pendingBefore = requests.filter((r) => r.startsWith('/api/pending')).length;
  if (phone) {
    const box = await page.locator('#palette-open').boundingBox();
    ok(box && box.width >= 44 && box.height >= 44, `${w}: the 🔍 button is at least 44×44`, JSON.stringify(box));
    await page.click('#palette-open');
  } else {
    ok(!(await page.locator('#palette-open').isVisible()), `${w}: no 🔍 button on a wide screen`);
    await page.keyboard.press('Control+k');
  }
  await page.waitForSelector('#palette[open] .palette-row', { timeout: 3000 });
  await page.waitForSelector('.palette-group >> text=Needs you', { timeout: 3000 });
  const groups = await page.locator('.palette-group').allTextContents();
  ok(groups[0] === 'Needs you', `${w}: "Needs you" is the first group`, groups.join(','));
  ok((await page.locator('.palette-row').first().textContent()).includes('Quarterly'), `${w}: the waiting chat is the first row`);
  ok(requests.filter((r) => r.startsWith('/api/pending')).length > pendingBefore && requests.some((r) => r.startsWith('/api/conversations?view=active')), `${w}: the sources are fetched on opening`);
  ok(await page.evaluate(() => document.activeElement.id === 'palette-input'), `${w}: the field has the focus`);
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  ok(await page.evaluate(() => document.activeElement.closest('#palette') !== null), `${w}: Tab keeps the focus inside the palette`);
  // Type a part of a title, open the chat
  await page.fill('#palette-input', 'invoi');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash === '#g=c2', null, { timeout: 3000 });
  ok(!(await page.locator('#palette[open]').count()), `${w}: choosing closes the palette`);
  await page.goto('http://stub.test/?again#g=c1'); await page.waitForSelector('[data-id="m3"]');

  // Export through the palette
  if (phone) await page.click('#palette-open'); else await page.keyboard.press('Control+k');
  await page.waitForSelector('#palette[open]');
  await page.fill('#palette-input', 'exp');
  await page.waitForTimeout(100);
  requests.length = 0;
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  ok(requests.some((r) => r.startsWith('/api/conversations/c1/export')), `${w}: "exp" + Enter runs the export`, requests.join(' ').slice(0, 160));
  // Messages group after 2 characters
  if (phone) await page.click('#palette-open'); else await page.keyboard.press('Control+k');
  await page.fill('#palette-input', 'zebra');
  await page.waitForSelector('.palette-group >> text=Messages', { timeout: 3000 });
  ok((await page.locator('.palette-below').first().textContent()).includes('zebra'), `${w}: a Messages group appears from the search API`);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the markers the API sends
  ok(!/[\u0001\u0002]/.test(await page.locator('.palette-below').first().textContent()), `${w}: the snippet is plain text, without the match markers of the API`);
  await page.fill('#palette-input', 'invoice');
  await page.waitForSelector('#palette .palette-title mark', { timeout: 3000 });
  ok((await page.locator('#palette .palette-title mark').count()) > 0, `${w}: a match in a title is marked with DOM nodes`);
  await page.keyboard.press('Escape');
  ok(!(await page.locator('#palette[open]').count()), `${w}: Escape closes the palette`);

  // Danger: never first, always confirmed; a failing source drops only its group
  await page.evaluate(async (COMMANDS) => {
    const { register } = await import(COMMANDS);
    register({ id: 'test.danger', title: 'Aaa wipe everything', group: 'Test', pages: ['*'], danger: true, run: () => { document.body.dataset.wiped = '1'; } });
    register({ id: 'test.safe', title: 'Aab harmless', group: 'Test', pages: ['*'], run: () => { document.body.dataset.safe = '1'; } });
  }, COMMANDS);
  if (phone) await page.click('#palette-open'); else await page.keyboard.press('Control+k');
  await page.fill('#palette-input', 'aa');
  const rows = await page.locator('.palette-row').allTextContents();
  const iw = rows.findIndex((r) => r.includes('wipe')), ih = rows.findIndex((r) => r.includes('harmless'));
  ok(iw > 0 && ih >= 0 && ih < iw, `${w}: a destructive action is never the first row`, rows.slice(0, 3).join(' | '));
  await page.locator('.palette-row', { hasText: 'wipe' }).click();
  ok(dialogs.some((d) => d.includes('wipe')) && (await page.evaluate(() => document.body.dataset.wiped)) === '1', `${w}: it asks for confirmation first (accepted here)`, dialogs.join('|'));
  await ctx.close();

  // Failing sources
  const posts2 = [];
  const ctx2 = await stubbedContext(browser, { ...api, '/api/pending': undefined }, posts2, { width, height: 800 });
  await ctx2.route('**/api/pending', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
  await ctx2.addInitScript(NO_BANNER);
  const p2 = await ctx2.newPage();
  await p2.goto('http://stub.test/#g=c1'); await p2.waitForSelector('[data-id="m3"]');
  if (phone) await p2.click('#palette-open'); else await p2.keyboard.press('Control+k');
  await p2.waitForSelector('#palette[open] .palette-row');
  await p2.waitForTimeout(300);
  const g2 = await p2.locator('.palette-group').allTextContents();
  ok(!g2.includes('Needs you') && g2.includes('Chats'), `${w}: when the bell feed fails only "Needs you" is missing`, g2.join(','));
  await ctx2.close();

  // Find in this chat
  const ctx3 = await stubbedContext(browser, api, [], { width, height: 800 });
  const reqs3 = [];
  await ctx3.route('**/api/search*', (r) => {
    const u = new URL(r.request().url()); reqs3.push(u.search);
    const list = FINDS[u.searchParams.get('q')] || [];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: list, total: list.length, offset: 0 }) });
  });
  await ctx3.addInitScript(NO_BANNER);
  const p3 = await ctx3.newPage();
  await p3.goto('http://stub.test/#g=c1'); await p3.waitForSelector('[data-id="m3"]');
  await p3.waitForTimeout(300);
  // m2 gets a folded block with the word inside, like a tool output
  await p3.evaluate(() => {
    const c = document.querySelector('[data-id="m2"] .content') || document.querySelector('[data-id="m2"]');
    const d = document.createElement('details'); const s = document.createElement('summary'); s.textContent = 'tool';
    const body = document.createElement('p'); body.textContent = 'folded zebra output'; d.append(s, body); c.append(d);
    document.body.dataset.before = document.querySelector('[data-id="m2"]').innerHTML;
    addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'f') document.body.dataset.ctrlf = String(e.defaultPrevented); });
  });
  if (phone) { await p3.click('#actions-button'); await p3.click('#action-find'); } else await p3.keyboard.press('Control+f');
  await p3.waitForSelector('#find-bar:not(.hidden)');
  ok(await p3.evaluate(() => document.activeElement.id === 'find-input'), `${w}: Ctrl+F / the menu opens the find bar with the focus in it`);
  const fb = await p3.locator('#find-next').boundingBox();
  ok(!phone || (fb.width >= 44 && fb.height >= 44), `${w}: find buttons are large enough on the phone`, JSON.stringify(fb));
  await p3.fill('#find-input', 'zebra');
  await p3.waitForFunction(() => document.querySelector('.find-count')?.textContent === '1 / 3', null, { timeout: 4000 }); // m2 holds two marks (text + folded block), m3 one
  ok(reqs3.some((q) => q.includes('conversation=c1')), `${w}: the search is limited to this chat`, reqs3.join(' '));
  ok(await p3.evaluate(() => document.querySelector('[data-id="m2"] details').hasAttribute('open')), `${w}: the folded parent <details> was opened`);
  ok((await p3.locator('#messages mark.find-hit').count()) >= 1, `${w}: hits are marked`);
  await p3.keyboard.press('Enter');
  await p3.waitForFunction(() => document.querySelector('.find-count')?.textContent === '2 / 3');
  await p3.keyboard.press('Shift+Enter');
  await p3.waitForFunction(() => document.querySelector('.find-count')?.textContent === '1 / 3');
  await p3.keyboard.press('Shift+Enter');
  await p3.waitForFunction(() => document.querySelector('.find-count')?.textContent === '3 / 3');
  await p3.keyboard.press('Enter');
  await p3.waitForFunction(() => document.querySelector('.find-count')?.textContent === '1 / 3');
  ok(true, `${w}: Enter wraps around`);
  if (!phone) {
    await p3.keyboard.press('Control+f');
    ok((await p3.evaluate(() => document.body.dataset.ctrlf)) === 'false', `${w}: Ctrl+F in the find bar is left to the browser`);
  }
  await p3.keyboard.press('Escape');
  await p3.waitForTimeout(100);
  ok((await p3.locator('#find-bar:not(.hidden)').count()) === 0, `${w}: Escape closes the bar`);
  ok((await p3.locator('#messages mark').count()) === 0, `${w}: no <mark> is left after closing`);
  ok((await p3.evaluate(() => document.querySelector('[data-id="m2"]').innerHTML.replace(/ open=""/, ''))) === (await p3.evaluate(() => document.body.dataset.before)), `${w}: the text nodes are whole again`);
  await ctx3.close();
}
await browser.close();
finish();
