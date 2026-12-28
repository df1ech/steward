#!/usr/bin/env node
// Both themes (#864) over all new parts of #134-#159 (tool rows, ANSI output, diff, work block, code with highlight.js,
// find bar, palette, lightbox, limit meters, work plan board), desktop and phone: every visible text has a contrast
// ratio of at least 4.5 to 1 (WCAG AA). The background of a text is that of the first ancestor with an opaque background, with the
// translucent backgrounds above it (marks, tints) composited by their alpha; opacity of the element itself counts too.
// Disabled controls are left out (WCAG exempts inactive parts).
// requires: playwright
import './fixtures/env.mjs';
import { listingReporter, loadChromium, stubbedContext, stubConversation, shotPath } from './fixtures/browser.mjs';
import { PNG_1PX as PNG, rowMakers } from './fixtures/chat-rows.mjs';
import { parallelPlan } from './fixtures/plan-parallel.mjs';
import { iconContrast, lowContrast } from './fixtures/contrast.mjs';

const chromium = await loadChromium();
const { ok, finish } = listingReporter();
const now = Date.now();
const H = 3600e3;
const ANSI = Array.from({ length: 16 }, (_, i) => `\x1b[${i < 8 ? 30 + i : 90 + i - 8}mcolour ${i}\x1b[0m`).join('\n');
const { act, res } = rowMakers(now);
const messages = [
  { id: 'o1', role: 'user', text: 'an old question', time: now - 90000 },
  { id: 'u1', role: 'user', text: 'check the disk', time: now - 60000 },
  { id: 'th1', role: 'thinking', text: '**Checking the disk**\nlook at df first', time: now - 59000, details: { durationMs: 3000 } },
  act('a1', 'T1', 'Bash', { command: 'printf colours' }, 'Print colours', 58000), res('r1', 'T1', ANSI, 57000),
  act('a2', 'T2', 'Edit', { file_path: '/tmp/x.txt', old_string: 'alpha one\nbeta', new_string: 'alpha two\nbeta' }, 'Edit x.txt', 56000), res('r2', 'T2', 'ok', 55900),
  act('a3', 'T3', 'Bash', { command: 'false' }, 'Failing step', 55000), res('r3', 'T3', 'exit 1', 54900, true),
  { id: 'as1', role: 'assistant', text: 'Result with code:\n\n```js\n// a comment\nconst a = "string" + 42; function f() { return true; }\n```\n\nDone, see `x.txt`.', time: now - 50000, details: { uuid: 'x', turn: { durationMs: 18000, outTokens: 1200, cost: 0.03 } } },
  { id: 'as2', role: 'assistant', model: 'claude-haiku-5-5', text: '> [!CAUTION]\n> careful\n\n> [!IMPORTANT]\n> read this\n\n```bash\nls\n```', time: now - 40000, details: { uuid: 'y' } },
  { id: 'file', role: 'system', text: 'file', time: now - 30000, details: { offeredFile: { name: 'report.tar', file: '1-1-report.tar', size: 12345, sha256: 'a'.repeat(64), conversation: 'c1' } } },
  { id: 'img', role: 'user', text: 'a screenshot', time: now - 1000, details: { attachments: [{ file: 'one.png', name: 'one.png', type: 'image/png', size: 70 }] } },
];
const WAITING = {
  'permission window': { id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'rm -rf /srv/data', description: 'Show free disk space' }, machine: 'example.lan', caption: 'x', uncertain: false, prefix: 'rm', fallback: { text: 'copy' } },
  'plan window': { id: 'p2', conversation: 'c1', tool: 'ExitPlanMode', input: {}, machine: 'example.lan', caption: 'Plan', plan: '# Step 1\nRestart x' },
  'question card': { id: 'p3', conversation: 'c1', tool: 'AskUserQuestion', input: {}, machine: 'example.lan', caption: 'Question', questions: [{ question: 'Which host?', header: 'Host', options: [{ label: 'one', description: 'the first' }, { label: 'two' }] }] },
};
const api = {
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
  '/api/usage': { limits: { unifiedWindows: { five_hour: { utilization: 0.7, resetsAt: Math.round((now + 2.5 * H) / 1000) }, seven_day: { utilization: 0.95, resetsAt: Math.round((now + 6 * 24 * H) / 1000) } } } },
  '/api/commands': [{ name: 'compact', description: 'Summarise the chat' }, { name: 'handoff', description: 'Fresh chat' }], '/api/me': { role: 'admin', name: 'boss' }, '/api/window-ticket': { ticket: 'x' }, '/api/pending': { items: [] },
};

const browser = await chromium.launch();
let theme = 'light';
async function context(viewport, extra = null) {
  const ctx = await stubbedContext(browser, api, [], viewport);
  await ctx.addInitScript((look) => { try { localStorage.setItem('steward-theme', look); localStorage.setItem('steward-taal', 'en'); } catch { /* no storage */ } }, theme);
  await ctx.route('**/api/attachments/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  await ctx.route('**/api/search?*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [{ id: 'r1', role: 'result', time: now }], total: 1, offset: 0 }) }));
  if (extra) await extra(ctx);
  return ctx;
}
const check = async (page, label, roots, min) => {
  const r = await page.evaluate(lowContrast, roots);
  ok(r.checked >= min, `${label}: texts found to check`, `${r.checked} < ${min}`);
  ok(r.low.length === 0, `${label}: every text has contrast >= 4.5:1`, r.low.join(' | '));
};

