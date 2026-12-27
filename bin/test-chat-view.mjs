#!/usr/bin/env node
// Browser test for the chat view additions: the "to the latest message" button with its counter, the outline panel (jump to one of your messages), the chat tags (chips
// that filter the list, the tag picker), the opt-in wake lock, and GitHub callouts plus Mermaid diagrams in Markdown
// (drawn as an image, nothing of the diagram text becomes page HTML), at a phone and a desktop width. The page runs under the CSP of lib/csp.js.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { cspFor } from '../lib/csp.js';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const report = reporter();
const failed = [];
// The runner shows only the last lines of a failing test: the failures are repeated at the end.
const ok = (condition, name, extra = '') => { if (!condition) failed.push(name); report.ok(condition, name, extra); };
const finish = () => { if (failed.length) console.log(`FAILED: ${failed.join(' | ')}`); report.finish(); };
const now = Date.now();
const SETTLE_MS = 500;
const MESSAGES = 40;

// The real CSP of the chat page (lib/csp.js, the same function server.js uses), so a script or style the page needs but
// the CSP blocks fails here.
const CSP = cspFor('/');
ok(Boolean(CSP) && CSP.includes("script-src 'self'") && !CSP.includes('unsafe'), 'the CSP of the chat page is strict', CSP);

const conversation = { id: 'c1', title: 'Long chat', level: 'ask', switches: '{}', model: 'claude-sonnet-5-6', model_choice: 'auto', effort: '', rules: '[]', context_info: 'null', tokens: 10, context: 10, cost: 0, threshold: 0 };
const longMessages = Array.from({ length: MESSAGES }, (_, i) => ({
  id: i + 1, role: i % 2 ? 'assistant' : 'user', time: now - (MESSAGES - i) * 1000, model: 'claude-sonnet-5-6',
  text: `${i % 2 ? 'Answer' : 'Question'} ${i + 1}\n\n${'Some text to fill the screen. '.repeat(12)}`,
}));
const api = {
  '/api/conversations': { conversations: [
    { id: 'c1', title: 'Long chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 },
    { id: 'c2', title: 'Other chat', status: 'done', created: now - 5000, updated: now - 5000, fixed: 0, archived: 0 },
  ], archived: 0, more: false },
  '/api/conversations/c1': { conversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: longMessages },
  '/api/conversations/c1/outline': { cut: false, items: longMessages.filter((m) => m.role === 'user').map((m) => ({ id: m.id, text: m.text.split('\n')[0], time: m.time, wrote: m.id === 3 })) },
  '/api/conversations/c2': { conversation: { ...conversation, id: 'c2', title: 'Other chat' }, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [
    { id: 1, role: 'user', text: 'Draw it', time: now - 3000 },
    { id: 2, role: 'assistant', time: now - 2000, model: 'claude-sonnet-5-6', text: [
      '> [!WARNING]', '> Check the **backup** first.', '', '> [!TIP] Short tip', '', '> plain quote [!NOTE] stays', '',
      '```mermaid', 'graph TD', '  A[Start] --> B{Ok?}', '  B -->|yes| C[Done]', '```', '',
      '```mermaid', 'graph LR', '  X["<img src=x onerror=window.pwned=1>"] --> Y["<b>bold</b>"]', '  click X call alert(1)', '```', '',
      '```mermaid', 'this is not a diagram ((', '```',
    ].join('\n') },
  ] },
  '/api/chat-tags': { tags: { c1: ['infra'] } },
  '/api/conversations/c1/tags': { tags: ['home', 'dns'] },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null },
  '/api/commands': [],
  '/api/me': {},
};
const requests = [];

