#!/usr/bin/env node
// Browser test for the composer and status line, at 360 and 1000 px under the real Content-Security-Policy:
// the live activity line (timer, tool, +N −M, paused while the tab is hidden, frozen at the end), the large editor
// (button, Alt+M, Esc, focus trap, sizes, Ctrl+Enter) and the removal of hidden Unicode from pasted and dropped text
// (notice, "Paste original", only the composer).
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok: ok0, finish: finish0 } = reporter();
const failed = [];
const ok = (c, n, x = '') => { if (!c) failed.push(`${n} — ${x}`); ok0(c, n, x); };
const finish = () => { for (const f of failed) console.log(`FAILED: ${f}`.slice(0, 300)); finish0(); };
const now = Date.now();
const api = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'busy', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': {
    conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'busy', activity: '', queue: [], permissions: [],
    // The second message is an old row without any of the newer fields: it renders as it always did.
    messages: [{ id: 'm1', role: 'user', text: 'Hello stub', time: now - 2000 }, { id: 'm2', role: 'assistant', text: 'Old answer', time: now - 1000, model: 'claude-sonnet-5-6' }],
  },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] },
};
const PAGE_JS = '/static/js/'; // module URLs of the page: they exist in the page, not on this disk
const cp = (...n) => String.fromCodePoint(...n);
const HIDDEN = `${cp(0xE0041, 0xE0042)}\u200B\u200B${cp(0x202E)}`; // 2 tag + 2 zero-width + 1 bidi
const browser = await chromium.launch();

