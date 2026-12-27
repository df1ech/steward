#!/usr/bin/env node
// Browser test for the permission dialog: deny with a reason (#145) and hold-to-confirm (#146) on #allow-all,
// #allow-machine and #plan-execute-all, at 1000 px with a mouse and at 390 px with touch.
// - the reason goes with Deny (button or Enter in the field), capped at 500 code points in the field;
// - a short click/tap, Enter, Space, a synthetic click or synthetic PointerEvents never approve;
// - a 1.5 s hold approves; moving, leaving, scrolling, blur and a hidden tab cancel it;
// - a hold started on request p1 sends nothing when p2 replaces it (SSE); Deny and Allow stay one tap.
// requires: playwright
// timeout: 240
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const browser = await chromium.launch();
const { ok, finish } = reporter();
const now = Date.now();
const HOLD = 1500, PAST_HOLD = 1900, SETTLE_MS = 300;
const request = (id, extra = {}) => ({ id, conversation: 'c1', tool: 'Bash', input: { command: `rm /tmp/${id}` }, machine: 'example.lan', caption: `Remove ${id}`, uncertain: false, ...extra });
const plan = (id) => ({ id, conversation: 'c1', tool: 'ExitPlanMode', input: { plan: 'Step 1' }, machine: 'example.lan', caption: 'Plan', plan: 'Step 1' });
const api = (permissions) => ({
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'waiting', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': {
    conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'waiting', activity: '', queue: [], permissions,
    messages: [{ id: 'm1', role: 'user', text: 'Old row without new fields', time: now - 2000 }],
  },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['example.lan'] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] },
  '/api/me': { role: 'admin', name: 'boss' },
});

// A context with the stub API; /api/stream is held until release(body) so a test can push SSE events at a moment it picks.
/**
 * @param {number} width
 * @param {any[]} permissions
 * @param {{ touch?: boolean, dialogs?: string[] | null }} [opts]
 */
async function open(width, permissions, opts = {}) {
  const { touch = false, dialogs = null } = opts;
  const posts = [];
  const answers = api(permissions);
  let release = null;
  const ctx = await stubbedContext(browser, answers, posts, { width, height: 800 }, { hasTouch: touch, isMobile: touch });
  // Registered after the stub, so it wins for /api/stream (playwright tries the newest route first).
  await ctx.route('**/api/stream*', async (r) => {
    if (release === false) return r.abort(); // the one stream is used; reconnects fail quietly
    const body = await new Promise((res) => { release = res; });
    release = false;
    return r.fulfill({ status: 200, contentType: 'text/event-stream', body }).catch(() => {});
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A handler that only counts (dialogs = []) must still dismiss: that is what an unattended browser does, and a completed hold
  // must not depend on a confirm() answer (#162).
  page.on('dialog', (d) => { if (dialogs) { dialogs.push(d.message()); d.dismiss(); } else d.accept(); });
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 }).catch(() => {});
  const push = (events) => release(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''));
  return { ctx, page, posts, answers, errors, push, waitStream: async () => { for (let i = 0; i < 50 && typeof release !== 'function'; i++) await page.waitForTimeout(100); return typeof release === 'function'; } };
}
const decisions = (posts) => posts.filter(([m, u]) => m === 'POST' && u.startsWith('/api/permission/'));
const center = async (page, sel) => { await page.locator(sel).scrollIntoViewIfNeeded(); const b = await page.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, b }; };
const hint = (page) => page.locator('#hold-hint').isVisible();

// ---- deny with a reason, both viewports ----
for (const width of [1000, 390]) {
  const w = `w${width}`;
  let c = await open(width, [request('p1'), request('p2')]);
  ok(await c.page.locator('#deny-reason').isVisible(), `${w}: the reason field is shown for a normal request`);
  await c.page.fill('#deny-reason', 'use mv to /tmp/trash instead');
  await c.page.press('#deny-reason', 'Enter');
  await c.page.waitForTimeout(SETTLE_MS);
  let d = decisions(c.posts);
  ok(d.length === 1 && d[0][1] === '/api/permission/p1' && JSON.parse(d[0][2]).reason === 'use mv to /tmp/trash instead' && JSON.parse(d[0][2]).allow === false, `${w}: Enter in the field denies with the reason`, d.map((x) => x[2]).join(' | '));
  ok(await c.page.inputValue('#deny-reason') === '', `${w}: the field is empty for the next request`);
  await c.page.fill('#deny-reason', '😀'.repeat(2000));
  const kept = await c.page.evaluate(() => Array.from(/** @type {HTMLInputElement} */ (document.getElementById('deny-reason')).value).length);
  ok(kept === 500, `${w}: the field keeps at most 500 characters (no half emoji)`, String(kept));
  c.posts.length = 0;
  await c.page.click('#deny');
  await c.page.waitForTimeout(SETTLE_MS);
  d = decisions(c.posts);
  ok(d.length === 1 && Array.from(JSON.parse(d[0][2]).reason).length === 500, `${w}: Deny (one tap) sends the capped reason`);
  await c.ctx.close();
  // Old client behaviour: Deny without text sends no reason field.
  c = await open(width, [request('p1')]);
  await c.page.click('#deny');
  await c.page.waitForTimeout(SETTLE_MS);
  d = decisions(c.posts);
  ok(d.length === 1 && !('reason' in JSON.parse(d[0][2])), `${w}: Deny without text sends no reason`);
  await c.ctx.close();
  // Plan request: no reason field.
  c = await open(width, [plan('p9')]);
  ok(!(await c.page.locator('#deny-reason').isVisible()), `${w}: no reason field for a plan`);
  await c.ctx.close();
}

