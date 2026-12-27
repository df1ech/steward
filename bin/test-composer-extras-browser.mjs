#!/usr/bin/env node
// Browser test for the composer extras (#96 quote bar, #97 up-arrow history, #98 @-mentions) at 360 and 1000 px.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const msg = (id, role, text) => ({ id, role, text, details: {}, created: now });
const stubChat = { id: 'c1', title: 'Composer chat', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', model: 'm', model_choice: '', effort: '', tokens: 0, context: 0, cost: 0, threshold: 0 };
const routes = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Composer chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubChat, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [msg('m1', 'user', 'first prompt'), msg('m2', 'assistant', 'The quick brown fox jumps over the lazy dog'), msg('m3', 'user', 'second prompt')] },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['proxmox', 'pihole'] } },
  '/api/memory': { map: '/mem', notes: [{ name: 'proxmox-notes.md' }, { name: 'other.md' }] },
  '/api/mention/paths': { items: [{ path: '/mem/', dir: true }, { path: '/mem/a.md', dir: false }] },
};
const browser = await chromium.launch();
for (const width of [360, 1000]) {
  const ctx = await browser.newContext({ viewport: { width, height: 700 } });
  const stub = (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stream') return route.abort();
    const asset = url.pathname.startsWith('/api/') ? null : staticResponse(url.pathname);
    if (asset || !url.pathname.startsWith('/api/')) return route.fulfill(asset || { status: 200, contentType: 'text/plain', body: '' });
    return route.fulfill({ contentType: 'application/json', status: 200, body: JSON.stringify(routes[url.pathname] ?? {}) });
  };
  await ctx.route('**/*', stub);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message.user', { timeout: 5000 });
  const w = `w${width}`;
  // #97 history
  await page.focus('#text');
  await page.keyboard.press('ArrowUp');
  ok((await page.inputValue('#text')) === 'second prompt', `${w}: ArrowUp in an empty field recalls the last prompt`);
  await page.keyboard.press('ArrowUp');
  ok((await page.inputValue('#text')) === 'first prompt', `${w}: ArrowUp again goes further back`);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  ok((await page.inputValue('#text')) === '', `${w}: ArrowDown past the newest restores the empty draft`);
  await page.fill('#text', 'typed'); await page.keyboard.press('ArrowUp');
  ok((await page.inputValue('#text')) === 'typed', `${w}: ArrowUp in a field with text does not recall`);
  // #98 mentions
  await page.fill('#text', 'look at @prox');
  await page.waitForSelector('#mention:not(.hidden) .slash-item', { timeout: 3000 });
  const labels = await page.locator('#mention .name').allTextContents();
  ok(labels.join() === 'proxmox,proxmox-notes.md', `${w}: machine and memory note offered`, labels.join());
  await page.keyboard.press('Enter');
  ok((await page.inputValue('#text')) === 'look at proxmox:/ ' || (await page.inputValue('#text')).startsWith('look at proxmox:/'), `${w}: picking a machine inserts machine:/`, await page.inputValue('#text'));
  await page.fill('#text', '@/me');
  await page.waitForSelector('#mention:not(.hidden) .slash-item', { timeout: 3000 });
  ok((await page.locator('#mention .name').allTextContents()).includes('/mem/a.md'), `${w}: path completion from the server`);
  await page.keyboard.press('Escape');
  ok(await page.locator('#mention.hidden').count() === 1, `${w}: Escape closes the menu`);
  await page.fill('#text', '');
  // #96 quote bar
  await page.evaluate(() => {
    const c = document.querySelector('#messages .message.assistant .content, #messages .message.assistant');
    const r = document.createRange(); r.selectNodeContents(c); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.waitForSelector('#quote-bar:not(.hidden)', { timeout: 3000 });
  const box = await page.locator('#quote-bar').boundingBox();
  ok(box && box.x >= 0 && box.x + box.width <= width, `${w}: quote bar inside the screen`, JSON.stringify(box));
  await page.locator('#quote-bar button').first().click();
  ok((await page.inputValue('#text')).startsWith('> The quick brown fox'), `${w}: Quote puts the selection in the input`, await page.inputValue('#text'));
  ok(await page.locator('#quote-bar.hidden').count() === 1, `${w}: the bar goes away after use`);
  await page.fill('#text', '');
  await page.evaluate(() => {
    const c = document.querySelector('#messages .message.assistant'); const r = document.createRange(); r.selectNodeContents(c); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.waitForSelector('#quote-bar:not(.hidden)', { timeout: 3000 });
  await page.locator('#quote-bar button').nth(1).click();
  ok((await page.inputValue('#text')).startsWith('/aside > The quick'), `${w}: Side question prefills /aside with the quote`);
  ok(errors.length === 0, `${w}: no script errors`, errors.join(' | ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
