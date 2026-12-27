#!/usr/bin/env node
// Browser test of the tool view (#134-#137): call + result in one row (live stream and reloaded page give the same
// DOM), ANSI output well with 20-line cap, grouped search hits, numbered Read view and the richer diff; desktop and phone.
// requires: playwright
import './fixtures/env.mjs';
import fs from 'node:fs';
import { loadChromium, reporter, staticResponse, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const seq = Array.from({ length: 200 }, (_, i) => i + 1).join('\n');
const big = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of the file`);
const act = (id, tid, tool, input, text, dt) => ({ id, role: 'action', text, time: now - dt, details: { tool, input, machine: 'local', ...(tid ? { tool_use_id: tid } : {}) } });
const res = (id, tid, text, dt, extra = {}) => ({ id, role: 'result', text, time: now - dt, details: { ...(tid ? { tool_use_id: tid } : {}), error: false, ...extra } });
const messages = [
  { id: 'u0', role: 'user', text: 'go', time: now - 20000 },
  act('a1', 'T1', 'Read', { file_path: '/opt/x/app.js' }, 'Read app.js', 19000),
  res('r1', 'T1', '     1→const a = 1;\n     2→const b = "two";\n     3→', 18880),
  act('a2', 'T2', 'Bash', { command: 'ls --color=always /' }, 'List files', 18000),
  res('r2', 'T2', '\x1b[1;34mbin\x1b[0m\n\x1b[32mgreen\x1b[0m <b>plain</b>', 17700),
  act('a3', 'T3', 'Bash', { command: 'seq 1 200' }, 'Count', 17000),
  res('r3', 'T3', seq, 16500),
  act('a4', 'T4', 'Bash', { command: 'ls /nonexistent' }, 'Failing ls', 16000),
  res('r4', 'T4', 'ls: cannot access /nonexistent: No such file or directory', 15200, { error: true }),
  act('a5', 'T5', 'Grep', { pattern: 'needle', path: '/opt' }, 'Grep needle', 15000),
  res('r5', 'T5', '/opt/x/a.js:3:the needle here\n/opt/x/a.js:8:another needle\n/opt/x/b.js:1:needle', 14900),
  // old chat: no tool_use_id on either side, paired by order
  act('a6', null, 'Bash', { command: 'echo old' }, 'Old echo', 14000),
  res('r6', null, 'old', 13900),
  act('a7', 'T7', 'Edit', { file_path: '/opt/x/big.txt', old_string: big.join('\n'), new_string: big.map((l, i) => (i === 30 ? 'line 31 of the changed file' : l)).join('\n') }, 'Edit big.txt', 13000),
  res('r7', 'T7', 'The file has been updated', 12900),
  act('a8', 'T8', 'Bash', { command: 'sleep 99' }, 'No result yet', 500),
];
const conversation = { ...stubConversation };
const answers = (msgs) => ({
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: msgs },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] }, '/api/me': {}, '/api/window-ticket': { ticket: 'x' },
});

// A context like stubbedContext, but /api/stream delivers `live` once (then refuses), to test the live route.
async function context(browser, msgs, live, viewport) {
  const api = answers(msgs);
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(() => localStorage.setItem('steward-collapse-turns', '0')); // this test is about the rows, not the turn block (bin/test-turn-view-browser.mjs)
  let served = false;
  await ctx.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api/stream') {
      if (served || !live) return r.abort();
      served = true;
      const ev = (name, id, data) => `event: ${name}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;
      // the whole list twice: a reconnect replays events, the second copy must not add anything
      const body = ev('hello', 1, {}) + [...live, ...live].map((m, i) => ev('message', i + 2, { conversation: 'c1', message: m })).join('');
      return r.fulfill({ status: 200, contentType: 'text/event-stream', body });
    }
    if (p.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(api[p] ?? {}) });
    return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  });
  return ctx;
}

const SHOTS = 'shots';
const browser = await chromium.launch();
// Per row: what the reader sees, independent of which rows the test opened. A call without result is "waiting" live and
// after a reload alike for this comparison (the reload settles it only because the chat is idle).
const signature = () => [...document.querySelectorAll('#messages .message.action')].map((e) => [/** @type {HTMLElement} */ (e).dataset.id, /** @type {HTMLElement} */ (e).dataset.resultId || '', e.querySelector('.tool-state').className.replace(/running|stopped/, 'waiting'),
  e.querySelector('.tool-cap').textContent, e.querySelector('.tool-sum').textContent, e.querySelector('.tool-dur').textContent, [...e.querySelectorAll(':scope > details > :not(summary)')].map((c) => c.className).join('/')]);