// ---- hold with the mouse (1000 px) ----
{
  const c = await open(1000, [request('p1')]);
  const { page, posts } = c;
  for (const sel of ['#allow-all', '#allow-machine']) {
    // short click: nothing, hint shown
    await page.click(sel);
    await page.waitForTimeout(SETTLE_MS);
    ok(decisions(posts).length === 0, `mouse ${sel}: a short click approves nothing`);
    ok(await hint(page), `mouse ${sel}: a short click shows the hold hint`);
    // keyboard: focus the button, Enter and Space do nothing
    await page.focus(sel);
    await page.keyboard.press('Enter'); await page.keyboard.press(' ');
    await page.waitForTimeout(PAST_HOLD);
    ok(decisions(posts).length === 0, `keyboard ${sel}: Enter and Space do nothing`);
    // synthetic events (not trusted): pointerdown … wait … pointerup, and a synthetic click
    await page.evaluate((s) => {
      const b = document.querySelector(s), r = b.getBoundingClientRect();
      const o = { bubbles: true, pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, clientX: r.x + 5, clientY: r.y + 5 };
      b.dispatchEvent(new PointerEvent('pointerdown', o));
      setTimeout(() => { b.dispatchEvent(new PointerEvent('pointerup', o)); b.click(); b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); }, 1700);
    }, sel);
    await page.waitForTimeout(PAST_HOLD + 200);
    ok(decisions(posts).length === 0, `synthetic ${sel}: untrusted PointerEvents and clicks approve nothing`);
    // right button: no hold
    let p = await center(page, sel);
    await page.mouse.move(p.x, p.y); await page.mouse.down({ button: 'right' }); await page.waitForTimeout(PAST_HOLD); await page.mouse.up({ button: 'right' });
    ok(decisions(posts).length === 0, `mouse ${sel}: holding the right button does nothing`);
    // cancel by moving more than 10 px (still inside the button)
    p = await center(page, sel);
    await page.mouse.move(p.x - 20, p.y); await page.mouse.down(); await page.waitForTimeout(300); await page.mouse.move(p.x + 5, p.y, { steps: 3 });
    await page.waitForTimeout(PAST_HOLD); await page.mouse.up();
    ok(decisions(posts).length === 0, `mouse ${sel}: moving > 10 px cancels`);
    // cancel by leaving the button
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(300); await page.mouse.move(p.x, p.b.y - 40);
    await page.waitForTimeout(PAST_HOLD); await page.mouse.up();
    ok(decisions(posts).length === 0, `mouse ${sel}: leaving the button cancels`);
    // cancel by scroll (on any element, captured on document), blur and a hidden tab
    for (const [what, js] of [['scroll', () => document.querySelector('#permission .window-card').dispatchEvent(new Event('scroll'))], ['blur', () => window.dispatchEvent(new Event('blur'))], ['visibilitychange', () => document.dispatchEvent(new Event('visibilitychange'))]]) {
      await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(300);
      await page.evaluate(js);
      await page.waitForTimeout(PAST_HOLD); await page.mouse.up();
      ok(decisions(posts).length === 0, `mouse ${sel}: ${what} cancels the hold`);
    }
    ok(!(await page.locator(sel).evaluate((b) => b.classList.contains('holding'))), `mouse ${sel}: no hold left running`);
  }
  // a full hold approves #allow-machine with its rule (no confirm), and only once; meanwhile the chat behind the dialog
  // follows new output, which does not move the button (#717)
  const p = await center(page, '#allow-machine');
  await page.mouse.move(p.x, p.y); await page.mouse.down();
  await page.waitForTimeout(HOLD - 600);
  ok(decisions(posts).length === 0, 'mouse: nothing is sent before 1.5 s');
  for (const sel of ['#messages', '#permission-input']) await page.evaluate((x) => document.querySelector(x).dispatchEvent(new Event('scroll')), sel);
  await page.evaluate(() => { const m = document.getElementById('messages'); m.insertAdjacentHTML('beforeend', '<div style="height:3000px"></div>'); m.scrollTop = m.scrollHeight; });
  await page.waitForTimeout(900); await page.mouse.up();
  await page.waitForTimeout(SETTLE_MS);
  const d = decisions(posts);
  ok(d.length === 1 && d[0][1] === '/api/permission/p1' && JSON.parse(d[0][2]).rule === 'machine' && JSON.parse(d[0][2]).allow === true, 'mouse: a 1.5 s hold on #allow-machine approves with the machine rule', d.map((x) => x[2]).join(' | '));
  ok(!c.errors.length, 'mouse: no script errors', c.errors.join('; '));
  await c.ctx.close();
}
// full hold on #allow-all (with the existing warning accepted) and Allow staying one tap
{
  let c = await open(1000, [request('p1')]);
  let p = await center(c.page, '#allow-all');
  await c.page.mouse.move(p.x, p.y); await c.page.mouse.down(); await c.page.waitForTimeout(PAST_HOLD); await c.page.mouse.up();
  await c.page.waitForTimeout(SETTLE_MS);
  let d = decisions(c.posts);
  ok(d.length === 1 && JSON.parse(d[0][2]).rule === 'all', 'mouse: a 1.5 s hold on #allow-all approves everything', d.map((x) => x[2]).join(' | '));
  await c.ctx.close();
  c = await open(1000, [request('p1')]);
  await c.page.click('#allow');
  await c.page.waitForTimeout(SETTLE_MS);
  d = decisions(c.posts);
  ok(d.length === 1 && JSON.parse(d[0][2]).allow === true && !JSON.parse(d[0][2]).rule, 'Allow stays one click');
  await c.ctx.close();
  // plan: #plan-execute-all needs the hold, a click does nothing
  c = await open(1000, [plan('p9')]);
  await c.page.click('#plan-execute-all');
  await c.page.waitForTimeout(SETTLE_MS);
  ok(decisions(c.posts).length === 0 && await hint(c.page), 'plan: a click on #plan-execute-all does nothing and shows the hint');
  p = await center(c.page, '#plan-execute-all');
  await c.page.mouse.move(p.x, p.y); await c.page.mouse.down(); await c.page.waitForTimeout(PAST_HOLD); await c.page.mouse.up();
  await c.page.waitForTimeout(SETTLE_MS);
  d = decisions(c.posts);
  ok(d.length === 1 && JSON.parse(d[0][2]).rule === 'run-all', 'plan: a 1.5 s hold on #plan-execute-all runs with everything allowed');
  await c.ctx.close();
}
// the timer belongs to the request: p2 replacing p1 during the hold sends nothing
for (const [label, events] of [
  ['replaced', [['permission-gone', { conversation: 'c1', id: 'p1' }], ['permission', request('p2')]]],
  ['gone', [['permission-gone', { conversation: 'c1', id: 'p1' }]]],
]) {
  const c = await open(1000, [request('p1')]);
  ok(await c.waitStream(), `${label}: the stub stream is connected`);
  const p = await center(c.page, '#allow-machine');
  await c.page.mouse.move(p.x, p.y); await c.page.mouse.down(); await c.page.waitForTimeout(500);
  c.answers['/api/conversations/c1'].permissions = label === 'replaced' ? [request('p2')] : [];
  c.push(events);
  await c.page.waitForTimeout(PAST_HOLD); await c.page.mouse.up();
  await c.page.waitForTimeout(SETTLE_MS);
  ok(decisions(c.posts).length === 0, `${label}: a hold started on p1 sends nothing after p1 is ${label}`, c.posts.map((x) => x[1]).join(' '));
  if (label === 'replaced') ok((await c.page.locator('#permission-input').textContent()).includes('/tmp/p2'), 'replaced: the dialog shows p2');
  await c.ctx.close();
}