/** @type {[string, { width: number, height: number }][]} */
const VIEWS = [['desktop', { width: 1000, height: 900 }], ['phone', { width: 390, height: 800 }]];
for (const [look, [size, viewport]] of ['light', 'dark'].flatMap((x) => VIEWS.map((v) => /** @type {[string, typeof v]} */ ([x, v])))) {
  theme = look;
  const name = `${look} ${size}`;
  const ctx = await context(viewport);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .work', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(300);
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === look, `${name}: the ${look} theme is on`);
  // Everything of the turn open: work block, tool rows (ANSI, diff), the thinking line
  await page.evaluate(() => { for (const d of /** @type {NodeListOf<HTMLDetailsElement>} */ (document.querySelectorAll('#messages details'))) d.open = true; });
  await page.waitForTimeout(200);
  ok(await page.locator('#messages .a-fg-9').count() === 1 && await page.locator('#messages .diff').count() >= 1 && await page.locator('#messages pre code .hljs-keyword, #messages pre code.hljs .hljs-keyword').count() >= 1, `${name}: ANSI colours, a diff and highlighted code are drawn`);
  await check(page, `${name}: chat (work block, tool rows, ANSI, diff, code, footer)`, ['#messages .work', '#messages .message.assistant', '#messages .message.offered', '#messages .work-fail'], 20);
  await check(page, `${name}: limit meters`, ['#usage', '#limits', '#status-short'], 1);
  // the command list, with a chosen row
  await page.locator('#text').fill('/');
  await page.waitForSelector('#slash:not(.hidden) .slash-item', { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(600);
  if (await page.locator('#slash:not(.hidden) .slash-item').count()) await check(page, `${name}: command list`, ['#slash'], 2);
  await page.locator('#text').fill('');
  // find bar with a hit
  await page.locator('#text').focus();
  await page.keyboard.press('Control+f');
  await page.waitForSelector('#find-bar:not(.hidden)', { timeout: 3000 }).catch(() => {});
  await page.keyboard.type('colour');
  await page.keyboard.press('Enter');
  await page.waitForSelector('mark.find-hit', { timeout: 3000 }).catch(() => {});
  ok(await page.locator('mark.find-hit').count() >= 1, `${name}: the find bar marked a hit`);
  await check(page, `${name}: find bar and hits`, ['#find-bar', '#messages mark.find-hit'], 2);
  await page.keyboard.press('Escape');
  // palette
  await page.locator('#text').focus();
  await page.keyboard.press('Control+k');
  await page.waitForSelector('#palette[open] .palette-row', { timeout: 4000 }).catch(() => {});
  await page.keyboard.press('ArrowDown'); // an active row too
  await check(page, `${name}: palette`, ['#palette'], 5);
  await page.keyboard.press('Escape');
  // lightbox
  await page.locator('#messages .attachments-shown img').first().click({ timeout: 3000 }).catch(() => {});
  await page.waitForSelector('dialog.lightbox[open]', { timeout: 3000 }).catch(() => {});
  await check(page, `${name}: lightbox`, ['dialog.lightbox[open]'], 1);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: shotPath(`contrast-${name.replace(' ', '-')}.png`) }).catch(() => {});
  // what waits for an answer: a permission, a plan and a question of Claude, plus the icon of the large editor (#345)
  for (const [what, request] of Object.entries(WAITING)) {
    await page.evaluate(async ({ r, modules }) => {
      const [{ st }, { showPermission }] = await Promise.all(modules.map((m) => import(m)));
      st.permissions = [r]; showPermission();
    }, { r: request, modules: ['/static/js/chat-core.js', '/static/js/chat-permission.js'] });
    await page.waitForTimeout(700); // past the moment in which the buttons are still off (those are exempt)
    await check(page, `${name}: ${what}`, ['#permission:not(.hidden) .window-card', '#ask-card:not(.hidden) .window-card'], 5);
    await page.screenshot({ path: shotPath(`contrast-${name.replace(' ', '-')}-${what.replace(/ /g, '-')}.png`) }).catch(() => {});
    // the question card: every answer option stays readable under the mouse (#733)
    if (what === 'question card' && size === 'desktop') {
      const options = page.locator('.ask-option');
      ok(await options.count() >= 2, `${name}: answer options to hover`);
      for (let i = 0; i < await options.count(); i++) {
        await options.nth(i).hover();
        await page.waitForTimeout(250);
        await check(page, `${name}: answer option ${i + 1} under the mouse`, ['.ask-option:hover'], 1);
      }
    }
  }
  const icon = await page.evaluate(iconContrast, '#big-button');
  ok(icon >= 3, `${name}: the icon of the large editor has contrast >= 3:1`, String(icon));
  ok(errors.length === 0, `${name}: no script errors (chat)`, errors.join(' | ').slice(0, 200));
  await ctx.close();
  // work plan board
  const bctx = await context(viewport, (c) => c.route('**/api/workplan-panel**', (r) => {
    const p = new URL(r.request().url()).pathname;
    const body = p === '/api/workplan-panel' ? { plans: [{ name: 'plan-par.md', title: 'Parallel fixture', changed: now, points: 4, ready: 1, readyNumbers: [1], status: 'busy', runStatus: 'running', started: now }] } : parallelPlan(1);
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  }));
  const bp = await bctx.newPage();
  await bp.goto('http://stub.test/workplans.html#plan-par.md');
  await bp.waitForSelector('#board-toggle', { timeout: 5000 }).catch(() => {});
  await bp.click('#board-toggle').catch(() => {});
  await bp.waitForSelector('#board .wp-card', { timeout: 5000 }).catch(() => {});
  await check(bp, `${name}: work plan board and step bar`, ['#board', '#board-toggle'], 4);
  await bctx.close();
}
await browser.close();
finish();
