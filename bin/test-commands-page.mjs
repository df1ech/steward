#!/usr/bin/env node
// Browser test for the command registry and the colour variables on the chat page, at 360 and 1000 px: commands.js
// is loaded, the Alt actions are registered commands and still work, the shortcut overview lists them, Escape closes an
// open layer and never answers a pending permission request, the dark theme
// keeps its colours and [data-theme=light] switches them. The page runs under the real Content-Security-Policy; a
// negative test shows that an inline script is blocked by it.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';
import { cspFor } from '../lib/csp.js';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const api = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }, { id: 'c2', title: 'Second', status: 'done', created: now - 5, updated: now - 5, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': {
    conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [],
    permissions: [{ id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'ls /tmp' }, machine: 'example.lan', caption: 'List files', uncertain: false }],
    messages: [
      { id: 'm1', role: 'user', text: 'Hello stub', time: now - 2000 },
      { id: 'm2', role: 'assistant', text: 'Code:\n\n```js\nconst a = 1; // c\n```', time: now - 1000, model: 'claude-sonnet-5-6' },
    ],
  },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null },
  '/api/commands': [],
  '/api/search': { conversations: [], messages: [] },
};
const COMMANDS = '/static/js/commands.js'; // the page's module URL: it exists in the page, not on this disk
const browser = await chromium.launch();

for (const width of [360, 1000]) {
  const posts = [];
  const ctx = await stubbedContext(browser, api, posts, { width, height: 800 });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`script: ${e.message}`));
  // The aborted event stream shows up as a failed load; only policy violations and script errors count here.
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|violates|Refused/i.test(m.text())) problems.push(m.text()); });
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => document.querySelector('.connection')?.classList.add('hidden')); // a style tag would break the CSP
  ok(problems.length === 0, `w${width}: no script or console errors under the real CSP`, problems.join(' | ').slice(0, 240));

  // The registry and the Alt actions
  const ids = await page.evaluate(async (url) => (await import(url)).list('chat').map((c) => `${c.id}:${c.keys}`), COMMANDS);
  ok(ids.filter((x) => /Alt\+/.test(x)).length >= 11 && ids.includes('chat.new:Alt+N') && ids.includes('chat.export:Alt+E'), `w${width}: the Alt actions are registered commands`, ids.join(' '));
  // Only commands meant for that page too (such as the palette) may show outside the chat page.
  ok(await page.evaluate(async (url) => (await import(url)).list('status').map((c) => c.id), COMMANDS).then((l) => l.includes('palette.open') && !l.some((id) => /^(chat|composer)\./.test(id))), `w${width}: chat-only commands are not listed for other pages (the palette is)`);
  await page.keyboard.press('Alt+t');
  ok(await page.locator('#task-panel').isVisible(), `w${width}: Alt+T (registered command) opens the task panel`);
  await page.keyboard.press('Alt+t');
  await page.keyboard.press('Alt+b');
  ok((await page.locator('#text').inputValue()) === '/aside ', `w${width}: Alt+B fills /aside`);
  await page.fill('#text', '');

  // Escape with a layer open does not deny the pending permission request
  await page.evaluate(async (url) => {
    const { registerEscape } = await import(url);
    document.body.dataset.layer = 'open';
    registerEscape('palette', () => document.body.dataset.layer === 'open', () => { document.body.dataset.layer = 'closed'; });
  }, COMMANDS);
  posts.length = 0;
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  ok((await page.evaluate(() => document.body.dataset.layer)) === 'closed', `w${width}: Escape closes the open layer`);
  ok(posts.filter(([, u]) => !u.endsWith('/seen')).length === 0 && (await page.locator('#permission').isVisible()), `w${width}: ... and the permission request stays unanswered`, JSON.stringify(posts));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  ok(!posts.some(([, u]) => u.startsWith('/api/permission/')) && (await page.locator('#permission').isVisible()), `w${width}: with no layer open Escape does not answer it either (#435)`, JSON.stringify(posts));

  // The shortcut overview is built from the registry
  await page.keyboard.press('Control+/');
  const rows = await page.locator('#help-list tr').allTextContents();
  ok(rows.some((r) => r.startsWith('Alt+N') && r.includes('New chat')) && rows.some((r) => r.startsWith('Alt+↑ / Alt+↓') && r.includes('Previous / next chat')), `w${width}: the overview lists the registered shortcuts`, rows.slice(0, 4).join(' | '));
  ok(!rows.some((r) => r.includes('ArrowDown')) && rows.length >= 20, `w${width}: ... without internal names, the 18 rows of before plus Ctrl+K and Ctrl+F at least`, String(rows.length));
  await page.keyboard.press('Escape');

  // Colours: dark is the default, [data-theme=light] switches every surface
  const colours = () => page.evaluate(() => {
    const c = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
    return { body: c('body', 'backgroundColor'), text: c('body', 'color'), side: c('.sidebar', 'backgroundColor'), code: c('.content pre', 'backgroundColor'), keyword: c('.content pre .hljs-keyword', 'color'), scheme: c('html', 'colorScheme') };
  });
  await page.waitForSelector('.content pre .hljs-keyword', { timeout: 3000 }).catch(() => {});
  const dark = await colours();
  ok(dark.body === 'rgb(31, 30, 29)' && dark.side === 'rgb(25, 24, 23)' && dark.code === 'rgb(13, 17, 23)' && dark.keyword === 'rgb(255, 123, 114)' && dark.scheme === 'dark', `w${width}: the dark colours are unchanged`, JSON.stringify(dark));
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.waitForTimeout(600); // the surfaces have colour transitions
  const light = await colours();
  ok(light.body === 'rgb(247, 246, 243)' && light.side !== dark.side && light.code === 'rgb(246, 248, 250)' && light.keyword === 'rgb(207, 34, 46)' && light.scheme === 'light', `w${width}: [data-theme=light] switches surface, code and syntax colours`, JSON.stringify(light));
  await ctx.close();
}

// Negative: an inline <script> is a console error under the policy of cspFor, and runs without it.
for (const withPolicy of [true, false]) {
  const ctx = await browser.newContext();
  await ctx.route('**/*', (r) => r.fulfill({ status: 200, contentType: 'text/html', headers: withPolicy ? { 'Content-Security-Policy': cspFor('/') } : {}, body: '<!doctype html><title>t</title><script>document.documentElement.dataset.ran = "1"</script>' }));
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://stub.test/');
  await page.waitForTimeout(200);
  const ran = await page.evaluate(() => document.documentElement.dataset.ran === '1');
  if (withPolicy) ok(!ran && errors.some((e) => /Content Security Policy|script-src/i.test(e)), 'CSP: an inline script is blocked and reported as a console error', errors.join(' | ').slice(0, 200));
  else ok(ran && errors.length === 0, 'CSP control: the same page without the header runs the script');
  await ctx.close();
}
await browser.close();
finish();