// ---- touch (390 px): CDP touch events give trusted pointer events of type touch ----
{
  const c = await open(390, [request('p1')], { touch: true });
  const { page, posts } = c;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  for (const sel of ['#allow-all', '#allow-machine', '#deny-reason']) {
    // Layout size, not boundingBox: the card opens with a scale(.97) transition, which would shrink the box meanwhile.
    const b = await page.locator(sel).evaluate((el) => ({ width: /** @type {HTMLElement} */ (el).offsetWidth, height: /** @type {HTMLElement} */ (el).offsetHeight }));
    ok(b.height >= 44 && b.width >= 44, `touch: ${sel} is at least 44×44 px on the phone`, `${Math.round(b.width)}×${Math.round(b.height)}`);
  }
  await page.waitForTimeout(SETTLE_MS);
  const field = await page.locator('#deny-reason').boundingBox(), card = await page.locator('#permission .window-card').boundingBox();
  ok(field.width >= card.width - 60, 'touch: the reason field is full width on the phone', `${Math.round(field.width)} of ${Math.round(card.width)}`);
  const css = await page.locator('#allow-all').evaluate((b) => { const s = getComputedStyle(b); return [s.userSelect || s.webkitUserSelect, s.getPropertyValue('-webkit-touch-callout')]; });
  ok(css[0] === 'none', 'touch: no text selection on the hold buttons', css.join(','));
  const menu = await page.locator('#allow-all').evaluate((b) => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); b.dispatchEvent(e); return e.defaultPrevented; });
  ok(menu, 'touch: a long press opens no context menu on the hold buttons');
  // tap: nothing, hint
  let p = await center(page, '#allow-all');
  await touch('touchStart', p.x, p.y); await page.waitForTimeout(100); await touch('touchEnd');
  await page.waitForTimeout(SETTLE_MS);
  ok(decisions(posts).length === 0 && await hint(page), 'touch: a tap on #allow-all approves nothing and shows the hint');
  // hold, then move the finger off the button: cancelled (pointer capture: no pointerleave, bounds checked in pointermove)
  p = await center(page, '#allow-machine');
  await touch('touchStart', p.x, p.y); await page.waitForTimeout(300); await touch('touchMove', p.x + 15, p.y);
  await page.waitForTimeout(PAST_HOLD); await touch('touchEnd');
  await page.waitForTimeout(SETTLE_MS);
  ok(decisions(posts).length === 0, 'touch: moving the finger > 10 px cancels the hold');
  // hold, then scroll the dialog: cancelled
  await touch('touchStart', p.x, p.y); await page.waitForTimeout(300);
  await page.evaluate(() => document.dispatchEvent(new Event('scroll')));
  await page.waitForTimeout(PAST_HOLD); await touch('touchEnd');
  await page.waitForTimeout(SETTLE_MS);
  ok(decisions(posts).length === 0, 'touch: scrolling cancels the hold');
  // full hold: approves, no text selected afterwards
  await touch('touchStart', p.x, p.y); await page.waitForTimeout(PAST_HOLD); await touch('touchEnd');
  await page.waitForTimeout(SETTLE_MS);
  const d = decisions(posts);
  ok(d.length === 1 && JSON.parse(d[0][2]).rule === 'machine', 'touch: a 1.5 s hold on #allow-machine approves', d.map((x) => x[2]).join(' | '));
  ok(!(await page.evaluate(() => String(getSelection()))), 'touch: the long press selected no text');
  ok(!c.errors.length, 'touch: no script errors', c.errors.join('; '));
  await c.ctx.close();
}

