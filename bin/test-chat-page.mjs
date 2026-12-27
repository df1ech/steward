#!/usr/bin/env node
// Browser test for the chat page (public/js/chat.js and its chat-*.js modules): the page loads without script errors,
// a conversation opens and shows its messages, and the ⋯ menu opens and closes at 360 and 1000 px.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { catalogForBrowser } from '../lib/model-catalog.js';
import { loadChromium, reporter, stubbedContext as stubbed } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const conversation = { id: 'c1', title: 'Stub chat', level: 'ask', switches: '{}', model: 'claude-sonnet-5-6', model_choice: 'auto', effort: '', rules: '[]', context_info: 'null', tokens: 10, context: 10, cost: 0, threshold: 0 };
const api = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': {
    conversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [],
    messages: [
      { id: 'm1', role: 'user', text: 'Hello stub', time: now - 2000 },
      { id: 'm2', role: 'assistant', text: 'Answer with `code` and **bold**', time: now - 1000, model: 'claude-sonnet-5-5' },
    ],
  },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [], models: catalogForBrowser() } },
  '/api/usage': { limits: null },
  '/api/commands': [{ name: 'compact', explanation: 'Compact the context' }],
  '/api/search': { conversations: [], messages: [] },
  '/api/me': { user: 'tester', role: 'admin' }, // as the server answers: for role user the local model is not in the list (#521)
};
const posts = [];
const SETTLE_MS = 500; // transitions of the menus and windows
// Typing, slash menu, shortcuts, sending, search and the permission dialog.
async function interact(page, width) {
  const visible = (sel) => page.locator(sel).isVisible();
  const options = await page.locator('#model option').evaluateAll((os) => os.map((o) => /** @type {HTMLOptionElement} */ (o).value));
  ok(options.join() === ['auto', '', 'claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'lokaal-qwen4'].join(), `w${width}: the model list comes from the catalog (new ids only)`, options.join());
  const labels = await page.locator('.model-label').allTextContents();
  ok(labels.some((x) => x.startsWith('Sonnet 5.5')), `w${width}: an answer of an old model id still shows its label`, labels.join('|'));
  await page.fill('#text', '/pl');
  ok(await visible('#slash'), `w${width}: slash menu opens while typing /`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(SETTLE_MS);
  ok(!(await visible('#slash')), `w${width}: Escape closes the slash menu`);
  await page.fill('#text', '');
  await page.keyboard.press('Control+/');
  ok(await visible('#help'), `w${width}: shortcut overview opens (Ctrl+/)`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(SETTLE_MS);
  ok(!(await visible('#help')), `w${width}: Escape closes the overview`);
  await page.keyboard.press('Alt+t');
  ok(await visible('#task-panel'), `w${width}: Alt+T opens the task panel`);
  await page.keyboard.press('Alt+t');
  await page.fill('#search', 'ab');
  await page.waitForSelector('#search-results:not(.hidden)', { timeout: 3000 }).catch(() => {});
  ok(await visible('#search-results'), `w${width}: search shows its results area`);
  await page.fill('#search', '');
  await page.fill('#text', '/context');
  await page.keyboard.press('Enter');
  ok(await visible('#context-card'), `w${width}: /context opens the context card`);
  await page.keyboard.press('Escape');
  await page.fill('#text', 'hello world');
  posts.length = 0;
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const sent = posts.find(([m, u]) => m === 'POST' && u === '/api/conversations/c1/message');
  ok(!!sent && sent[2].includes('hello world'), `w${width}: Enter sends the message`);
  ok((await page.locator('#text').inputValue()) === '', `w${width}: input is cleared after sending`);
}

const browser = await chromium.launch();
const stubbedContext = (width) => stubbed(browser, api, posts, { width, height: 700 });

for (const width of [360, 1000]) {
  const ctx = await stubbedContext(width);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message', { timeout: 5000 }).catch(() => {});
  ok(errors.length === 0, `w${width}: no script errors`, errors.join(' | ').slice(0, 200));
  ok((await page.locator('#messages .message').count()) === 2, `w${width}: both messages shown`);
  ok((await page.locator('#messages .message.assistant code').count()) > 0, `w${width}: markdown rendered`);
  ok((await page.locator('#conversations .conversation').count()) === 1, `w${width}: conversation list shown`);
  ok((await page.locator('#title').textContent()) === 'Stub chat', `w${width}: title set`);
  await page.evaluate(() => document.querySelector('.connection')?.classList.add('hidden')); // a style tag would break the CSP
  const more = page.locator('#actions-button, #actions > button').first();
  if (await more.isVisible().catch(() => false)) {
    await more.click();
    ok(await page.locator('#actions-list').isVisible(), `w${width}: ⋯ menu opens`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(SETTLE_MS);
    ok(!(await page.locator('#actions-list').isVisible()), `w${width}: ⋯ menu closes`);
  } else console.log(`INFO w${width}: no ⋯ button needed`);
  await interact(page, width);
  await ctx.close();
}
{
  api['/api/conversations/c1'].permissions = [{ id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'ls /tmp' }, machine: 'example.lan', caption: 'List files', uncertain: false }];
  const ctx = await stubbedContext(1000);
  const page = await ctx.newPage();
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 }).catch(() => {});
  ok(await page.locator('#permission').isVisible(), 'permission dialog shows the request');
  ok((await page.locator('#permission-input').textContent()).includes('ls /tmp'), 'permission dialog shows the command');
  posts.length = 0;
  await page.click('#deny');
  await page.waitForTimeout(300);
  ok(posts.some(([m, u, b]) => m === 'POST' && u === '/api/permission/p1' && b.includes('"allow":false')), 'Deny posts the decision');
  await ctx.close();
}
{
  // A sort choice stored under the old key and value is converted once; the browser reduces labels like the server.
  const ctx = await stubbedContext(1000);
  await ctx.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('steward-sorteer', 'naam'); sessionStorage.setItem('seeded', '1'); } });
  const page = await ctx.newPage();
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#conversations .conversation', { timeout: 5000 }).catch(() => {});
  ok((await page.locator('#sort').inputValue()) === 'name', 'old stored sort value naam becomes name', await page.locator('#sort').inputValue());
  const stored = await page.evaluate(() => [localStorage.getItem('steward-sort'), localStorage.getItem('steward-sorteer')]);
  ok(stored[0] === 'name' && stored[1] === null, 'the sort choice is written back under the new key', JSON.stringify(stored));
  ok(JSON.stringify(await page.locator('#sort option').evaluateAll((o) => o.map((x) => x.value))) === '["updated","created","name"]', 'sort options have English values');
  // The module URLs go in as arguments: they exist in the page, not on this disk.
  const names = await page.evaluate(async (url) => {
    const { targetText } = await import(url);
    return ['local → network via perl', 'box (not in list) + internet: example.com', 'ssh to $HOST', '+2 more', 'lokaal → netwerk via perl', 'nested too deep (cannot follow)'].map(targetText);
  }, '/static/js/chat-core.js');
  ok(JSON.stringify(names) === JSON.stringify(['unknown', 'box, example.com', '$HOST', '+2', 'unknown', 'unknown']), 'targetText reduces the English and the old labels', JSON.stringify(names));
  // Steward's own slash commands are English; the former names and /btw still work but are not offered.
  const own = await page.evaluate(async (url) => {
    const { matchOwnCommand } = await import(url);
    return ['/fork', '/vertak', '/btw why?', '/aside why?', '/archiveer', '/sneltoetsen', '/sessies', '/sessions', '/nope'].map((x) => matchOwnCommand(x)?.join('|') ?? null);
  }, '/static/js/chat-slash.js');
  ok(JSON.stringify(own) === JSON.stringify(['fork|', 'fork|', 'aside|why?', 'aside|why?', 'archive|', 'shortcuts|', 'sessions|', 'sessions|', null]), 'slash commands and their hidden aliases', JSON.stringify(own));
  await page.fill('#text', '/');
  await page.waitForSelector('#slash:not(.hidden)', { timeout: 3000 }).catch(() => {});
  const offered = await page.locator('#slash .name').allTextContents();
  ok(['/aside <question>', '/archive', '/shortcuts', '/fork'].every((n) => offered.includes(n)) && !offered.some((n) => /^\/(btw|vertak|archiveer|sneltoetsen|sessies)\b/.test(n)), 'the slash menu offers the English names only', offered.join(' '));
  await page.fill('#text', '/sess');
  await page.waitForTimeout(SETTLE_MS);
  ok((await page.locator('#slash .name').allTextContents()).includes('/sessions'), 'typing /sess offers /sessions');
  await page.fill('#text', '');
  const help = await page.evaluate(async (url) => { (await import(url)).showHelp(); return document.getElementById('help-list').textContent; }, '/static/js/chat-layout.js');
  ok(help.includes('(/fork)') && help.includes('(/aside)') && !/\/vertak|\/btw\)/.test(help), 'the shortcuts overlay shows the English commands', help.slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
