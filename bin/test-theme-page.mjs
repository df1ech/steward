#!/usr/bin/env node
// Browser test of the theme: dark, light and system (emulated colour scheme) on chat, status, work plans, memory,
// settings and terminal, at 360 and 1000 px. The theme is set before the first paint (no dark flash: the attribute is
// already there at DOMContentLoaded), nothing violates the CSP, the theme-color meta and the xterm theme follow, the
// text size applies, and the status dots are distinguishable by shape and carry an aria-label.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, watchProblems, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok: report, finish } = reporter();
const failed = []; // the runner shows only the last lines, so the failures are repeated at the end
const ok = (c, n, x = '') => { if (!c) failed.push(`${n} — ${x}`.slice(0, 230)); report(c, n, x); };
const now = Date.now();
const api = {
  '/api/conversations': { conversations: /** @type {object[]} */ (['busy', 'waiting', 'error', 'done'].map((s, i) => ({ id: `c${i + 1}`, title: `Chat ${s}`, status: s, created: now - i, updated: now - i, fixed: 0, archived: 0, ...(s === 'busy' ? { queued: 2 } : {}) })))
    .concat([ // #182: a collapsed main chat whose sub-chat asks a question, and a main chat whose plan is completely done
      { id: 'p1', title: 'Plan asks', status: 'done', plan: 'running', created: now - 10, updated: now - 10, fixed: 0, archived: 0 },
      { id: 'k1', title: 'Sub asks', status: 'waiting', needs: 'question', parent: 'p1', plan_point: 1, created: now - 11, updated: now - 11, fixed: 0, archived: 0 },
      { id: 'p2', title: 'Plan done', status: 'done', plan: 'done', created: now - 12, updated: now - 12, fixed: 0, archived: 0 }]), archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'busy', activity: '', queue: [], permissions: [], messages: [{ id: 'm1', role: 'user', text: 'Hello', time: now }, { id: 'm2', role: 'assistant', text: 'Hi `x`', time: now }] },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] },
  '/api/status': { checks: [{ id: 'disk', name: 'Disk', state: 'ok', text: 'fine' }], time: Date.now(), backup: { active: false } }, '/api/memory': { notes: [] }, '/api/workplan-panel': { plans: [] }, '/api/local': { configured: false },
  '/api/me': { id: 'u', name: 'owner', role: 'owner' },
};
const PAGES = ['/#g=c1', '/status', '/workplans', '/memory', '/settings', '/terminal'];
const browser = await chromium.launch();

async function open(width, scheme, stored, url) {
  const ctx = await stubbedContext(browser, api, [], { width, height: 800 });
  await ctx.addInitScript((v) => { if (v) localStorage.setItem('steward-theme', v); }, stored);
  const page = await ctx.newPage();
  await page.emulateMedia({ colorScheme: scheme });
  const problems = watchProblems(page);
  // The attribute must exist as soon as the document is parsed, before any later script or paint.
  await page.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.atParse = document.documentElement.dataset.theme || ''; }); });
  await page.goto(`http://stub.test${url}`);
  await page.waitForTimeout(300);
  return { ctx, page, problems };
}
const lum = (rgb) => rgb.match(/\d+/g).slice(0, 3).map(Number).reduce((a, b) => a + b, 0) / 3;

for (const width of [360, 1000]) {
  for (const [stored, scheme, want] of [[null, 'light', 'dark'], ['dark', 'light', 'dark'], ['light', 'dark', 'light'], ['system', 'light', 'light'], ['system', 'dark', 'dark']]) {
    for (const url of PAGES) {
      const { ctx, page, problems } = await open(width, scheme, stored, url);
      const label = `w${width} ${url.split('#')[0]} [${stored ?? 'default'}/${scheme}]`;
      const got = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, parse: document.documentElement.dataset.atParse, bg: getComputedStyle(document.body).backgroundColor, meta: document.querySelector('meta[name=theme-color]').getAttribute('content') }));
      ok(got.theme === want && got.parse === want, `${label}: theme ${want}, set before first paint`, JSON.stringify(got));
      ok((want === 'light') === (lum(got.bg) > 128), `${label}: background matches the theme`, got.bg);
      ok(got.meta === (want === 'light' ? '#ffffff' : '#2b2a27'), `${label}: theme-color meta follows`, got.meta);
      ok(problems.length === 0, `${label}: no CSP or script errors`, problems.join(' | ').slice(0, 200));
      await ctx.close();
    }
  }
}

// System follows a live change of the OS setting.
{
  const { ctx, page } = await open(1000, 'dark', 'system', '/status');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(100);
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'system: follows a live change to light');
  await ctx.close();
}

