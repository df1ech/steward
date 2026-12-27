#!/usr/bin/env node
// Browser test (#89–#91): Claude's question card (options, "Other", answer/skip), the "Steer now" button of a queued
// message while a turn runs, and the stop button of a running task — at a phone and a desktop width.
// requires: playwright
// Uses a stub API, no running Steward needed (skipped with exit 77 without playwright).
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const { ok, finish } = reporter();
const chromium = await loadChromium();
const now = Date.now();
const conversation = { id: 'c1', title: 'Question chat', created: now, updated: now, tokens: 10, context: 10, cost: 0, effort: '', rules: '[]', context_info: 'null', level: 'ask', switches: '{}', model: 'claude-sonnet-5-6', model_choice: 'auto' };
const ASK = { id: 'p1', conversation: 'c1', tool: 'AskUserQuestion', machine: 'x', uncertain: true, caption: 'question from Claude: Which database?', input: {}, questions: [
  { question: 'Which database?', header: 'DB', multiSelect: false, options: [{ label: 'SQLite', description: 'a file' }, { label: 'Postgres', description: 'a server' }] },
  { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'Cache', description: '' }, { label: 'Queue', description: '' }] },
] };
const api = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'busy', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': {
    conversation, workplan: null, status: 'busy', activity: 'working', permissions: [ASK],
    tasks: [{ id: 'task1', status: 'busy', caption: 'sleep 99', kind: 'local_bash', start: now - 5000 }], todos: [],
    queue: [{ id: 'q1', text: 'also check the logs' }],
    messages: [{ id: 'm1', role: 'user', text: 'Hello stub', time: now - 2000 }],
  },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] }, '/api/me': {},
};
const posts = [];
const browser = await chromium.launch();
// A page whose network is the stub API above plus the real files of public/; every non-GET call is recorded in posts.
async function openStubbed(width) {
  const ctx = await browser.newContext({ viewport: { width, height: 700 } });
  await ctx.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/stream') { await route.abort(); return; }
    if (route.request().method() !== 'GET') posts.push([route.request().method(), pathname, route.request().postData() || '']);
    const body = pathname.startsWith('/api/') ? { status: 200, contentType: 'application/json', body: JSON.stringify(api[pathname] ?? {}) } : staticResponse(pathname);
    await route.fulfill(body || { status: 200, contentType: 'text/plain', body: '' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  return { ctx, page, errors };
}
for (const width of [360, 1000]) {
  const { ctx, page, errors } = await openStubbed(width);
  await page.waitForSelector('#ask-card:not(.hidden)', { timeout: 5000 }).catch(() => {});
  ok(errors.length === 0, `w${width}: no script errors`, errors.join(' | ').slice(0, 200));
  ok(await page.locator('#ask-card').isVisible(), `w${width}: the question card shows`);
  ok(!(await page.locator('#permission').isVisible()), `w${width}: the ordinary permission dialog stays hidden for a question`);
  ok((await page.locator('#ask-card .ask-option').count()) === 4, `w${width}: all options are buttons`);
  ok(await page.locator('#ask-card .ask-submit').isDisabled(), `w${width}: Answer is disabled until every question has an answer`);
  const box = await page.locator('#ask-card .window-card').boundingBox();
  ok(box && box.x >= 0 && box.x + box.width <= width + 1, `w${width}: the card fits the screen`, JSON.stringify(box));
  await page.locator('#ask-card .ask-option', { hasText: 'SQLite' }).click();
  ok(await page.locator('#ask-card .ask-option.on').count() === 1, `w${width}: choosing an option marks it`);
  await page.locator('#ask-card .ask-option', { hasText: 'Cache' }).click();
  await page.locator('#ask-card .ask-option', { hasText: 'Queue' }).click();
  ok(!(await page.locator('#ask-card .ask-submit').isDisabled()), `w${width}: Answer is enabled when all questions are answered`);
  await page.locator('#ask-card .ask-other').first().fill('MariaDB');
  ok(await page.locator('#ask-card .ask-other').first().inputValue() === 'MariaDB', `w${width}: typing in Other keeps the text (field is not rebuilt)`);
  posts.length = 0;
  await page.locator('#ask-card .ask-submit').click();
  await page.waitForTimeout(300);
  const sent = posts.find(([m, u]) => m === 'POST' && u === '/api/permission/p1');
  const body = sent ? JSON.parse(sent[2]) : {};
  ok(body.allow === true && body.answers?.['Which database?'] === 'MariaDB' && JSON.stringify(body.answers?.['Which extras?']) === '["Cache","Queue"]', `w${width}: Answer posts allow + answers`, sent?.[2] || '');
  ok(!(await page.locator('#ask-card').isVisible()), `w${width}: the card closes after answering`);

  const steer = page.locator('#queue button.now');
  ok(await steer.count() === 1, `w${width}: a queued message has a Steer now button while the turn runs`);
  posts.length = 0;
  await steer.click();
  await page.waitForTimeout(300);
  ok(posts.some(([m, u]) => m === 'POST' && u === '/api/conversations/c1/queue/q1/steer'), `w${width}: Steer now posts to the steer route`);

  await page.keyboard.press('Alt+t');
  await page.waitForSelector('#task-panel:not(.hidden)', { timeout: 3000 }).catch(() => {});
  posts.length = 0;
  await page.locator('#task-panel .task-stop').click();
  await page.waitForTimeout(300);
  ok(posts.some(([m, u]) => m === 'POST' && u === '/api/conversations/c1/tasks/task1/stop'), `w${width}: the ✕ of a running task posts to the stop route`);
  await ctx.close();
}
{
  const skipApi = structuredClone(api['/api/conversations/c1']);
  api['/api/conversations/c1'] = { ...skipApi, queue: [] };
  const { ctx, page } = await openStubbed(360);
  await page.waitForSelector('#ask-card:not(.hidden)', { timeout: 5000 }).catch(() => {});
  posts.length = 0;
  await page.locator('#ask-card .deny').click();
  await page.waitForTimeout(300);
  const sent = posts.find(([m, u]) => m === 'POST' && u === '/api/permission/p1');
  ok(!!sent && JSON.parse(sent[2]).allow === false, 'Skip posts allow=false');
  ok(await page.locator('#queue .now').count() === 0, 'no Steer now button without a queued message');
  await ctx.close();
}
await browser.close();
finish();
