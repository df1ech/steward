#!/usr/bin/env node
// Browser test for the hourglass in the sidebar (#1029): a background task that starts and ends in a chat that is not
// open, in a sub-chat two levels below a collapsed main chat, and a status event that must not take the mark away.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, shotPath, stubbedContext, stubConversation, watchProblems } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const row = (id, title, parent = null) => ({ id, title, parent, status: 'done', tasks: 0, needs: null, queued: 0, created: now, updated: now, fixed: 0, archived: 0 });
const rows = [row('c1', 'Open'), row('c2', 'Other'), row('c3', 'Main'), row('c4', 'Sub', 'c3'), row('c5', 'Deeper', 'c4')];
const api = {
  '/api/conversations': { conversations: rows, archived: 0, more: false },
  '/api/conversations/c1': { conversation: { ...stubConversation, id: 'c1', title: 'Open' }, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [] },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null },
  '/api/commands': [],
  '/api/pending': { items: [] },
};
const task = (id, status) => ({ id, status, caption: `wait ${id}`, start: now });

async function run(name, options) {
  const browser = await chromium.launch();
  const ctx = await stubbedContext(browser, api, [], options.viewport, options);
  // The stream of the test: each connect of the page gets the events that are waiting then.
  let queued = [], nr = Date.now() * 1000, wake = null;
  await ctx.route('**/api/stream**', async (route) => {
    while (!queued.length) await new Promise((r) => { wake = r; });
    const body = queued.map(([kind, data]) => `id: ${++nr}\nevent: ${kind}\ndata: ${JSON.stringify(data)}\n\n`).join('');
    queued = [];
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body }).catch(() => {});
  });
  const send = (...events) => { queued.push(...events); wake?.(); };
  const page = await ctx.newPage();
  const problems = watchProblems(page);
  await page.goto('http://stub.test/');
  await page.waitForSelector('#conversations [data-id="c1"]');
  await page.locator('#conversations [data-id="c1"]').dispatchEvent('click');
  const dot = (id) => page.locator(`#conversations [data-id="${id}"] .dot`);
  const sum = (id) => page.locator(`#conversations [data-id="${id}"] .sub-state`);
  const until = (selector, ms = 8000) => page.waitForSelector(selector, { state: 'attached', timeout: ms }).then(() => true, () => false);
  const set = (id, tasks) => { rows.find((g) => g.id === id).tasks = tasks.filter((x) => x.status === 'busy').length; send(['tasks', { conversation: id, tasks, todos: [] }]); };

  ok(await dot('c2').getAttribute('class') === 'dot done', `${name}: a chat without tasks is ready`);
  set('c2', [task('a', 'busy'), task('b', 'busy')]);
  ok(await until('#conversations [data-id="c2"] .dot.background'), `${name}: hourglass when a task starts in a chat that is not open`);
  ok(await dot('c2').getAttribute('aria-label') === '2 background task(s) running', `${name}: the label names the number of tasks`, await dot('c2').getAttribute('aria-label'));
  const look = await dot('c2').evaluate((el) => { const s = getComputedStyle(el, '::after'); return { content: s.content, animation: s.animationName }; });
  ok(look.content === '"⏳"' && look.animation === (options.reducedMotion === 'reduce' ? 'none' : 'mark-hourglass'), `${name}: drawn as an hourglass, still with reduced motion`, JSON.stringify(look));
  // A turn starts and ends while the task runs: working wins, then the hourglass comes back.
  rows[1].status = 'busy'; send(['status', { conversation: 'c2', status: 'busy', queue: [] }]);
  ok(await until('#conversations [data-id="c2"] .dot.busy'), `${name}: a working turn outranks the task`);
  rows[1].status = 'done'; send(['status', { conversation: 'c2', status: 'done', queue: [] }]);
  ok(await until('#conversations [data-id="c2"] .dot.background'), `${name}: the status event keeps the hourglass`);
  await page.screenshot({ path: shotPath(`sidebar-background-${name}.png`) });
  set('c2', [task('a', 'done'), task('b', 'done')]);
  ok(await until('#conversations [data-id="c2"] .dot.done'), `${name}: ready again when the tasks end`);

  ok(await sum('c3').count() === 0 && await dot('c5').count() === 0, `${name}: collapsed main chat without a mark`);
  set('c5', [task('c', 'busy')]);
  ok(await until('#conversations [data-id="c3"] .sub-state.background'), `${name}: collapsed main chat shows the hourglass of a sub-chat two levels down`);
  ok(await sum('c3').getAttribute('aria-label') === '1 background task(s) running', `${name}: the summary mark names the number`);
  ok(await dot('c3').getAttribute('class') === 'dot done', `${name}: the dot of the main chat itself stays ready`);
  set('c5', [task('c', 'done')]);
  ok(await page.waitForSelector('#conversations [data-id="c3"] .sub-state', { state: 'detached', timeout: 8000 }).then(() => true, () => false), `${name}: the summary mark goes when the task ends`);
  ok(!problems.length, `${name}: no script or CSP problems`, problems.join(' | '));
  await browser.close();
}

await run('desktop', { viewport: { width: 1100, height: 800 } });
// The list is closed on a phone until asked for; the marks are checked in the page, the screenshot shows the chat.
await run('phone', { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
finish();
