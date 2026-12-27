#!/usr/bin/env node
// Browser test (#270, #299): Pixel-size phone, simulated on-screen keyboard (visual viewport shrinks, once as
// resizes-content and once as resizes-visual with a fake visualViewport), expanded status block, long chat:
// input card, button row, send button and the last message stay visible, the global bell is not shown over the page.
// Also: one element per message id after a live event plus chat load (#299). Stub API.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, openStubChat } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const chat = { id: 'c1', title: 'Kb chat', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', model: 'm', model_choice: '', effort: '', tokens: 0, context: 0, cost: 0, threshold: 0 };
const messages = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, role: i % 2 ? 'assistant' : 'user', text: `message ${i + 1}\n\nsecond paragraph of ${i + 1}`, time: now - 100000 + i * 1000, model: 'm', details: i % 2 ? {} : { uuid: `u${i}` } }));
const routes = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Kb chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: chat, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
  '/api/conversations/c1/later': { items: [] }, '/api/chat-seen': { unseen: [], subs: {} },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/chat-profiles': { profiles: [] },
};
const FULL = { width: 412, height: 915 }; // Pixel
const KB = 380; // Gboard with number row + suggestion strip is tall
const browser = await chromium.launch();
for (const mode of ['resizes-content', 'resizes-visual']) {
  for (const expanded of [false, true]) {
    const label = `${mode}${expanded ? ' + status open' : ''}`;
    const ctx = await stubbedContext(browser, routes, [], FULL, { hasTouch: true, isMobile: true });
    if (mode === 'resizes-visual') await ctx.addInitScript(() => {
      const t = new EventTarget(); const vv = Object.assign(t, { height: innerHeight, width: innerWidth, scale: 1, offsetTop: 0, offsetLeft: 0 });
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true }); /** @type {any} */ (window).__vv = vv;
    });
    const page = await ctx.newPage();
    await openStubChat(page);
    await page.waitForTimeout(400);
    if (expanded) { await page.evaluate(() => document.getElementById('status-short').click()); await page.waitForTimeout(100); }
    // the keyboard comes up
    if (mode === 'resizes-content') await page.setViewportSize({ width: FULL.width, height: FULL.height - KB });
    else await page.evaluate((h) => { /** @type {any} */ (window).__vv.height = h; /** @type {any} */ (window).__vv.dispatchEvent(new Event('resize')); }, FULL.height - KB);
    await page.waitForTimeout(500);
    await page.evaluate(() => { const m = document.getElementById('messages'); m.scrollTop = m.scrollHeight; });
    const r = await page.evaluate(() => {
      const vis = (window.visualViewport?.height) || innerHeight;
      const rect = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: b.height, shown: getComputedStyle(e).display !== 'none' }; };
      const msgs = [...document.querySelectorAll('#messages .message')]; const last = msgs[msgs.length - 1]?.getBoundingClientRect();
      const bell = document.querySelector('.bell-button.global');
      return { vis, kb: document.documentElement.classList.contains('keyboard-up'), height: getComputedStyle(document.body).height, input: rect('.input'), send: rect('#send'), last, status: rect('#usage'), bell: bell ? getComputedStyle(bell).display : 'none', docH: document.documentElement.scrollHeight };
    });
    ok(r.kb, `${label}: keyboard detected`);
    ok(r.input.bottom <= r.vis + 0.5 && r.input.top >= 0, `${label}: input card above the keyboard`, `${Math.round(r.input.bottom)} <= ${Math.round(r.vis)}`);
    ok(r.send.bottom <= r.vis + 0.5 && r.send.h >= 36, `${label}: send button fully visible`, `${Math.round(r.send.bottom)}`);
    ok(r.last && r.last.bottom <= r.input.top + 1, `${label}: last message above the input`, `${Math.round(r.last?.bottom)} <= ${Math.round(r.input.top)}`);
    ok(r.input.h >= 50, `${label}: input card has its full height (compact row or card)`, `${Math.round(r.input.h)}`);
    ok(r.bell === 'none', `${label}: global bell does not overlap`, r.bell);
    ok(!expanded || !r.status.shown, `${label}: expanded status block gives way to the keyboard`);
    await ctx.close();
  }
}
// #299: the same message delivered twice (live event and chat load) gives one element
{
  const ctx = await stubbedContext(browser, routes, [], FULL);
  const page = await ctx.newPage(); await openStubChat(page); await page.waitForTimeout(300);
  const n = await page.evaluate(async (js) => {
    const { placeMessage } = await import(js);
    const box = document.getElementById('messages');
    const b = { id: 9001, role: 'system', text: 'plan summary', time: Date.now(), details: {} };
    placeMessage(box, b); placeMessage(box, b);
    return box.querySelectorAll('[data-id="9001"]').length;
  }, '/static/js/chat-place.js');
  ok(n === 1, 'one element per message id', String(n));
  await ctx.close();
}
await browser.close();
finish();
