#!/usr/bin/env node
// Browser test for the touch gestures and the image lightbox on the chat page, with real touch input (CDP touch events):
// edge swipe drags the sidebar (short = snaps back, long = opens, left = closes, the outer 16 px are left to the system,
// wide code still scrolls sideways), a drag down on the grip closes a dialog, a swipe on the permission dialog does
// nothing, and the lightbox opens on a tap, zooms by wheel and pinch, swipes to the next image and closes on Esc/Back.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import zlib from 'node:zlib';
import { loadChromium, reporter, stubbedContext, stubConversation, watchProblems } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const rep = reporter();
const failed = [];
const ok = (c, name, extra) => { if (!c) failed.push(`${name} — ${extra ?? ""}`); rep.ok(c, name, extra); };
const finish = () => { if (failed.length) console.log(`FAILED: ${failed.join(' | ')}`); rep.finish(); }; // the runner shows only the last lines
const now = Date.now();
// A solid 240x160 PNG made on the spot (large enough to tap and zoom, a few hundred bytes).
const png = (w, h) => {
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([len, b, crc]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x70)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
};
const PNG = png(240, 160);
const longLine = `const wide = "${'x'.repeat(300)}";`;
const attach = (n) => ({ file: `${n}.png`, name: `${n}.png`, type: 'image/png', size: 70 });
const conversation = (permissions) => ({
  conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions,
  messages: [
    { id: 'm0', role: 'user', text: 'Old message without the new fields', time: now - 4000 },
    { id: 'm1', role: 'assistant', text: `Code:\n\n\`\`\`js\n${longLine}\n\`\`\``, time: now - 3000, model: 'claude-sonnet-5-6' },
    { id: 'm2', role: 'user', text: 'Two screenshots', time: now - 2000, details: { attachments: [attach('one'), attach('two')] } },
  ],
});
const api = (permissions) => ({
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': conversation(permissions),
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] },
});
const PERMISSION = [{ id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'ls /tmp' }, machine: 'example.lan', caption: 'List files', uncertain: false }];