const browser = await chromium.launch();
async function stubbedContext(width) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 740 : 800 } });
  // A fake screen wake lock that counts (the stub origin is not a secure context, so Chromium offers none of its own).
  await ctx.addInitScript(() => {
    const w = /** @type {any} */ (window);
    w.wakeLog = { requests: 0, releases: 0 };
    const wakeLock = { request: async () => { w.wakeLog.requests++; const s = { released: false, addEventListener() {}, release: async () => { if (!s.released) { s.released = true; w.wakeLog.releases++; } } }; return s; } };
    Object.defineProperty(navigator, 'wakeLock', { value: wakeLock, configurable: true });
  });
  await ctx.route('**/*', (r) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    requests.push([req.method(), p, req.postData() || '']);
    if (p === '/api/stream') return r.abort();
    if (p.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api[p] ?? {}) });
    const res = staticResponse(p) || { status: 404, contentType: 'text/plain', body: '' };
    // The CSP goes on every response like on the server, so a script the page loads later is held to it too.
    return r.fulfill({ ...res, headers: { 'Content-Security-Policy': CSP } });
  });
  return ctx;
}
async function openPage(ctx, hash) {
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('dialog', (d) => { if (d.type() === 'alert') { page.dialogs = (page.dialogs || 0) + 1; d.dismiss(); } });
  await page.goto(`http://stub.test/${hash}`);
  await page.waitForSelector('#messages .message', { timeout: 5000 }).catch(() => {});
  // The stub has no event stream, so the 'connection lost' bar would cover the buttons. A <style> tag is refused by the
  // CSP here; an inline property set from script (CSSOM) is not.
  await page.evaluate(() => document.getElementById('connection').style.setProperty('display', 'none', 'important'));
  return page;
}
async function action(page, id) {
  await page.click('#actions-button');
  await page.click(`#${id}`);
}
const inViewport = (box, width) => Boolean(box) && box.x >= 0 && box.x + box.width <= width + 1;

// ---------- to the latest message ----------
async function jump(page, width) {
  const visible = () => page.locator('#jump-latest').isVisible();
  // Opening a chat scrolls to the bottom after the list is built; the scroll event that hides the button comes a frame later.
  await page.locator('#jump-latest').waitFor({ state: 'hidden', timeout: 2000 }).catch(() => {});
  ok(!(await visible()), `w${width}: no jump button at the bottom of the chat`);
  await page.evaluate(() => { const b = document.getElementById('messages'); b.scrollTop = 0; b.dispatchEvent(new Event('scroll')); });
  await page.waitForTimeout(100);
  ok(await visible(), `w${width}: scrolled up shows the jump button`);
  ok((await page.locator('#jump-count').textContent()) === '', `w${width}: no count before anything arrived`);
  // Messages arrive the way the stream adds them: messageEl() appended at the end; a live (streaming) one does not count.
  await page.evaluate(async (url) => {
    const { messageEl } = await import(url);
    const b = document.getElementById('messages');
    const live = Object.assign(document.createElement('div'), { className: 'message assistant live' });
    b.append(live);
    b.append(messageEl({ id: 901, role: 'assistant', text: 'new one', time: Date.now(), model: 'claude-sonnet-5-6' }));
    live.remove();
    b.append(messageEl({ id: 902, role: 'user', text: 'and another', time: Date.now() }));
  }, '/static/js/chat-messages.js');
  await page.waitForTimeout(100);
  ok((await page.locator('#jump-count').textContent()) === '2', `w${width}: the count shows the new messages`, await page.locator('#jump-count').textContent());
  ok(String(await page.locator('#jump-latest').getAttribute('aria-label')).includes('2 new'), `w${width}: the label says how many`);
  const b = await page.locator('#jump-latest').boundingBox();
  const m = await page.locator('#messages').boundingBox();
  ok(inViewport(b, width) && b.y >= m.y && b.y + b.height <= m.y + m.height + 1, `w${width}: the button floats inside the message area`, JSON.stringify(b));
  await page.click('#jump-latest');
  await page.waitForTimeout(100);
  const below = await page.evaluate(() => { const x = document.getElementById('messages'); return x.scrollHeight - x.scrollTop - x.clientHeight < 2; });
  ok(below && !(await visible()), `w${width}: a click goes to the bottom and hides the button`);
  ok((await page.locator('#jump-count').textContent()) === '', `w${width}: the count is cleared`);
}

