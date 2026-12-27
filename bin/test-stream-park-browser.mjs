#!/usr/bin/env node
// Browser test (audit 16-1, #341), desktop and phone: a hidden tab closes its live stream after ten seconds, keeps
// asking what waits for the user, and opens the stream again (with ?since= on the chat page) when it is looked at.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const API = {
  '/api/me': { role: 'admin', name: 'boss', id: 1 },
  '/api/settings': { language: 'en', site: { targets: [] } },
  '/api/conversations': { conversations: [stubConversation] },
  '/api/conversations/c1': { ...stubConversation, messages: [] },
  '/api/pending': { items: [] },
  '/api/window-ticket': { ticket: 'x' },
  '/api/status': { checks: [], backup: {} },
  '/api/events': { rows: [], kinds: [] },
};
// An EventSource that only records: open streams, their URL, and a hello with an id right after the connect.
const FAKE = () => {
  const w = /** @type {any} */ (window);
  w.__streams = [];
  w.EventSource = class {
    constructor(url) { this.url = url; this.closed = false; this.on = {}; w.__streams.push(this); setTimeout(() => this.on.hello?.({ lastEventId: '7', data: '{}' }), 0); }
    addEventListener(name, fn) { const first = this.on[name]; this.on[name] = first ? (ev) => { first(ev); fn(ev); } : fn; } // every listener, as the real one
    close() { this.closed = true; }
  };
};
const browser = await chromium.launch();
const VIEWPORTS = /** @type {[string, { width: number, height: number }][]} */ ([['desktop', { width: 1200, height: 800 }], ['phone', { width: 390, height: 800 }]]);
for (const [label, viewport] of VIEWPORTS) {
  for (const url of ['/status', '/']) {
    const ctx = await browser.newContext({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
    await ctx.addInitScript(FAKE);
    let asked = 0;
    await ctx.route('**/*', (r) => {
      const p = new URL(r.request().url()).pathname;
      if (p === '/api/pending') asked++;
      if (!p.startsWith('/api/')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(API[p] ?? {}) });
    });
    const page = await ctx.newPage();
    await page.clock.install();
    await page.goto(`https://steward.test${url}`);
    const run = async (ms) => { await page.clock.runFor(ms); await page.waitForTimeout(100); };
    const streams = () => page.evaluate(() => /** @type {any} */ (window).__streams.map((/** @type {any} */ s) => ({ url: s.url, closed: s.closed })));
    const hide = (hidden) => page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await run(2000);
    ok((await streams()).length === 1, `${label} ${url}: one stream`, JSON.stringify(await streams()));
    await hide(true); await run(11_000);
    ok((await streams()).every((s) => s.closed), `${label} ${url}: closed after ten hidden seconds`);
    const before = asked;
    await run(65_000);
    ok(asked > before && (await streams()).length === 1, `${label} ${url}: asks what waits, opens nothing`, `${before} -> ${asked}`);
    await hide(false); await run(1000);
    const now = await streams();
    ok(now.length === 2 && !now[1].closed, `${label} ${url}: open again on return`, JSON.stringify(now));
    if (url === '/') ok(/[?&]since=7/.test(now[1]?.url || ''), `${label} ${url}: asks for what it missed`, now[1]?.url);
    await ctx.close();
  }
}
await browser.close();
finish();
