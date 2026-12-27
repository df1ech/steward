#!/usr/bin/env node
// Browser test of how the UI features of #134-#159 work together on the chat page, desktop and phone:
// - one streamed turn (thinking #140, tool row with output #134/#135, work block #138, live Markdown #142, activity
//   line #147): the answer stays outside the fold, and live and after a reload the structure is the same;
// - Ctrl+F (#153) finds text in a folded work block and in a folded long message (#143) with content-visibility (#144);
// - a swipe on the permission dialog (#152) does not hold-to-confirm (#146);
// - the palette (#150) lists every registered action; palette, lightbox (#151) and big editor (#148) keep the focus
//   and give it back after Escape; new buttons are at least 44x44 on the phone; reduced motion runs no animation;
// - a chat switch closes the find bar without <mark> rests, cancels a hold and drops the "Paste original" notice;
//   an SSE reconnect restores the activity line and the work plan board (#157) without double elements.
// The page gets a fake EventSource (init script), so the test decides when each event arrives and when the
// connection breaks; everything else is the stub API of fixtures/browser.mjs with the real CSP.
// requires: playwright
import './fixtures/env.mjs';
import { listingReporter, loadChromium, stubbedContext, stubConversation } from './fixtures/browser.mjs';
import { PNG_1PX as PNG, rowMakers } from './fixtures/chat-rows.mjs';
import { parallelPlan } from './fixtures/plan-parallel.mjs';

const chromium = await loadChromium();
const { ok, finish } = listingReporter(220);
const now = Date.now();
const PAST_HOLD = 1900;
const COMMANDS = 'http://stub.test/static/js/commands.js';
const { act, res } = rowMakers(now);
const OLD = [ // old rows without any of the new fields
  { id: 'o1', role: 'user', text: 'an old question', time: now - 900000 },
  { id: 'o2', role: 'assistant', text: 'an old answer', time: now - 899000 },
];
const ANSWER = 'Here is **the answer** with code:\n\n```js\nconst a = 1;\n```\n\nDone.';
const TURN = [
  { id: 'u1', role: 'user', text: 'check the disk', time: now - 60000 },
  { id: 'th1', role: 'thinking', text: '**Checking the disk**\nlook at df first', time: now - 59000, details: { durationMs: 3000 } },
  act('a1', 'T1', 'Bash', { command: 'df -h' }, 'Disk usage', 58000), res('r1', 'T1', '\x1b[31mFull\x1b[0m /dev/sda1 97%', 57000),
  act('a2', 'T2', 'Edit', { file_path: '/tmp/x.txt', old_string: 'alpha one', new_string: 'alpha two' }, 'Edit x.txt', 56000), res('r2', 'T2', 'ok', 55900),
  { id: 'as1', role: 'assistant', text: ANSWER, time: now - 50000, details: { uuid: 'x' } },
];
const longText = Array.from({ length: 60 }, (_, i) => (i === 50 ? 'line with NEEDLEONE inside' : `line ${i + 1} of a long message`)).join('\n');
const FIND = [
  ...OLD,
  { id: 'ulong', role: 'user', text: longText, time: now - 800000 },
  { id: 'u2', role: 'user', text: 'look', time: now - 700000 },
  act('f1', 'F1', 'Bash', { command: 'grep x' }, 'Search the log', 699000), res('fr1', 'F1', 'match: NEEDLETWO here', 698000),
  { id: 'fa1', role: 'assistant', text: 'found it', time: now - 697000, details: { uuid: 'z' } },
  ...Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, role: 'assistant', text: `Filler ${i}\n\n${'paragraph text '.repeat(25)}`, time: now - 600000 + i })),
  { id: 'img', role: 'user', text: 'a screenshot', time: now - 1000, details: { attachments: [{ file: 'one.png', name: 'one.png', type: 'image/png', size: 70 }] } },
];
const request = (id) => ({ id, conversation: 'c1', tool: 'Bash', input: { command: `rm /tmp/${id}` }, machine: 'example.lan', caption: `Remove ${id}`, uncertain: false });
const conv = (id, status = 'done') => ({ id, title: `Chat ${id}`, status, created: now, updated: now, fixed: 0, archived: 0 });
function chatApi({ messages = [], status = 'done', permissions = [], c2 = [] } = {}) {
  return {
    '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['example.lan'] } },
    '/api/conversations': { conversations: [conv('c1', status), conv('c2')], archived: 0, more: false },
    '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status, activity: status === 'busy' ? 'Running df' : '', queue: [], permissions, messages },
    '/api/conversations/c2': { conversation: { ...stubConversation, id: 'c2', title: 'Chat c2' }, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: c2 },
    '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] }, '/api/me': { role: 'admin', name: 'boss' },
    '/api/window-ticket': { ticket: 'x' }, '/api/pending': { items: [] },
  };
}
// The fake EventSource: /** @type {any} */ (window).__sse.emit(name, data) sends to the open connection, /** @type {any} */ (window).__sse.drop() breaks it
// (the page reconnects by itself, with a new instance that says hello).
function fakeEventSource() {
  let seq = 1;
  const all = [];
  class FakeES {
    /** @param {string} url */
    constructor(url) {
      /** @type {Record<string, Array<(ev: MessageEvent) => void>>} */
      this.listeners = {};
      this.url = url; this.closed = false; this.onerror = null; all.push(this);
      setTimeout(() => this.fire('hello', {}), 20);
    }
    addEventListener(name, fn) { if (!this.listeners[name]) this.listeners[name] = []; this.listeners[name].push(fn); }
    removeEventListener(name, fn) { this.listeners[name] = (this.listeners[name] || []).filter((f) => f !== fn); }
    close() { this.closed = true; }
    fire(name, data) {
      if (this.closed) return;
      const ev = new MessageEvent(name, { data: JSON.stringify(data), lastEventId: String(seq++) });
      for (const fn of this.listeners[name] || []) fn(ev);
    }
  }
  const w = /** @type {any} */ (window);
  w.EventSource = FakeES;
  w.__sse = {
    emit: (name, data) => { for (const es of all) es.fire(name, data); },
    drop: () => { for (const es of all.filter((e) => !e.closed)) es.onerror?.(new Event('error')); },
    connections: () => all.length,
    open: () => all.filter((e) => !e.closed).length,
  };
}
const english = () => { try { localStorage.setItem('steward-taal', 'en'); } catch { /* no storage */ } };

