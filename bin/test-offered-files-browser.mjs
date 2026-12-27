#!/usr/bin/env node
// Browser test for #225: the download card of an offered file and Markdown links to /api/attachments/... download in
// the same window (fetch with the window key + Blob + <a download>), on a desktop and a phone viewport. The stub API
// imitates the window lock of server.js: a request to /api/ without the X-Steward-Window header gets 401 locked, which is
// what the old link (target=_blank, a plain navigation) ran into on the computer. Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import crypto from 'node:crypto';
import { loadChromium, listingReporter, staticResponse, hideConnection, shotPath } from './fixtures/browser.mjs';

const { ok, finish } = listingReporter();
const chromium = await loadChromium();
const browser = await chromium.launch();
const ID = '0f0f0f0f-1111-4222-8333-444455556666';
const KEY = 'window-key-test';
const FILE = '1798200000000-0-steward-src.tar.gz';
const BYTES = crypto.randomBytes(4096);
const SHA = crypto.createHash('sha256').update(BYTES).digest('hex');
const now = Date.now();
const conversation = { id: ID, title: 'Offer test', model: 'claude-sonnet-5-6', model_choice: 'auto', effort: '', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', threshold: 0, tokens: 10, context: 10, cost: 0 };
const messages = [
  { id: 1, role: 'user', text: 'Give me the source archive', time: now - 3000 },
  { id: 2, role: 'system', text: `Offered file: steward-src.tar.gz (4 kB, SHA-256 ${SHA})`, time: now - 2000, details: { offeredFile: { name: 'steward-src.tar.gz', file: FILE, size: BYTES.length, sha256: SHA, conversation: ID } } },
  { id: 4, role: 'system', text: 'Offered file: invoice.pdf (4 kB)', time: now - 1500, details: { offeredFile: { name: 'invoice.pdf', file: FILE, size: 4096, sha256: SHA, conversation: ID, checked: false, source: 'photo⟨U+202E⟩gnp.sh' } } },
  { id: 3, role: 'assistant', text: `Here it is: [archive](/api/attachments/${ID}/${FILE}) and an [outside link](https://example.org/x).`, time: now - 1000 },
];
const api = {
  '/api/conversations': { conversations: [{ id: ID, title: 'Offer test', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  [`/api/conversations/${ID}`]: { conversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/pending': { items: [] },
};

/** @type {Array<[string, { width: number, height: number }, boolean]>} */
const SCREENS = [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 780 }, true]];
for (const [name, viewport, mobile] of SCREENS) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true, isMobile: mobile, hasTouch: mobile });
  await ctx.addInitScript((k) => { sessionStorage.setItem('steward-window', k); }, KEY);
  const fileHits = [];
  await ctx.route('**/*', (route) => {
    const req = route.request(), where = new URL(req.url()).pathname;
    if (where === '/api/stream') return route.abort();
    if (!where.startsWith('/api/')) return route.fulfill(staticResponse(where) || { status: 200, contentType: 'text/plain', body: '' });
    // The window lock of server.js: no window key in the header = 401 locked.
    if (req.headers()['x-steward-window'] !== KEY) return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'This window is locked: confirm with your passkey.', locked: true }) });
    if (where.startsWith('/api/attachments/')) {
      fileHits.push(where);
      if (where !== `/api/attachments/${ID}/${FILE}`) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Attachment not found."}' });
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: BYTES, headers: { 'Content-Disposition': `attachment; filename="steward-src.tar.gz"; filename*=UTF-8''steward-src.tar.gz`, 'X-Content-Type-Options': 'nosniff' } });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api[where] ?? {}) });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://stub.test/#g=${ID}`);
  await page.waitForSelector('#messages .offered-file', { timeout: 8000 }).catch(() => {});
  await hideConnection(page);
  const w = name;

  // Reproduction of the old failure: a plain navigation to the attachment (what target=_blank does) carries no window key.
  const plain = await page.evaluate(async (u) => { const r = await fetch(u, { credentials: 'same-origin' }); return { status: r.status, body: await r.text() }; }, `/api/attachments/${ID}/${FILE}`);
  ok(plain.status === 401 && /locked/.test(plain.body), `${w}: without the window key (plain link) the attachment answers 401 locked — the reported failure`, JSON.stringify(plain));

  // The card.
  const warned = page.locator('#messages .offered-file').nth(1), card = page.locator('#messages .offered-file').first();
  const told = await warned.innerText().catch(() => '');
  ok(told.includes('invoice.pdf') && told.includes('Name on the server: photo⟨U+202E⟩gnp.sh') && /Content not checked for passwords and keys/.test(told), `${w}: a card says when the content was not checked and what the file is really called`, told.replace(/\s+/g, ' ').slice(0, 220));
  ok((await warned.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)) && !/not checked|Name on the server/.test(await card.innerText()), `${w}: nothing sticks out, and a card without remarks has none`);
  ok((await page.locator('#messages .offered-file').count()) === 2, `${w}: the offered file is shown as a card`);
  const text = await card.innerText().catch(() => '');
  ok(text.includes('steward-src.tar.gz') && text.includes('4 kB') && text.includes(SHA), `${w}: the card shows name, size and SHA-256`, text.replace(/\s+/g, ' ').slice(0, 160));
  const pagesBefore = ctx.pages().length;
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }).catch(() => null), card.locator('button.offered-file-download').click()]);
  ok(Boolean(dl), `${w}: the Download button starts a download`);
  if (dl) {
    ok(dl.suggestedFilename() === 'steward-src.tar.gz', `${w}: the download keeps the offered name`, dl.suggestedFilename());
    const p = await dl.path().catch(() => null);
    const got = p ? (await import('node:fs')).readFileSync(p) : Buffer.alloc(0);
    ok(got.equals(BYTES), `${w}: the downloaded bytes are the file (fetched with the window key)`, `${got.length} bytes`);
  }
  ok(ctx.pages().length === pagesBefore, `${w}: no new tab or window was opened`, String(ctx.pages().length));
  const button = card.locator('button.offered-file-download');
  const box = await button.boundingBox();
  ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1, `${w}: the Download button fits the screen`, JSON.stringify(box));

  // The Markdown link in the answer: no _blank, same in-window download.
  const link = page.locator('#messages .message.assistant a.attachment-link');
  ok((await link.count()) === 1 && (await link.getAttribute('target')) === null, `${w}: a Markdown link to the chat's attachment has no target=_blank`);
  const outside = page.locator('#messages .message.assistant a[href^="https://example.org"]');
  ok((await outside.getAttribute('target')) === '_blank', `${w}: other links still open in a new tab`);
  const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }).catch(() => null), link.click()]);
  ok(Boolean(dl2) && dl2.suggestedFilename() === 'steward-src.tar.gz', `${w}: clicking the Markdown link downloads in this window`, dl2?.suggestedFilename());
  ok(ctx.pages().length === pagesBefore && page.url().endsWith(`#g=${ID}`), `${w}: the chat stays open in the same window`, page.url());
  ok(fileHits.length === 2 && fileHits.every((h) => h === `/api/attachments/${ID}/${FILE}`), `${w}: both downloads fetched the file with the window key`, fileHits.join(','));
  ok(errors.length === 0, `${w}: no script errors`, errors.join(' | ').slice(0, 200));
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 1, `${w}: no horizontal overflow`, String(over));
  await page.screenshot({ path: shotPath(`offered-file-${w}.png`) }).catch(() => {});
  await ctx.close();
}
await browser.close();
finish();
