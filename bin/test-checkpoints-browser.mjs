#!/usr/bin/env node
// Browser test for the rewind window with file checkpoints (#108), the net diff (#109) and the fork tree (#110) at 360 and 1000 px.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, routeApi, openStubChat } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const stubChat = { id: 'c1', title: 'Tree chat', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', model: 'm', model_choice: '', effort: '', tokens: 0, context: 0, cost: 0, threshold: 0 };
const routes = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Tree chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubChat, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [{ id: 5, role: 'user', text: 'Change the file', time: now - 2000, details: { uuid: 'u-5' } }] },
  '/api/conversations/c1/checkpoints': { files: [{ path: '/tmp/a.txt', allowed: true, action: 'restore' }, { path: '/tmp/b.txt', allowed: false, reason: 'Already as before.' }] },
  '/api/conversations/c1/changes/net': { from: 5, to: null, messages: 4, cost: 0.25, tokens: null, truncated: false, incomplete: true, files: [{ path: '/tmp/a.txt', before: 'one\n', after: 'two\n', beforeKnown: true, afterKnown: true, masked: false, same: false },
    { path: '/tmp/old.txt', before: null, after: 'x\n', beforeKnown: false, afterKnown: true, masked: false, expired: true, same: false }] },
  '/api/conversations/c1/fork-tree': { root: 'c1', truncated: false, nodes: [
    { id: 'c1', title: 'Tree chat', parent: null, atMessage: null, atText: null, firstPrompt: 'start here', cost: 1.5, created: now, current: true, rewinds: [{ message: 5, removed: 3, text: 'old ask', time: now }] },
    { id: 'c2', title: '↳ Tree chat', parent: 'c1', atMessage: 5, atText: 'Change the file', firstPrompt: 'start here', cost: 0.1, created: now, current: false, rewinds: [] }] },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [], limits: { checkpointDays: 30 } } },
};
const calls = [];
const browser = await chromium.launch();
for (const width of [360, 1000]) {
  const ctx = await browser.newContext({ viewport: { width, height: 700 } });
  await routeApi(ctx, calls, (req, p) => {
    const rewind = req.method() === 'POST' && p.endsWith('/rewind');
    const post = rewind && !(JSON.parse(req.postData() || '{}').test) ? { ok: true, text: 'Change the file' } : null;
    const test = rewind ? { conversation: { can: true, messages: 3 } } : null;
    return { status: 200, body: JSON.stringify(post || test || routes[p] || {}) };
  });
  const page = await ctx.newPage();
  const errors = await openStubChat(page);
  // Rewind window: the file choice, restore first, then the rewind.
  await page.locator('#messages .message.user').first().hover().catch(() => {});
  await page.getByRole('button', { name: /Rewind/ }).first().click({ force: true });
  await page.waitForSelector('#checkpoint-restore', { timeout: 3000 }).catch(() => {});
  ok(await page.locator('#checkpoint-restore').count() === 1, `w${width}: the rewind window offers to restore files`);
  ok((await page.locator('#rewind-content').textContent()).includes('/tmp/a.txt'), `w${width}: the files are listed`);
  await page.locator('#checkpoint-restore').check();
  calls.length = 0;
  await page.locator('#rewind .allow').click();
  await page.waitForTimeout(500);
  const restore = calls.findIndex(([m, u, b]) => m === 'POST' && u === '/api/conversations/c1/checkpoints/restore' && JSON.parse(b).confirm === true);
  const rewind = calls.findIndex(([m, u]) => m === 'POST' && u === '/api/conversations/c1/rewind');
  ok(restore >= 0 && rewind > restore, `w${width}: files are restored (confirmed) before the rewind`, JSON.stringify(calls.map((c) => c[1])));
  // Net diff.
  await page.getByRole('button', { name: /Rewind/ }).first().click({ force: true });
  await page.waitForSelector('#rewind-content button.change-button', { timeout: 3000 }).catch(() => {});
  await page.getByText('Net diff since here').click();
  await page.waitForSelector('#net-diff-content details', { timeout: 3000 }).catch(() => {});
  ok((await page.locator('#net-diff-content').textContent()).includes('/tmp/a.txt'), `w${width}: the net diff lists the file`);
  await page.locator('#net-diff-content summary').first().click();
  ok((await page.locator('#net-diff-content .diff').first().textContent()).includes('two'), `w${width}: the net diff shows the new line`);
  ok((await page.locator('#net-diff-content').textContent()).includes('Incomplete: the copies of some files'), `w${width}: the net diff says that it is incomplete`);
  await page.locator('#net-diff-content summary').nth(1).click();
  ok((await page.locator('#net-diff-content .diff').nth(1).textContent()).includes('cleaned up after 30 days'), `w${width}: a file without its old copy says why`);
  const nb = await page.locator('#net-diff .window-card').boundingBox();
  ok(!nb || (nb.x >= -1 && nb.x + nb.width <= width + 1), `w${width}: the net diff window stays inside the screen`, JSON.stringify(nb));
  await page.locator('#net-diff .close').click();
  await page.locator('#rewind .close').click().catch(() => {});
  // Fork tree.
  await page.click('#actions-button');
  await page.click('#action-fork-tree');
  await page.waitForSelector('#fork-tree-content .fork-node', { timeout: 3000 }).catch(() => {});
  ok(await page.locator('#fork-tree-content .fork-node').count() === 2, `w${width}: the fork tree shows both chats`);
  ok((await page.locator('#fork-tree-content').textContent()).includes('Rewound to before "old ask"'), `w${width}: the rewind is listed in the tree`);
  const tb = await page.locator('#fork-tree .window-card').boundingBox();
  ok(!tb || (tb.x >= -1 && tb.x + tb.width <= width + 1), `w${width}: the tree window stays inside the screen`, JSON.stringify(tb));
  ok(errors.length === 0, `w${width}: no script errors`, errors.join(' | ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