// ---- #162: a hold of 1.6 / 1.9 s always approves, even where confirm() is dismissed (an unattended browser) ----
/** @type {Array<[string, number, boolean]>} */
const variants = [['mouse', 1000, false], ['touch', 390, true]];
for (const [label, width, touch] of variants) {
  for (const [sel, rule] of [['#allow-all', 'all'], ['#allow-machine', 'machine']]) {
    for (const ms of [1600, 1900]) {
      const dialogs = [];
      const c = await open(width, [request('p1')], { touch, dialogs });
      const p = await center(c.page, sel);
      if (touch) {
        const cdp = await c.page.context().newCDPSession(c.page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] });
        await c.page.waitForTimeout(ms);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await c.page.mouse.move(p.x, p.y); await c.page.mouse.down(); await c.page.waitForTimeout(ms); await c.page.mouse.up();
      }
      await c.page.waitForTimeout(SETTLE_MS);
      const d = decisions(c.posts);
      ok(d.length === 1 && JSON.parse(d[0][2]).rule === rule, `${label} ${sel}: a ${ms} ms hold approves although confirm() is dismissed`, d.map((x) => x[2]).join(' | ') + ` dialogs=${dialogs.length}`);
      ok(dialogs.length === 0, `${label} ${sel}: the completed hold asks no second confirmation`, dialogs.join('|'));
      await c.ctx.close();
    }
  }
  // released at 1.2 s: nothing
  const c = await open(width, [request('p1')], { touch, dialogs: [] });
  const p = await center(c.page, '#allow-all');
  if (touch) {
    const cdp = await c.page.context().newCDPSession(c.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] });
    await c.page.waitForTimeout(1200);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else { await c.page.mouse.move(p.x, p.y); await c.page.mouse.down(); await c.page.waitForTimeout(1200); await c.page.mouse.up(); }
  await c.page.waitForTimeout(SETTLE_MS);
  ok(decisions(c.posts).length === 0, `${label}: releasing at 1.2 s approves nothing`);
  await c.ctx.close();
}
await browser.close();
finish();