let reloadedSignature = [];
for (const [name, viewport] of [['desktop', { width: 1000, height: 800 }], ['phone', { width: 360, height: 700 }]]) {
  const ctx = await context(browser, messages, null, viewport);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message', { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => { document.getElementById('messages').className = 'messages view-extended'; });
  const q = (sel) => page.locator(`#messages ${sel}`);
  ok(errors.length === 0, `${name}: no script or console errors`, errors.join(' | ').slice(0, 200));
  ok((await q('.message.result').count()) === 0, `${name}: no separate result rows`);
  ok((await q('.message.action').count()) === 8, `${name}: eight tool rows`, String(await q('.message.action').count()));
  const row = (id) => page.locator(`#messages .message.action[data-id="${id}"]`);
  ok(await row('a1').locator('.tool-state.ok').count() === 1 && (await row('a1').locator('.tool-sum').textContent()) === '3 lines', `${name}: Read row has ✓ and "3 lines"`, await row('a1').locator('.tool-sum').textContent());
  ok((await row('a1').locator('.tool-dur').textContent()) === '120 ms', `${name}: duration from the two timestamps`, await row('a1').locator('.tool-dur').textContent());
  ok(await row('a4').locator('.tool-state.err').count() === 1 && (await row('a4').evaluate((e) => e.classList.contains('tool-error'))), `${name}: failing Bash row is red with ✗`);
  ok(await row('a8').locator('.tool-state.stopped').count() === 1, `${name}: a call without result and an idle chat is settled, not spinning`);
  ok(await row('a6').locator('.tool-sum').textContent() === 'old', `${name}: old chat without tool_use_id pairs by order`);
  const oneLine = await row('a2').locator('summary').evaluate((s) => { const r = s.getBoundingClientRect(); return r.height < 48; });
  ok(oneLine, `${name}: the row is one line`);
  // Read view
  await row('a1').locator('summary').click();
  ok((await row('a1').locator('.read-gutter').textContent()) === '1\n2\n3' && (await row('a1').locator('.read-code').textContent()).startsWith('const a = 1;'), `${name}: Read output has real line numbers and no N→`);
  // ANSI
  await row('a2').locator('summary').click();
  ok(await row('a2').locator('.well-pre .a-fg-4.a-b').count() === 1 && !(await row('a2').locator('.well-pre').textContent()).includes('[0m'), `${name}: ANSI colours become spans, no escape codes`);
  ok(await row('a2').locator('.well-pre').evaluate((e) => { const s = e.querySelector('.a-fg-2'); return !!s && getComputedStyle(s).color !== getComputedStyle(e).color; }), `${name}: ANSI colour is applied`);
  ok(await row('a2').locator('.well-pre b').count() === 0, `${name}: markup in output stays text`);
  // cap
  await row('a3').locator('summary').click();
  const shown = async () => (await row('a3').locator('.well-pre').textContent()).split('\n').length;
  ok(await shown() === 20 && (await row('a3').locator('.show-all').textContent()) === 'Show all 200 lines', `${name}: 20 lines and "Show all 200 lines"`, `${await shown()}`);
  await row('a3').locator('.show-all').click();
  ok(await shown() === 200 && await row('a3').locator('.show-all').count() === 0, `${name}: Show all expands to 200 lines`);
  await row('a3').locator('.wrap-toggle').click();
  const wrapped = await row('a3').locator('.well-pre').evaluate((e) => !e.classList.contains('nowrap'));
  ok(wrapped === (name === 'desktop'), `${name}: wrap toggle flips the default (${name === 'phone' ? 'wrapped on a phone' : 'no wrap on desktop'})`);
  // hits
  await row('a5').locator('summary').click();
  ok(await row('a5').locator('.hit-file').count() === 2 && await row('a5').locator('mark').count() === 3 && (await row('a5').locator('.tool-sum').textContent()) === '3 hits', `${name}: Grep output grouped per file with marks`);
  ok(await row('a5').locator('button.hit-path').count() === 2, `${name}: file headers are buttons that open the viewer`);
  // diff
  await row('a7').locator('summary').click();
  const marks = await row('a7').locator('.diff mark.w').allTextContents();
  ok(marks.join('|').includes('changed'), `${name}: only the changed words are highlighted`, marks.join('|'));
  ok(await row('a7').locator('.diff .r .n').count() > 0 && (await row('a7').locator('.diff .r .n').first().isVisible()) === (name === 'desktop'), `${name}: line-number gutter ${name === 'desktop' ? 'visible' : 'hidden on a phone'}`);
  const fold = row('a7').locator('.diff button.skipped').first();
  ok(/unchanged lines/.test(await fold.textContent()), `${name}: folded context is a button`);
  const rowsBefore = await row('a7').locator('.diff .r').count();
  await fold.click();
  ok(await row('a7').locator('.diff .r').count() > rowsBefore + 10, `${name}: clicking the fold shows the hidden lines`);
  if (name === 'phone') {
    const sizes = await page.evaluate(() => [...document.querySelectorAll('#messages .well-button, #messages .show-all, #messages .diff button.skipped')].filter((e) => /** @type {HTMLElement} */ (e).offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
    ok(sizes.length > 0 && sizes.every(([w, h]) => w >= 44 && h >= 44), 'phone: new buttons are at least 44x44', JSON.stringify(sizes));
  }
  if (name === 'desktop') reloadedSignature = await page.evaluate(signature);
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/tool-view-${name}.png` });
  await ctx.close();
}
{
  // Live route: the same messages arrive over the stream, twice (a replay); the DOM must equal the reloaded one.
  const ctx = await context(browser, [messages[0]], messages.slice(1), { width: 1000, height: 800 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForFunction(() => document.querySelectorAll('#messages .message.action').length === 8, null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => { document.getElementById('messages').className = 'messages view-extended'; });
  ok(errors.length === 0, 'live: no script errors', errors.join(' | ').slice(0, 200));
  ok((await page.locator('#messages .message.action').count()) === 8 && (await page.locator('#messages .message.result').count()) === 0, 'live: eight rows, no separate results, replay adds nothing');
  const live = await page.evaluate(signature);
  ok(live.length === 8 && JSON.stringify(live) === JSON.stringify(reloadedSignature), 'live: every row equals the reloaded row (state, summary, duration, body)', JSON.stringify(live.filter((x, i) => JSON.stringify(x) !== JSON.stringify(reloadedSignature[i]))).slice(0, 400));
  await ctx.close();
}
await browser.close();
finish();