// ---------- outline ----------
async function outline(page, width) {
  await action(page, 'action-outline');
  await page.waitForSelector('#outline:not(.hidden)', { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(SETTLE_MS * 2); // the panel slides in
  ok(await page.locator('#outline').isVisible(), `w${width}: the outline panel opens from the ⋯ menu`);
  ok((await page.locator('#outline-list .outline-item').count()) === MESSAGES / 2, `w${width}: one entry per user message`);
  ok((await page.locator('#outline-list .outline-item[data-id="3"] .outline-wrote').count()) === 1, `w${width}: the turn that changed something is marked`);
  ok(inViewport(await page.locator('#outline').boundingBox(), width), `w${width}: the panel fits the screen`);
  await page.click('#outline-list .outline-item[data-id="1"]');
  await page.waitForTimeout(SETTLE_MS);
  ok(await page.locator('#messages .message[data-id="1"]').evaluate((el) => el.classList.contains('found')), `w${width}: clicking an entry jumps to that message`);
  const top = await page.evaluate(() => { const b = document.getElementById('messages'); const m = b.querySelector('[data-id="1"]').getBoundingClientRect(); const r = b.getBoundingClientRect(); return m.bottom > r.top && m.top < r.bottom; });
  ok(top, `w${width}: the message is in view`);
  if (width < 600) ok(!(await page.locator('#outline').isVisible()), `w${width}: on a phone the panel closes after the jump`);
  else {
    ok(await page.locator('#outline').isVisible(), `w${width}: on a desktop the panel stays open`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(SETTLE_MS * 2); // and out
    ok(!(await page.locator('#outline').isVisible()), `w${width}: Escape closes the panel`);
  }
}

// ---------- chat tags ----------
async function chatTags(page, width) {
  if (width < 600) await page.click('#sidebar-open');
  await page.waitForSelector('#tag-filter:not(.hidden)', { timeout: 3000 }).catch(() => {});
  const row = (id) => page.locator(`#conversations .conversation[data-id="${id}"]`);
  ok((await page.locator('#tag-filter .tag-chip').allTextContents()).join() === '#infra 1', `w${width}: a chip per tag in use`);
  ok((await row('c1').locator('.row-tags').textContent()) === '#infra', `w${width}: the row shows its tags`);
  await page.click('#tag-filter .tag-chip');
  ok(await row('c1').isVisible() && !(await row('c2').isVisible()), `w${width}: the chip filters the list`);
  ok((await page.locator('#tag-filter .tag-chip').getAttribute('aria-pressed')) === 'true', `w${width}: the active chip is marked`);
  ok(await page.evaluate(() => localStorage.getItem('steward-tag-filter')) === 'infra', `w${width}: the filter is kept on this device`);
  await page.click('#tag-filter .tag-chip');
  ok(await row('c2').isVisible(), `w${width}: clicking it again shows all chats`);
  ok(inViewport(await page.locator('#tag-filter').boundingBox(), width), `w${width}: the chips fit the screen`);
  if (width < 600) await page.click('#sidebar-closed');
  await page.waitForTimeout(SETTLE_MS);
  requests.length = 0;
  page.once('dialog', (d) => d.accept('Home, dns'));
  await action(page, 'action-tags');
  await page.waitForTimeout(SETTLE_MS);
  const put = requests.find(([m, p]) => m === 'PUT' && p === '/api/conversations/c1/tags');
  ok(put && JSON.parse(put[2]).tags.join() === 'Home,dns', `w${width}: the picker sends the list of the open chat`, put?.[2]);
  ok((await page.locator('#tag-filter .tag-chip').allTextContents()).sort().join() === '#dns 1,#home 1', `w${width}: the chips follow the new tags`);
}

// ---------- wake lock ----------
async function wake(page, width) {
  const status = (x) => page.evaluate(async ([url, v]) => { (await import(url)).showStatus(v, ''); }, ['/static/js/chat-status.js', x]);
  const log = () => page.evaluate(() => /** @type {any} */ (window).wakeLog);
  await status('busy'); await page.waitForTimeout(100);
  ok((await log()).requests === 0, `w${width}: off by default: no wake lock while working`);
  await status('done');
  await page.click('#actions-button');
  ok(String(await page.locator('#action-wake').textContent()).endsWith(': off'), `w${width}: the menu offers the switch, off`);
  await page.click('#action-wake');
  ok((await page.locator('#action-wake').getAttribute('aria-pressed')) === 'true' && await page.evaluate(() => localStorage.getItem('steward-wake-lock')) === '1', `w${width}: switched on for this device`);
  await status('busy'); await page.waitForTimeout(100);
  ok((await log()).requests === 1, `w${width}: working → the screen is kept on`);
  await status('waiting'); await page.waitForTimeout(100);
  ok((await log()).requests === 1 && (await log()).releases === 0, `w${width}: waiting for approval keeps the same lock`);
  await status('done'); await page.waitForTimeout(100);
  ok((await log()).releases === 1, `w${width}: done → released`);
  await page.evaluate(() => localStorage.removeItem('steward-wake-lock'));
}

// ---------- callouts and diagrams ----------
async function markdownExtras(ctx, width) {
  const before = requests.filter(([, p]) => p.includes('mermaid')).length;
  ok(before === 0, `w${width}: a chat without diagrams does not load Mermaid`);
  const page = await openPage(ctx, '#g=c2');
  const quotes = page.locator('#messages .message.assistant blockquote');
  ok((await page.locator('blockquote.callout.callout-warning .callout-title').textContent()) === 'Warning', `w${width}: [!WARNING] becomes a callout with its title`);
  ok(!(await page.locator('blockquote.callout-warning').textContent()).includes('[!WARNING]') && (await page.locator('blockquote.callout-warning strong').count()) === 1, `w${width}: the marker is gone, the Markdown inside stays`);
  ok((await page.locator('blockquote.callout-tip').textContent()).includes('Short tip'), `w${width}: a marker with text on the same line`);
  ok((await quotes.count()) === 3 && !(await quotes.nth(2).evaluate((q) => q.classList.contains('callout'))), `w${width}: a marker inside the text is not a callout`);
  await page.waitForSelector('figure.diagram img', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(SETTLE_MS);
  const imgs = page.locator('figure.diagram img.diagram-img');
  ok((await imgs.count()) === 2, `w${width}: both diagrams are drawn`, String(await imgs.count()));
  const first = await imgs.first().evaluate((i) => ({ svg: i.src.startsWith('data:image/svg+xml;charset=utf-8,'), w: i.naturalWidth, shown: i.getBoundingClientRect().width }));
  ok(first.svg && first.w > 0 && Math.abs(first.shown - first.w) <= 1 && first.shown <= width, `w${width}: as an SVG image that fits`, JSON.stringify(first));
  ok((await page.locator('pre:has(code.language-mermaid).hidden').count()) === 2, `w${width}: the source is hidden behind the drawing`);
  const broken = page.locator('pre[data-diagram="failed"]');
  ok((await broken.count()) === 1 && await broken.isVisible(), `w${width}: a broken diagram stays visible as code`);
  // Nothing of the diagram text became page markup: no injected element, no handler run, no alert.
  const leaked = await page.evaluate(() => ({ pwned: /** @type {any} */ (window).pwned === 1, img: document.querySelectorAll('img[src="x"]').length, svg: document.querySelectorAll('#messages svg').length }));
  ok(!leaked.pwned && leaked.img === 0 && leaked.svg === 0, `w${width}: diagram text never becomes page HTML`, JSON.stringify(leaked));
  ok(requests.filter(([, p]) => p === '/static/vendor/mermaid/mermaid.min.js').length === 1, `w${width}: Mermaid is loaded once`);
  await page.locator('figure.diagram').first().locator('.diagram-button').first().click();
  ok(await page.locator('pre:has(code.language-mermaid)').first().isVisible() && !(await imgs.first().isVisible()), `w${width}: the Source button shows the code`);
  await page.locator('figure.diagram').first().locator('.diagram-button').first().click();
  ok(await imgs.first().isVisible(), `w${width}: and back to the diagram`);
  ok(page.errors.length === 0 && !page.dialogs, `w${width}: no script errors or dialogs on the diagram page`, page.errors.join(' | ').slice(0, 300));
  await page.close();
}

for (const width of [360, 1000]) {
  const ctx = await stubbedContext(width);
  const page = await openPage(ctx, '#g=c1');
  ok((await page.locator('#messages .message').count()) === MESSAGES, `w${width}: the long chat is shown`);
  await jump(page, width);
  await outline(page, width);
  await chatTags(page, width);
  await wake(page, width);
  ok(page.errors.length === 0, `w${width}: no script errors`, page.errors.join(' | ').slice(0, 300));
  await markdownExtras(ctx, width);
  await ctx.close();
}
await browser.close();
finish();