// A touch stroke through CDP, in `steps` moves of `gap` ms.
async function swipe(cdp, [x0, y0], [x1, y1], steps = 10, gap = 12) {
  const at = (i) => ({ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at(0), id: 1 }] });
  for (let i = 1; i <= steps; i++) { await new Promise((r) => setTimeout(r, gap)); await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...at(i), id: 1 }] }); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function pinch(cdp, [cx, cy], from, to, steps = 8) {
  const pts = (d) => [{ x: cx - d / 2, y: cy, id: 1 }, { x: cx + d / 2, y: cy, id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
  for (let i = 1; i <= steps; i++) { await new Promise((r) => setTimeout(r, 12)); await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + ((to - from) * i) / steps) }); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// A step that cannot run is a failure with a short message (the long Playwright call log would push the results away).
process.on('uncaughtException', (e) => { console.log(`FAIL fatal — ${String(e.message).split('\n')[0].slice(0, 200)}`); process.exit(1); });
const browser = await chromium.launch();
async function open(width, permissions, touch = true) {
  const posts = [];
  const ctx = await stubbedContext(browser, api(permissions), posts, { width, height: 800 }, { hasTouch: touch, isMobile: false });
  await ctx.route('**/api/attachments/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  const page = await ctx.newPage();
  page.setDefaultTimeout(4000);
  const problems = watchProblems(page);
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .attachments-shown img[src]', { timeout: 5000 });
  await page.evaluate(() => document.querySelector('.connection')?.classList.add('hidden'));
  const cdp = await ctx.newCDPSession(page);
  return { ctx, page, cdp, posts, problems };
}
const transform = (page, sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).transform, sel);
const opened = (page) => page.evaluate(() => document.getElementById('sidebar').classList.contains('open'));

// ---------- phone ----------
{
  const { ctx, page, cdp, posts, problems } = await open(390, PERMISSION);
  await page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 });
  ok(await page.evaluate(() => !document.querySelector('#permission .sheet-grip')), 'phone: the permission dialog has no grip');
  // A swipe over the permission dialog does nothing: not the sidebar, not a close, no answer.
  const card = await page.locator('#permission .window-card').boundingBox();
  await swipe(cdp, [card.x + 30, card.y + 30], [card.x + 30, card.y + card.height + 200]);
  await swipe(cdp, [30, 400], [300, 400]);
  await swipe(cdp, [card.x + 100, card.y + 20], [card.x + 100, 790]);
  ok(await page.locator('#permission').isVisible() && !(await opened(page)) && !posts.some(([, u]) => u.startsWith('/api/permission')) && (await transform(page, '#permission .window-card')) === 'none', 'phone: swipes on the permission dialog do nothing', JSON.stringify([posts, await opened(page), await transform(page, '#permission .window-card'), await page.locator('#permission').isVisible()]));
  await page.evaluate(() => document.getElementById('permission').classList.add('hidden')); // out of the way for the rest
  ok(problems.length === 0, 'phone: no script or CSP errors', problems.join(' | ').slice(0, 200));
  await ctx.close();
}
{
  const { ctx, page, cdp, problems } = await open(390, []);
  // Sidebar: the outer 16 px belong to the system.
  await swipe(cdp, [6, 400], [300, 400]);
  ok(!(await opened(page)), 'phone: a stroke that starts in the outer 16 px does not open the sidebar');
  // It follows the finger.
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 30, y: 400, id: 1 }] });
  for (let i = 1; i <= 6; i++) { await new Promise((r) => setTimeout(r, 15)); await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 30 + i * 12, y: 400, id: 1 }] }); }
  const during = await page.evaluate(() => { const r = document.getElementById('sidebar').getBoundingClientRect(); return { right: Math.round(r.right), w: Math.round(r.width) }; });
  ok(during.right > 20 && during.right < during.w, 'phone: the sidebar follows the finger', JSON.stringify(during));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(700);
  ok(!(await opened(page)) && (await page.evaluate(() => document.getElementById('sidebar').getBoundingClientRect().right)) <= 0, 'phone: a short swipe snaps back');
  await swipe(cdp, [30, 400], [300, 400], 6, 25); // slow and long: past 35 %
  await page.waitForTimeout(700);
  ok(await opened(page), 'phone: a long swipe from the edge opens the sidebar');
  await swipe(cdp, [250, 400], [20, 400], 4, 6); // a fling to the left
  await page.waitForTimeout(700);
  ok(!(await opened(page)), 'phone: a swipe to the left closes it');
  // Wide code keeps scrolling sideways and does not open the sidebar.
  await page.locator('#messages pre').first().scrollIntoViewIfNeeded();
  const pre = await page.locator('#messages pre').first().boundingBox();
  const sx = Math.max(pre.x + 4, 20); // on the padding of the block, left of the scrolling code
  ok(sx <= 44 && pre.y > 0 && pre.y < 780 && (await page.evaluate(() => { const e = document.querySelector('#messages pre code'); return e.scrollWidth > e.clientWidth; })), 'phone: precondition, the code block scrolls sideways and reaches the edge zone', JSON.stringify(pre));
  await swipe(cdp, [sx, pre.y + 10], [sx + 250, pre.y + 10], 8, 15);
  await page.waitForTimeout(500);
  ok(!(await opened(page)), 'phone: a stroke over wide code does not open the sidebar', JSON.stringify(await page.evaluate((p) => { const e = document.elementFromPoint(p[0], p[1]); const pr = document.querySelector('#messages pre'); return { tag: e?.tagName, sw: pr.scrollWidth, cw: pr.clientWidth, ox: getComputedStyle(pr).overflowX, sl: pr.scrollLeft, sbx: Math.round(document.getElementById('sidebar').getBoundingClientRect().right) }; }, [sx, pre.y + 10])));
  // A dialog closes on a drag down on its grip; a short drag only snaps back.
  await page.evaluate(() => document.getElementById('context-card').classList.remove('hidden'));
  await page.waitForTimeout(800); // the card animates in (scale)
  const grip = await page.locator('#context-card .sheet-grip').boundingBox();
  ok(grip && grip.height >= 44, 'phone: the dialog has a grip of at least 44 px', JSON.stringify(grip));
  await swipe(cdp, [grip.x + grip.width / 2, grip.y + 20], [grip.x + grip.width / 2, grip.y + 30], 5, 40);
  await page.waitForTimeout(700);
  ok(await page.locator('#context-card').isVisible() && (await transform(page, '#context-card .window-card')) === 'none', 'phone: a short drag on the grip snaps back');
  await swipe(cdp, [grip.x + grip.width / 2, grip.y + 20], [grip.x + grip.width / 2, 780], 8, 20);
  await page.waitForTimeout(700);
  ok(!(await page.locator('#context-card').isVisible()), 'phone: a drag down on the grip closes the dialog');
  ok(problems.length === 0, 'phone: no script or CSP errors (gestures)', problems.join(' | ').slice(0, 200));
  await ctx.close();
}
// ---------- lightbox on the phone ----------
{
  const { ctx, page, cdp, problems } = await open(390, []);
  await page.waitForFunction(() => [...document.querySelectorAll('#messages img')].every((i) => { const m = /** @type {HTMLImageElement} */ (i); return m.complete && m.naturalWidth; }));
  await page.locator('#messages .attachments-shown img').first().tap();
  await page.waitForSelector('dialog.lightbox[open]');
  const info = () => page.evaluate(() => ({ count: document.querySelector('.lightbox-count').textContent, tf: /** @type {HTMLElement} */ (document.querySelector('.lightbox-image')).style.transform, src: /** @type {HTMLImageElement} */ (document.querySelector('.lightbox-image')).src.slice(0, 5), focus: document.activeElement.className }));
  let s = await info();
  ok(s.count === '1 / 2' && s.src === 'blob:', 'lightbox: a tap opens the first of two images', JSON.stringify(s));
  const sizes = await page.evaluate(() => [...document.querySelectorAll('dialog.lightbox button, dialog.lightbox a')].map((b) => { const r = b.getBoundingClientRect(); return [b.className, Math.round(r.width), Math.round(r.height)]; }));
  ok(sizes.length >= 4 && sizes.every(([, w, h]) => w >= 44 && h >= 44), 'lightbox: the buttons are at least 44x44 px', JSON.stringify(sizes));
  await pinch(cdp, [195, 400], 60, 200);
  s = await info();
  const scale = Number(/scale\(([\d.]+)\)/.exec(s.tf)?.[1]);
  ok(scale > 2, 'lightbox: pinch zooms in', s.tf);
  await page.keyboard.press('0'); // reset
  s = await info();
  ok(/scale\(1\)/.test(s.tf), 'lightbox: 0 resets the zoom', s.tf);
  await swipe(cdp, [320, 400], [60, 400], 6, 12);
  s = await info();
  ok(s.count === '2 / 2', 'lightbox: a swipe left shows the second image', s.count);
  await page.keyboard.press('ArrowLeft');
  ok((await info()).count === '1 / 2', 'lightbox: the arrow keys step through the images');
  // double tap zooms, again fits
  await page.touchscreen.tap(195, 400); await page.touchscreen.tap(195, 400);
  ok(/scale\(2\.5\)/.test((await info()).tf), 'lightbox: a double tap zooms', (await info()).tf);
  await page.touchscreen.tap(195, 400); await page.touchscreen.tap(195, 400);
  ok(/scale\(1\)/.test((await info()).tf), 'lightbox: a second double tap fits again');
  await page.keyboard.press('Escape');
  // Back closes it too (the guard entry of the chat page turns it into Escape)
  await page.locator('#messages .attachments-shown img').nth(1).tap();
  await page.waitForSelector('dialog.lightbox[open]');
  ok((await info()).count === '2 / 2', 'lightbox: the tapped image opens, not the first');
  await page.goBack();
  await page.waitForTimeout(300);
  ok(!(await page.locator('dialog.lightbox[open]').count()) && page.url().includes('#g=c1'), 'lightbox: Back closes it and stays in the chat', page.url());
  await page.locator('#messages .attachments-shown img').first().tap();
  await page.waitForSelector('dialog.lightbox[open]');
  await page.keyboard.press('Escape');
  ok(!(await page.locator('dialog.lightbox[open]').count()), 'lightbox: Esc closes it');
  ok(await page.evaluate(() => !!document.activeElement.closest('.attachments-shown')), 'lightbox: focus returns to the image link');

  await page.locator('#messages .attachments-shown img').first().tap();
  await page.waitForSelector('dialog.lightbox[open]');
  const scrolled = await page.evaluate(() => document.getElementById('messages').scrollTop);
  await swipe(cdp, [195, 300], [195, 600], 6, 12);
  await page.waitForTimeout(150);
  ok(!(await page.locator('dialog.lightbox[open]').count()), 'lightbox: a swipe down closes it');
  ok((await page.evaluate(() => document.getElementById('messages').scrollTop)) === scrolled, 'lightbox: the chat keeps its scroll position');
  await page.waitForTimeout(700); // a tap right after a fling is taken by Chrome to stop the fling
  ok(problems.length === 0, 'lightbox: no script or CSP errors', problems.join(' | ').slice(0, 200));
  await ctx.close();
}
// ---------- desktop: wheel zoom, keys, no gestures ----------
{
  const { ctx, page, problems } = await open(1000, [], false);
  await page.waitForFunction(() => [...document.querySelectorAll('#messages img')].every((i) => { const m = /** @type {HTMLImageElement} */ (i); return m.complete && m.naturalWidth; }));
  ok(await page.evaluate(() => !document.querySelector('.sheet-grip') || getComputedStyle(document.querySelector('.sheet-grip')).display === 'none'), 'desktop: the grips stay hidden');
  await page.locator('#messages .attachments-shown img').first().click();
  await page.waitForSelector('dialog.lightbox[open]');
  const tf = () => page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.lightbox-image')).style.transform);
  await page.mouse.move(500, 400); await page.mouse.wheel(0, -300);
  await page.waitForTimeout(100);
  ok(Number(/scale\(([\d.]+)\)/.exec(await tf())?.[1]) > 1, 'desktop: the wheel zooms', await tf());
  await page.keyboard.press('-'); await page.keyboard.press('-'); await page.keyboard.press('-'); await page.keyboard.press('-');
  ok(/scale\(1\)/.test(await tf()), 'desktop: - zooms back out to the fit');
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  ok(await page.evaluate(() => !!document.activeElement.closest('dialog.lightbox')), 'desktop: Tab keeps the focus inside the lightbox');
  ok(await page.evaluate(() => !!document.querySelector('.lightbox-bar a.lightbox-button[href^="blob:"][target=_blank]')), 'desktop: "Open original" is a link to the image');
  await page.keyboard.press('Escape');
  ok(!(await page.locator('dialog.lightbox[open]').count()), 'desktop: Esc closes it');
  ok(problems.length === 0, 'desktop: no script or CSP errors', problems.join(' | ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