for (const width of [360, 1000]) {
  // Settings: the pickers store the choice and apply it at once; text size reaches --chat-font.
  const { ctx, page, problems } = await open(width, 'dark', null, '/settings');
  await page.selectOption('#theme', 'light');
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'light' && await page.evaluate(() => localStorage.getItem('steward-theme')) === 'light', `w${width}: the theme picker applies and stores light`);
  await page.selectOption('#text-size', '130');
  ok(await page.evaluate(() => document.documentElement.style.getPropertyValue('--chat-font')) === '1.3rem', `w${width}: text size sets --chat-font`);
  ok(problems.length === 0, `w${width}: settings page without errors`, problems.join(' | ').slice(0, 200));
  await ctx.close();

  // Chat: dots by shape, with labels; text size on messages; light syntax colours differ from dark.
  const c = await open(width, 'dark', 'light', '/#g=c1');
  await c.page.waitForSelector('#conversations .dot');
  const dots = await c.page.evaluate(() => [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#conversations .conversation'))].map((r) => { const d = r.querySelector('.dot'); const cs = getComputedStyle(d), a = getComputedStyle(d, '::after'); return { cls: d.className, label: d.getAttribute('aria-label'), title: d.getAttribute('title'), anim: cs.animationName, border: cs.borderTopWidth, content: a.content }; }));
  const by = Object.fromEntries(dots.map((d) => [d.cls.split(' ')[1], d]));
  ok(by.busy?.anim === 'dot-spin' && by.waiting?.content === '"!"' && by.waiting?.anim === 'mark-pulse' && by.error?.content === '"⚠"' && by.error?.anim === 'mark-pulse' && by.done?.content === 'none', `w${width}: busy ring, pulsing waiting "!", pulsing error ⚠ (#182), done solid`, JSON.stringify(dots).slice(0, 300));
  const marks = await c.page.evaluate(() => Object.fromEntries([.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#conversations .conversation'))].map((r) => { const m = r.querySelector('.sub-state'); return [r.dataset.id, m ? { cls: m.className, label: m.getAttribute('aria-label'), anim: getComputedStyle(m).animationName, content: getComputedStyle(m, '::after').content } : null]; })));
  ok(marks.p1?.cls === 'sub-state question' && marks.p1.anim === 'mark-pulse' && /question/i.test(marks.p1.label) && !('k1' in marks), `w${width}: collapsed main chat shows the pulsing question of its sub-chat (#182)`, JSON.stringify(marks).slice(0, 300));
  ok(marks.p2?.cls === 'sub-state plan-done' && marks.p2.anim === 'none' && marks.p2.content === '"✓"', `w${width}: work plan completely done = static check (#182)`, JSON.stringify(marks.p2));
  ok(marks.c1 === null && marks.c4 === null, `w${width}: no summary mark without sub-chats or plan`);
  ok(await c.page.evaluate(() => document.querySelector('#conversations [data-id="c1"] .queue-count')?.textContent) === '2', `w${width}: queue count on the row`);
  ok(dots.length === 6 && dots.every((d) => d.label && d.label === d.title), `w${width}: every dot has an aria-label (= title)`);
  ok(await c.page.evaluate(() => document.querySelector('#activity .dot').getAttribute('aria-label')) === 'Working', `w${width}: the activity dot is labelled`);
  await c.page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  ok(await c.page.evaluate(() => getComputedStyle(document.querySelector('#conversations .dot.busy')).animationName) === 'none', `w${width}: reduced motion stops the busy dot`);
  ok(await c.page.evaluate(() => getComputedStyle(document.querySelector('#activity .dot')).animationName) === 'none', `w${width}: reduced motion stops the activity dot`);
  await c.ctx.close();

  const sz = await open(width, 'dark', null, '/#g=c1');
  await sz.page.evaluate(() => { localStorage.setItem('steward-text-size', '130'); dispatchEvent(new Event('steward:theme-pref')); });
  await sz.page.waitForSelector('.message');
  ok(await sz.page.evaluate(() => getComputedStyle(document.querySelector('.message')).fontSize) === '20.8px', `w${width}: text size 130% enlarges messages`);
  await sz.ctx.close();
}

// Terminal: xterm gets real colour values and follows the theme.
{
  const { ctx, page } = await open(1000, 'dark', 'light', '/terminal');
  const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--terminal-bg').trim());
  ok(/^#[0-9a-f]{6}$/i.test(bg) && bg === '#ffffff', 'terminal: light terminal background resolved', bg);
  const rows = await page.evaluate(() => getComputedStyle(document.querySelector('.xterm-viewport, .xterm') || document.body).backgroundColor);
  ok(rows.startsWith('rgb(') && lum(rows) > 128 || rows.startsWith('rgba(0, 0, 0, 0)'), 'terminal: xterm surface is light or transparent over a light page', rows);
  await ctx.close();
}
await browser.close();
for (const f of failed.slice(0, 15)) console.log(`FAILED: ${f}`);
finish();
