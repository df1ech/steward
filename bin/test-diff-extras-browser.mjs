#!/usr/bin/env node
// Browser test for #111 (Bash edit diff under a result), #112 (line comments → one message in the input field) and #113 (git
// view window) at 360 and 1000 px. Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse, openStubChat } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const chat = { id: 'c1', title: 'Diff chat', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', model: 'm', model_choice: '', effort: '', tokens: 0, context: 0, cost: 0, threshold: 0 };
const messages = [
  { id: 1, role: 'user', text: 'edit', time: now - 3000 },
  { id: 2, role: 'action', text: 'Edit /tmp/a.txt', time: now - 2000, details: { tool: 'Edit', machine: 'local', input: { file_path: '/tmp/a.txt', old_string: 'one\nold `tick`\n', new_string: 'one\nnew\n' } } },
  { id: 3, role: 'action', text: 'sed -i', time: now - 1500, details: { tool: 'Bash', machine: 'local', tool_use_id: 'b1', input: { command: 'sed -i s/x/y/ /tmp/s.txt' } } },
  { id: 4, role: 'result', text: '', time: now - 1000, details: { tool_use_id: 'b1', bashEditDiff: [{ file_path: '/tmp/s.txt', old_string: 'x\n', new_string: 'y\n' }] } },
];
const routes = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Diff chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: chat, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/git/repos': { dirs: ['/srv/repo'] },
  '/api/git/changes': { dir: '/srv/repo', mode: 'working', status: [{ xy: '.M', path: 'a.js' }], hidden: 1, truncated: false, files: [{ path: 'a.js', text: 'diff --git a/a.js b/a.js\nindex 1..2 100644\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n keep\n-old\n+new' }] },
};
const browser = await chromium.launch();
for (const width of [360, 1000]) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  await ctx.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api/stream') return r.abort();
    if (!p.startsWith('/api/')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
    return r.fulfill({ contentType: 'application/json', status: 200, body: JSON.stringify(routes[p] || {}) });
  });
  await ctx.addInitScript(() => localStorage.setItem('steward-collapse-turns', '0')); // the rows are tested here, not the folded turn block (bin/test-turn-view-browser.mjs)
  const page = await ctx.newPage();
  const errors = await openStubChat(page);
  // #111
  const bash = page.locator('.bash-edit-diff');
  ok(await bash.count() === 1, `w${width}: the Bash edit diff is shown under the result`);
  // The result joins the row of its call (chat-tools.js): the raw output stays folded inside that row, the edits sit under it.
  ok(await page.locator('.message.action.has-bash-edit').count() === 1 && await page.locator('.message.action.has-bash-edit > details:not(.bash-edit-diff)[open]').count() === 0, `w${width}: in the normal view only the edits of that result are shown, not its raw output`);
  await bash.locator('summary').first().click();
  ok((await bash.textContent()).includes('/tmp/s.txt') && (await bash.locator('.r.plus').count()) === 1 && (await bash.locator('.r.min').count()) === 1, `w${width}: it shows the changed file with + and − lines`);
  // #112
  const first = page.locator('#messages .message.action').first();
  await first.locator('summary').first().click();
  await first.getByRole('button', { name: /Comment on lines/ }).click();
  await first.locator('pre.diff .r.plus').first().click();
  await first.locator('.note-form input').fill('why this?');
  await first.locator('.note-form input').press('Enter');
  const send = first.getByRole('button', { name: /Send 1 comments/ });
  ok(await send.isVisible(), `w${width}: a line comment is stored and the send button counts it`);
  await first.locator('pre.diff .r.min').first().click();
  await first.locator('.note-form input').fill('and here');
  await first.getByRole('button', { name: 'Add' }).click();
  await first.getByRole('button', { name: /Send 2 comments/ }).click();
  const text = await page.locator('#text').inputValue();
  ok(text.includes('why this?') && text.includes('and here') && text.includes('```diff\n+new\n```') && text.includes('/tmp/a.txt'), `w${width}: both comments are in ONE message in the input field`, JSON.stringify(text).slice(0, 200));
  ok(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('steward-diff-notes')).length) === 0, `w${width}: the stored notes are cleared after sending`);
  // #113
  await page.locator('#actions-button').click({ force: true });
  const item = page.locator('#action-repo-view');
  await item.waitFor({ state: 'attached', timeout: 3000 }).catch(() => {});
  ok(await item.count() === 1, `w${width}: the menu has the Git changes entry`);
  await item.click({ force: true });
  await page.waitForSelector('#repo-view .r.plus', { timeout: 3000 }).catch(() => {});
  const view = await page.locator('#repo-view').textContent();
  ok(view.includes('a.js') && view.includes('1 hidden') && view.includes('read-only'), `w${width}: the git view shows the file, hidden count and read-only`);
  ok(await page.locator('#repo-view .r.plus').count() === 1 && await page.locator('#repo-view .r.min').count() === 1 && !view.includes('index 1..2'), `w${width}: lines are colored, header lines left out`);
  ok(errors.length === 0, `w${width}: no script errors`, errors.join('; ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