const browser = await chromium.launch();
async function openPage(viewport, answers, { touch = false, path = '/#g=c1', wait = '#messages .message', reduced = false, setup = null } = {}) {
  const posts = [];
  const ctx = await stubbedContext(browser, answers, posts, viewport, touch ? { hasTouch: true, isMobile: true } : {});
  // Find in this chat asks the server: a plain substring search over the fixture rows of that chat.
  await ctx.route('**/api/search?*', (r) => {
    const u = new URL(r.request().url());
    const q = (u.searchParams.get('q') || '').toLowerCase();
    const rows = (answers[`/api/conversations/${u.searchParams.get('conversation')}`]?.messages || []).filter((m) => m.role !== 'thinking' && q && m.text.toLowerCase().includes(q));
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: rows.map((m) => ({ id: m.id, role: m.role, time: m.time })), total: rows.length, offset: 0 }) });
  });
  if (setup) await setup(ctx);
  await ctx.addInitScript(fakeEventSource);
  await ctx.addInitScript(english);
  await ctx.route('**/api/attachments/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  const page = await ctx.newPage();
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  await page.goto(`http://stub.test${path}`);
  if (wait) await page.waitForSelector(wait, { timeout: 6000 }).catch(() => {});
  await page.waitForFunction(() => /** @type {any} */ (window).__sse?.open() > 0, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
  return { ctx, page, posts, errors, emit: (name, data) => page.evaluate(([n, d]) => /** @type {any} */ (window).__sse.emit(n, d), [name, { conversation: 'c1', ...data }]) };
}
// The structure of the chat without times and timers: per top element its kind, per work block the tool rows and
// thinking titles, per message the role and text.
const shape = (page) => page.evaluate(() => /** @type {HTMLElement[]} */ ([...document.querySelectorAll('#messages > *')]).filter((e) => e.matches('.work, .message') && !e.matches('.live')).map((e) => {
  if (e.matches('.work')) {
    return {
      work: /** @type {HTMLElement[]} */ ([...e.querySelectorAll('.message.action')]).map((r) => `${r.dataset.id}:${r.querySelector('.tool-cap')?.textContent || ''}:${r.querySelector('.tool-state')?.className.replace(/\s+/g, ' ') || ''}`),
      thinking: /** @type {HTMLElement[]} */ ([...e.querySelectorAll('.message.thinking')]).map((r) => r.querySelector('summary, .think-title')?.textContent.trim() || ''),
      ansi: e.querySelectorAll('.a-fg-1').length, diff: e.querySelectorAll('.diff').length, open: /** @type {HTMLDetailsElement | null} */ (e.querySelector('.work-fold'))?.open,
    };
  }
  return { id: e.dataset.id, role: [...e.classList].filter((c) => ['user', 'assistant', 'action', 'result', 'thinking'].includes(c)).join(), text: (e.querySelector('.content')?.textContent || '').trim().slice(0, 120) };
}));
// The activity line: the meter in the status line on a desktop, the elapsed time in the short bar on a phone.
const activityShown = (page) => page.evaluate(() => [document.getElementById('activity-meter'), document.querySelector('#status-short .short-time')].some((e) => e?.checkVisibility()));
const visibleHit = (page) => page.evaluate(() => {
  const m = document.querySelector('mark.find-hit.current');
  if (!m) return 'no current hit';
  const r = m.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && m.checkVisibility() ? 'ok' : `hidden ${JSON.stringify(r)}`;
});

for (const [name, viewport] of [['desktop', { width: 1000, height: 800 }], ['phone', { width: 390, height: 800 }]]) {
  const phone = name === 'phone';
  // ---- A. one streamed turn, then the same turn after a reload
  {
    const answers = chatApi({ messages: [...OLD], status: 'busy' });
    const c = await openPage(viewport, answers);
    for (const m of TURN.slice(0, 6)) await c.emit('message', { message: m });
    await c.emit('status', { status: 'busy', activity: 'Running df', queue: [] });
    await c.page.waitForSelector('#messages .work', { timeout: 4000 }).catch(() => {});
    ok(await c.page.locator('#messages .work').count() === 1 && await c.page.locator('#messages .work .message.action').count() === 2 && await c.page.locator('#messages .message.result').count() === 0, `${name}: live: one work block with two tool rows, results inside their row`);
    ok(await c.page.locator('#messages .work .message.thinking').count() === 1, `${name}: live: the thinking line is in the block`);
    ok(await c.page.locator('#messages .work .a-fg-1').count() >= 1, `${name}: live: the ANSI colour of the output is drawn`);
    ok(await activityShown(c.page), `${name}: live: the activity line shows while busy`);
    await c.emit('delta', { text: ANSWER.slice(0, 40) });
    await c.page.waitForSelector('#messages .live strong', { timeout: 3000 }).catch(() => {}); // rendered in the next animation frame
    const liveInfo = await c.page.evaluate(() => { const l = document.querySelector('#messages .live'); return { live: !!l, strong: l?.querySelectorAll('strong').length, inWork: !!l?.closest('.work'), view: document.getElementById('messages').className }; });
    ok(liveInfo.live && liveInfo.strong === 1 && !liveInfo.inWork, `${name}: live: the streamed text is Markdown, outside the block`, JSON.stringify(liveInfo));
    await c.emit('delta', { text: ANSWER.slice(40) });
    await c.emit('message', { message: TURN[6] });
    await c.emit('status', { status: 'done', activity: '', queue: [] });
    await c.page.waitForTimeout(400);
    ok(await c.page.locator('#messages .live').count() === 0 && await c.page.locator('[data-id="as1"]').evaluate((e) => !e.closest('.work') && !e.closest('details')), `${name}: live: the answer replaced the live text, outside the fold`);
    ok(await c.page.locator('#messages .work-fold').evaluate((e) => !(/** @type {HTMLDetailsElement} */ (e)).open), `${name}: live: the block folded when the answer came`);
    const live = await shape(c.page);
    answers['/api/conversations/c1'].messages = [...OLD, ...TURN];
    answers['/api/conversations/c1'].status = 'done'; answers['/api/conversations/c1'].activity = '';
    answers['/api/conversations'].conversations[0].status = 'done';
    await c.page.evaluate(() => sessionStorage.clear()); // the fold state of the reader would differ on purpose
    await c.page.reload();
    await c.page.waitForSelector('[data-id="as1"]', { timeout: 6000 }).catch(() => {});
    await c.page.waitForTimeout(300);
    const loaded = await shape(c.page);
    ok(JSON.stringify(live) === JSON.stringify(loaded), `${name}: live and after reload: answer, work block and tool rows are the same`, `live ${JSON.stringify(live)} | reload ${JSON.stringify(loaded)}`.slice(0, 600));
    ok(loaded.some((x) => x.id === 'o1') && loaded.some((x) => x.id === 'o2'), `${name}: old rows without new fields still render`);
    ok(c.errors.length === 0, `${name}: A: no script errors`, c.errors.join(' | ').slice(0, 200));
    await c.ctx.close();
  }
  // ---- B. Ctrl+F in a folded work block and a folded long message, with content-visibility
  {
    const c = await openPage(viewport, chatApi({ messages: FIND }), { wait: '[data-id="ulong"]' });
    ok(await c.page.locator('[data-id="p5"]').evaluate((e) => getComputedStyle(e).contentVisibility) === 'auto', `${name}: content-visibility is on for old messages`);
    ok(await c.page.locator('#messages .work-fold').evaluate((e) => !e.open) && await c.page.locator('[data-id="ulong"] .content').evaluate((e) => e.classList.contains('folded')), `${name}: the block and the long message start folded`);
    await c.page.locator('#text').focus();
    await c.page.keyboard.press('Control+f');
    await c.page.waitForSelector('#find-bar:not(.hidden)', { timeout: 3000 }).catch(() => {});
    await c.page.keyboard.type('NEEDLETWO');
    await c.page.keyboard.press('Enter');
    await c.page.waitForTimeout(500);
    ok(await c.page.locator('#messages .work-fold').evaluate((e) => e.open), `${name}: a hit in the folded work block opens it`);
    ok(await visibleHit(c.page) === 'ok', `${name}: the hit in the work block is visible`, await visibleHit(c.page));
    await c.page.fill('#find-input', 'NEEDLEONE');
    await c.page.keyboard.press('Enter');
    await c.page.waitForTimeout(500);
    ok(await c.page.locator('[data-id="ulong"] .content').evaluate((e) => !e.classList.contains('folded')), `${name}: a hit in the folded long message unfolds it`);
    ok(await visibleHit(c.page) === 'ok', `${name}: the hit in the long message is visible`, await visibleHit(c.page));
    // ---- chat switch: the find bar closes without <mark> rests; the paste notice goes
    await c.page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text/plain', 'a\u200Bb');
      /** @type {HTMLElement} */ (document.getElementById('text')).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    ok(await c.page.locator('#paste-notice').isVisible(), `${name}: pasting a hidden character shows the notice`);
    if (phone) await c.page.evaluate(() => document.getElementById('sidebar').classList.add('open'));
    await c.page.locator('#conversations .conversation[data-id="c2"]').click({ timeout: 3000 }).catch(() => c.page.evaluate(() => { location.hash = '#g=c2'; }));
    await c.page.waitForFunction(() => !document.querySelector('[data-id="ulong"]'), null, { timeout: 5000 }).catch(() => {});
    await c.page.waitForTimeout(300);
    ok(await c.page.locator('#find-bar').evaluate((e) => e.classList.contains('hidden')) && await c.page.locator('mark.find-hit').count() === 0, `${name}: a chat switch closes the find bar, no <mark> rests`);
    ok(!(await c.page.locator('#paste-notice').isVisible()), `${name}: a chat switch drops the "Paste original" notice`);
    ok(c.errors.length === 0, `${name}: B: no script errors`, c.errors.join(' | ').slice(0, 200));
    await c.ctx.close();
  }
  // ---- C. permission dialog: a swipe does not hold-to-confirm; a chat switch cancels a running hold
  {
    const c = await openPage(viewport, chatApi({ messages: [...OLD], status: 'waiting', permissions: [request('p1')] }), { touch: phone, wait: '#permission:not(.hidden)' });
    const b = await c.page.locator('#allow-all').boundingBox();
    ok(!!b, `${name}: the dialog has the hold button`);
    if (phone && b) {
      const cdp = await c.ctx.newCDPSession(c.page);
      const x = b.x + b.width / 2, y = b.y + b.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      let holdingMid = false;
      for (let i = 1; i <= 10; i++) {
        await new Promise((r) => setTimeout(r, 15));
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + i * 2, y: y + i * 12, id: 1 }] });
        if (i === 4) holdingMid = await c.page.locator('#allow-all').evaluate((e) => e.classList.contains('holding'));
      }
      await new Promise((r) => setTimeout(r, PAST_HOLD)); // the finger stays down after the swipe, past the hold time
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      ok(!holdingMid, `${name}: a swipe over the hold button cancels the hold at once`);
      ok(!c.posts.some(([m, u]) => m === 'POST' && u.startsWith('/api/permission/')), `${name}: a swipe over the hold button approves nothing`, JSON.stringify(c.posts));
      ok(!(await c.page.evaluate(() => document.getElementById('sidebar').classList.contains('open'))), `${name}: a swipe on the dialog does not open the sidebar`);
    }
    // a hold that runs while the chat changes sends nothing
    await c.page.evaluate(() => { /** @type {any} */ (window).__opens = 0; document.addEventListener('steward:chat-open', () => { /** @type {any} */ (window).__opens++; }); });
    const p = await c.page.locator('#allow-all').boundingBox();
    if (p) {
      if (phone) {
        const cdp = await c.ctx.newCDPSession(c.page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x + p.width / 2, y: p.y + p.height / 2, id: 1 }] });
        await c.page.waitForTimeout(200);
        ok(await c.page.locator('#allow-all').evaluate((e) => e.classList.contains('holding')), `${name}: a touch on the hold button starts the hold`);
        await c.page.keyboard.press('Alt+ArrowDown'); // next chat; a hash change here would count as Back and deny (back.js)
        await c.page.waitForTimeout(PAST_HOLD);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await c.page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
        await c.page.mouse.down();
        await c.page.waitForTimeout(200);
        ok(await c.page.locator('#allow-all').evaluate((e) => e.classList.contains('holding')), `${name}: a press on the hold button starts the hold`);
        await c.page.keyboard.press('Alt+ArrowDown'); // next chat; a hash change here would count as Back and deny (back.js)
        await c.page.waitForTimeout(PAST_HOLD);
        await c.page.mouse.up();
      }
      ok(await c.page.locator('.holding').count() === 0 && !c.posts.some(([m, u]) => m === 'POST' && u.startsWith('/api/permission/')), `${name}: a chat switch cancels the hold, nothing approved`, JSON.stringify([await c.page.evaluate(() => [/** @type {any} */ (window).__opens, location.hash]), c.posts.filter(([, u]) => u.startsWith('/api/permission'))]));
      ok(await c.page.evaluate(() => /** @type {any} */ (window).__opens) >= 1, `${name}: the chat did switch`);
    }
    ok(c.errors.length === 0, `${name}: C: no script errors`, c.errors.join(' | ').slice(0, 200));
    await c.ctx.close();
  }
  // ---- D/E. palette lists the registry; focus stays in palette, lightbox and big editor and comes back after Escape
  {
    const c = await openPage(viewport, chatApi({ messages: FIND }), { wait: '#messages .attachments-shown img[src]' });
    await c.page.locator('#text').focus();
    await c.page.keyboard.press('Control+k');
    await c.page.waitForSelector('#palette[open] .palette-row', { timeout: 4000 }).catch(() => {});
    const titles = await c.page.locator('#palette .palette-title').allTextContents();
    const registered = await c.page.evaluate(async (url) => (await import(url)).list('chat').filter((x) => !x.skip?.()).map((x) => x.title), COMMANDS);
    const missing = registered.filter((t) => !titles.includes(t));
    ok(registered.length >= 15 && missing.length === 0, `${name}: the palette lists every registered action`, `missing: ${missing.join(', ')} (${registered.length} registered)`);
    for (let i = 0; i < 5; i++) await c.page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab');
    ok(await c.page.evaluate(() => !!document.activeElement?.closest('#palette')), `${name}: palette: Tab keeps the focus inside`);
    if (phone) {
      const small = await c.page.evaluate(() => [...document.querySelectorAll('#palette-close')].filter((e) => { const r = e.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).length);
      ok(small === 0, `${name}: palette: the close button is at least 44x44`);
    }
    await c.page.keyboard.press('Escape');
    ok(await c.page.evaluate(() => document.activeElement?.id) === 'text' && !(await c.page.locator('#palette[open]').count()), `${name}: palette: Escape closes it and gives the focus back`);
    // lightbox
    await c.page.locator('#messages .attachments-shown img').first().scrollIntoViewIfNeeded();
    await c.page.locator('#text').focus();
    const before = await c.page.evaluate(() => document.activeElement?.id);
    await c.page.locator('#messages .attachments-shown img').first().click();
    await c.page.waitForSelector('dialog.lightbox[open]', { timeout: 3000 }).catch(() => {});
    for (let i = 0; i < 6; i++) await c.page.keyboard.press('Tab');
    ok(await c.page.evaluate(() => !!document.activeElement?.closest('dialog.lightbox')), `${name}: lightbox: Tab keeps the focus inside`);
    if (phone) {
      const small = await c.page.evaluate(() => [...document.querySelectorAll('dialog.lightbox[open] button, dialog.lightbox[open] a.lightbox-button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.width < 43.5 || r.height < 43.5); }).map((e) => e.className));
      ok(small.length === 0, `${name}: lightbox: its buttons are at least 44x44`, small.join());
    }
    await c.page.keyboard.press('Escape');
    const after = await c.page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
    const onOpener = await c.page.evaluate(() => !!document.activeElement?.closest('#messages .attachments-shown'));
    ok(!(await c.page.locator('dialog.lightbox[open]').count()) && (after === before || onOpener), `${name}: lightbox: Escape closes it and gives the focus back (to the image link that opened it)`, `${before} → ${after}`);
    // big editor
    await c.page.locator('#text').focus();
    await c.page.keyboard.press('Alt+m');
    await c.page.waitForTimeout(200);
    for (let i = 0; i < 12; i++) await c.page.keyboard.press('Tab');
    ok(await c.page.evaluate(() => !!document.activeElement?.closest('#input')), `${name}: big editor: Tab keeps the focus inside`);
    if (phone) {
      const r = await c.page.locator('#big-button').boundingBox();
      ok(r && r.width >= 39.5 && r.height >= 39.5, `${name}: big editor: its button is at least 40x40 (the chosen phone tap size, sub-pixel rounding allowed)`, JSON.stringify(r));
    }
    await c.page.keyboard.press('Escape');
    ok(await c.page.evaluate(() => document.activeElement?.id) === 'text' && await c.page.locator('#big-button').getAttribute('aria-pressed') === 'false', `${name}: big editor: Escape closes it and gives the focus back to the field`);
    // the find bar buttons and the toggles of the work block and a long message
    if (phone) {
      await c.page.keyboard.press('Control+f');
      await c.page.waitForSelector('#find-bar:not(.hidden)', { timeout: 3000 }).catch(() => {});
      const small = await c.page.evaluate(() => [...document.querySelectorAll('#find-bar:not(.hidden) button, #messages .work-head, [data-id="ulong"] .fold-toggle')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.width < 43.5 || r.height < 43.5); }).map((e) => e.id || e.className));
      ok(small.length === 0, `${name}: find bar, work block and long message toggles are at least 44x44`, small.join());
    }
    ok(c.errors.length === 0, `${name}: D/E: no script errors`, c.errors.join(' | ').slice(0, 200));
    await c.ctx.close();
  }
  // ---- reduced motion: a busy turn, a running hold and an open palette run no animation
  {
    const c = await openPage(viewport, chatApi({ messages: [...OLD, ...TURN.slice(0, 3)], status: 'busy', permissions: [request('p1')] }), { reduced: true, wait: '#permission:not(.hidden)' });
    await c.emit('status', { status: 'busy', activity: 'Running df', queue: [] });
    const p = await c.page.locator('#allow-all').boundingBox();
    if (p) { await c.page.mouse.move(p.x + p.width / 2, p.y + p.height / 2); await c.page.mouse.down(); }
    await c.page.waitForTimeout(300);
    const running = await c.page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((x) => { const a = /** @type {any} */ (x); return `${a.animationName || a.transitionProperty || 'anim'}@${a.effect?.target?.id || a.effect?.target?.className || ''}`; }));
    if (p) await c.page.mouse.up();
    ok(running.length === 0, `${name}: reduced motion: no running animation (busy work block, hold, activity line)`, running.join(', '));
    await c.ctx.close();
  }
  // ---- F. SSE reconnect: activity line and work block come back once
  {
    const answers = chatApi({ messages: [...OLD, ...TURN.slice(0, 6)], status: 'busy' });
    const c = await openPage(viewport, answers);
    await c.emit('status', { status: 'busy', activity: 'Running df', queue: [] });
    await c.page.waitForTimeout(200);
    const first = await c.page.evaluate(() => /** @type {any} */ (window).__sse.connections());
    await c.page.evaluate(() => /** @type {any} */ (window).__sse.drop());
    await c.page.waitForFunction((n) => /** @type {any} */ (window).__sse.connections() > n && /** @type {any} */ (window).__sse.open() > 0, first, { timeout: 8000 }).catch(() => {});
    await c.page.waitForTimeout(800); // hello after the reconnect reloads the chat
    for (const m of TURN.slice(0, 6)) await c.emit('message', { message: m }); // a replay of what was already shown
    await c.emit('status', { status: 'busy', activity: 'Running df', queue: [] });
    await c.page.waitForTimeout(300);
    const ids = await c.page.evaluate(() => /** @type {HTMLElement[]} */ ([...document.querySelectorAll('#messages [data-id]')]).map((e) => e.dataset.id));
    const doubles = ids.filter((x, i) => ids.indexOf(x) !== i);
    ok(await c.page.evaluate(() => /** @type {any} */ (window).__sse.connections()) > first, `${name}: reconnect: the page opened a new stream`);
    ok(doubles.length === 0 && await c.page.locator('#messages .work').count() === 1, `${name}: reconnect: no double messages or work blocks`, doubles.join());
    ok(await c.page.locator('#activity-meter').count() === 1 && await c.page.locator('#status-short .short-time').count() <= 1 && await activityShown(c.page), `${name}: reconnect: one activity line, visible`);
    ok(c.errors.length === 0, `${name}: F: no script errors`, c.errors.join(' | ').slice(0, 200));
    await c.ctx.close();
  }
  // ---- F2. work plan board over a reconnect
  {
    let stage = 1;
    const answers = { '/api/settings': chatApi()['/api/settings'], '/api/pending': { items: [] }, '/api/window-ticket': { ticket: 'x' } };
    const plans = (ctx) => ctx.route('**/api/workplan-panel**', (r) => {
      const p = new URL(r.request().url()).pathname;
      const body = p === '/api/workplan-panel' ? { plans: [{ name: 'plan-par.md', title: 'Parallel fixture', changed: now, points: 4, ready: 1, readyNumbers: [1], status: 'busy', runStatus: 'running', started: now }] } : parallelPlan(stage);
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    const c = await openPage(viewport, answers, { path: '/workplans.html#plan-par.md', wait: '#board-toggle', setup: plans });
    await c.page.click('#board-toggle');
    await c.page.waitForSelector('#board .wp-card', { timeout: 5000 }).catch(() => {});
    const cards = () => c.page.evaluate(() => [...document.querySelectorAll('#board .wp-card b')].map((e) => e.textContent));
    const before = await cards();
    await c.page.waitForFunction(() => /** @type {any} */ (window).__sse?.open() > 0, null, { timeout: 5000 }).catch(() => {});
    await c.page.evaluate(() => /** @type {any} */ (window).__sse.drop());
    stage = 2;
    await c.page.waitForFunction(() => /** @type {any} */ (window).__sse.open() > 0, null, { timeout: 8000 }).catch(() => {});
    await c.page.evaluate(() => /** @type {any} */ (window).__sse.emit('workplan', {}));
    await c.page.waitForFunction(() => document.querySelectorAll('#board .wp-col.done .wp-card').length === 2, null, { timeout: 8000 }).catch(() => {});
    const after = await cards();
    ok(await c.page.locator('#board .wp-col').count() === 4, `${name}: board: four columns after the reconnect`);
    ok(after.length === before.length && new Set(after).size === after.length && await c.page.locator('#board .wp-col.done .wp-card').count() === 2, `${name}: board: refreshed after the reconnect, every card once`, `${before} → ${after}`);
    ok(c.errors.length === 0, `${name}: F2: no script errors`, c.errors.join(' | ').slice(0, 200));
    await c.ctx.close();
  }
}
await browser.close();
finish();