async function paste(page, text, files = false) {
  await page.evaluate(({ text, files }) => {
    const dt = new DataTransfer(); dt.setData('text/plain', text);
    if (files) dt.items.add(new File(['x'], 'a.png', { type: 'image/png' }));
    /** @type {HTMLTextAreaElement} */ (document.getElementById('text')).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { text, files });
}
// Script errors and policy violations of a page, collected while the test runs.
function watchProblems(page) {
  const found = [];
  page.on('pageerror', (e) => found.push(`script: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|violates|Refused/i.test(m.text())) found.push(m.text()); });
  return found;
}
const value = (page) => page.locator('#text').inputValue();
const noticeText = (page) => page.evaluate(() => { const n = document.getElementById('paste-notice'); return n.classList.contains('hidden') ? '' : n.querySelector('span').textContent; });

for (const width of [360, 1000]) {
  const phone = width < 800;
  const w = `w${width}`;
  const posts = [];
  const ctx = await stubbedContext(browser, api, posts, { width, height: 800 });
  const page = await ctx.newPage();
  const problems = watchProblems(page);
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#activity-meter:not(.hidden)', { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => document.querySelector('.connection')?.classList.add('hidden'));

  // ---- #147 activity line
  const timeOf = () => page.evaluate((p) => (p ? document.querySelector('#status-short .short-time')?.textContent : document.querySelector('#activity-meter .am-time').textContent) || '', phone);
  const secs = (s) => { const [m, x] = s.split(':').map(Number); return m * 60 + x; };
  const t0 = await timeOf();
  ok(/^\d+:\d\d$/.test(t0), `${w}: the busy chat shows the turn time as m:ss`, t0);
  let t1 = t0;
  for (let i = 0; i < 40 && secs(t1) - secs(t0) < 2; i++) { await page.waitForTimeout(250); t1 = await timeOf(); } // polled: a loaded machine repaints late
  ok(secs(t1) - secs(t0) >= 2, `${w}: the time counts up`, `${t0} → ${t1}`);
  await page.evaluate(async (url) => {
    (await import(url)).noteAction({ role: 'action', details: { tool: 'Edit', input: { file_path: '/x', old_string: 'a\nb', new_string: 'a\nc\nd' } } });
  }, `${PAGE_JS}chat-activity.js`);
  const meter = await page.evaluate(() => ({ tool: document.querySelector('.am-tool').textContent, edits: document.querySelector('.am-edits').textContent, toolShown: getComputedStyle(document.querySelector('.am-tool')).display !== 'none' }));
  ok(meter.tool === 'Edit' && meter.edits === '+2 −1', `${w}: the tool and the edit totals appear`, JSON.stringify(meter));
  ok(meter.toolShown === !phone, `${w}: ${phone ? 'the phone shows only the time' : 'the desktop shows the tool'}`);
  // Hidden tab: no repainting; visible again: the real elapsed time is shown at once.
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); });
  const h0 = await timeOf(); await page.waitForTimeout(2300); const h1 = await timeOf();
  ok(h0 === h1, `${w}: the timer is paused while the tab is hidden`, `${h0} → ${h1}`);
  await page.evaluate(() => { Reflect.deleteProperty(document, 'hidden'); document.dispatchEvent(new Event('visibilitychange')); });
  const h2 = await timeOf();
  ok(secs(h2) >= secs(h1) + 2, `${w}: back in view it shows the real elapsed time`, `${h1} → ${h2}`);
  const anim = await page.evaluate(() => getComputedStyle(document.querySelector('.am-time')).animationName);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const calm = await page.evaluate(() => [getComputedStyle(document.querySelector('.am-time')).animationName, getComputedStyle(document.querySelector('#activity .dot')).animationName]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  ok(anim !== 'none' && calm.every((a) => a === 'none'), `${w}: the pulse stops under reduced motion`, `${anim} / ${calm}`);
  await page.evaluate(async (url) => { (await import(url)).showStatus('done', ''); }, `${PAGE_JS}chat-status.js`);
  const e0 = await timeOf(); await page.waitForTimeout(1700); const e1 = await timeOf();
  ok(e0 === e1 && (await page.locator('#activity-meter.ended').count()) === 1, `${w}: at the end the timer stops`, `${e0} → ${e1}`);
  ok((await page.locator('.message').count()) >= 2, `${w}: the old message rows without new fields render as before`);

  // ---- #148 large editor
  const longText = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}\n`).join('\n');
  await page.fill('#text', longText);
  const pos = (s) => page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, s);
  ok(await page.evaluate(() => !!window.matchMedia), `${w}: sanity`);
  const small = await pos('#text');
  const btn = await pos('#big-button');
  ok(phone ? btn.w >= 40 && btn.h >= 40 : btn.w > 0, `${w}: the ⤢ button is there${phone ? ' and at least 40×40 (chosen phone tap size)' : ''}`, JSON.stringify(btn));
  await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
  await page.click('#big-button');
  const big = await pos('#text');
  ok(await page.evaluate(() => document.body.classList.contains('composer-big')), `${w}: ⤢ turns the large editor on`);
  ok(big.h > small.h * 1.5 && (phone ? big.w > 300 && big.y < 40 : big.w > 800 * 0.7 && big.h > 800 * 0.6), `${w}: the text field fills the screen`, JSON.stringify({ small, big }));
  ok((await value(page)) === longText, `${w}: the text is intact`);
  ok((await page.evaluate(() => document.activeElement.id)) === 'text', `${w}: the focus goes to the text`);
  // Phone: the overlay follows the visible screen, so a keyboard (smaller viewport) never covers the text.
  await page.setViewportSize({ width, height: 420 });
  await page.waitForTimeout(500);
  const squeezed = await pos('.input');
  ok(squeezed.y + squeezed.h <= 421 && squeezed.h > 200, `${w}: the overlay fits a smaller screen`, JSON.stringify(squeezed));
  await page.setViewportSize({ width, height: 800 });
  await page.waitForTimeout(400);
  // Focus stays inside the form
  let outside = 0;
  for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); if (!(await page.evaluate(() => !!document.activeElement.closest('#input')))) outside++; }
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Shift+Tab'); if (!(await page.evaluate(() => !!document.activeElement.closest('#input')))) outside++; }
  ok(outside === 0, `${w}: Tab and Shift+Tab stay inside the large editor`, String(outside));
  await page.focus('#text');
  await page.keyboard.press('Escape');
  ok(!(await page.evaluate(() => document.body.classList.contains('composer-big'))) && (await value(page)) === longText, `${w}: Esc restores the composer and keeps the draft`);
  ok((await page.evaluate(() => document.activeElement.id)) === 'big-button', `${w}: the focus returns to the element it came from`, await page.evaluate(() => document.activeElement.id));
  await page.focus('#text');
  await page.keyboard.press('Alt+m');
  ok(await page.evaluate(() => document.body.classList.contains('composer-big')), `${w}: Alt+M opens it`);
  await page.keyboard.press('Alt+m');
  ok(!(await page.evaluate(() => document.body.classList.contains('composer-big'))), `${w}: Alt+M closes it again`);
  const reg = await page.evaluate(async (url) => (await import(url)).list('chat').filter((c) => c.id === 'composer.big').map((c) => c.keys.join()), `${PAGE_JS}commands.js`);
  ok(reg.length === 1 && reg[0] === 'Alt+M', `${w}: the action is registered with Alt+M`, reg.join());
  await page.keyboard.press('Control+/');
  ok((await page.locator('#help-list tr').allTextContents()).some((r) => r.startsWith('Alt+M')), `${w}: the shortcut overview lists Alt+M`);
  await page.keyboard.press('Escape');
  // Sending (Ctrl+Enter) brings the composer back to normal
  await page.fill('#text', 'send me');
  await page.click('#big-button');
  posts.length = 0;
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(500);
  ok(posts.some(([m, , b]) => m === 'POST' && b.includes('send me')) && !(await page.evaluate(() => document.body.classList.contains('composer-big'))), `${w}: Ctrl+Enter sends and the composer is normal again`, JSON.stringify(posts).slice(0, 160));

  // ---- #149 hidden characters
  await page.fill('#text', '');
  await paste(page, `abc${HIDDEN}def`);
  ok((await value(page)) === 'abcdef', `${w}: pasted text loses the hidden characters`, JSON.stringify(await value(page)));
  const msg = await noticeText(page);
  ok(/Removed 5 hidden characters \(tag character, zero-width character, bidi override\)/.test(msg), `${w}: the notice names the count and the kinds`, msg);
  const noticeButtons = await page.evaluate(() => [...document.querySelectorAll('#paste-notice button')].map((b) => { const r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.width), Math.round(r.height)]; }));
  ok(noticeButtons.some(([x]) => x === 'Paste original') && (!phone || noticeButtons.every(([, bw, bh]) => bw >= 44 && bh >= 44)), `${w}: "Paste original" is there${phone ? ' and the buttons are 44×44' : ''}`, JSON.stringify(noticeButtons));
  await page.click('#paste-notice button');
  ok((await value(page)) === `abc${HIDDEN}def` && (await noticeText(page)) === '', `${w}: "Paste original" puts the unfiltered text back and the notice goes`);
  // Only the last piece: text around it and a selection are respected
  await page.fill('#text', 'one [SEL] two');
  await page.evaluate(() => { /** @type {HTMLTextAreaElement} */ (document.getElementById('text')).setSelectionRange(4, 9); });
  await paste(page, `X${HIDDEN}Y`);
  ok((await value(page)) === 'one XY two', `${w}: a paste over a selection replaces it with the filtered text`, await value(page));
  await page.click('#paste-notice button');
  ok((await value(page)) === `one X${HIDDEN}Y two`, `${w}: the original goes in exactly where the paste was`, JSON.stringify(await value(page)));
  // All hidden: nothing visible is inserted, but the original can still be pasted
  await page.fill('#text', 'ab');
  await page.evaluate(() => /** @type {HTMLTextAreaElement} */ (document.getElementById('text')).setSelectionRange(1, 1));
  await paste(page, HIDDEN);
  ok((await value(page)) === 'ab' && /Removed 5/.test(await noticeText(page)), `${w}: an all-hidden paste inserts nothing and says so`);
  await page.click('#paste-notice button');
  ok((await value(page)) === `a${HIDDEN}b`, `${w}: ... and the original goes between the letters`);
  // Editing another way, or sending, removes the notice
  await page.fill('#text', ''); await paste(page, `p${HIDDEN}q`);
  await page.locator('#text').pressSequentially('z');
  ok((await noticeText(page)) === '', `${w}: typing in the field removes the notice`);
  await page.fill('#text', ''); await paste(page, `p${HIDDEN}q`);
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(300);
  ok((await noticeText(page)) === '', `${w}: sending removes the notice`);
  // Code is filtered too; emoji sequences and clean text pass without a notice; files are not touched here
  await page.fill('#text', '');
  await paste(page, `const a = "x${cp(0x200B)}y";\nif (a) {\n\treturn 1;\n}`);
  ok((await value(page)) === 'const a = "xy";\nif (a) {\n\treturn 1;\n}' && /Removed 1 hidden character /.test(await noticeText(page)), `${w}: pasted code is filtered too`, JSON.stringify(await value(page)));
  await page.fill('#text', '');
  await paste(page, `${cp(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467)} ok`);
  ok((await noticeText(page)) === '' && (await value(page)) === '', `${w}: an emoji ZWJ sequence is left alone (no notice, the browser pastes it)`);
  await paste(page, `a${HIDDEN}`, true);
  ok((await value(page)) === '' && (await noticeText(page)) === '', `${w}: a paste with files is left to the attachments`);
  // Drop: the browser inserts the text; the range follows from the old and the new value
  await page.fill('#text', 'start end');
  await page.evaluate((h) => {
    const f = /** @type {HTMLTextAreaElement} */ (document.getElementById('text'));
    f.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromDrop', bubbles: true }));
    f.value = `start ${h}dropped end`;
    f.dispatchEvent(new InputEvent('input', { inputType: 'insertFromDrop', bubbles: true }));
  }, HIDDEN);
  ok((await value(page)) === 'start dropped end' && /Removed 5/.test(await noticeText(page)), `${w}: dropped text is filtered`, JSON.stringify(await value(page)));
  await page.click('#paste-notice button');
  ok((await value(page)) === `start ${HIDDEN}dropped end`, `${w}: "Paste original" works after a drop`, JSON.stringify(await value(page)));
  ok(problems.length === 0, `${w}: no script or CSP errors`, problems.join(' | ').slice(0, 240));
  await ctx.close();
}
await browser.close();
finish();
