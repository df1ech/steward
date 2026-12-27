#!/usr/bin/env node
// Browser test for #128: the real terminal page with a fake ttyd websocket; numbered choices on the screen give buttons
// that type the digit, and the bar disappears when the screen moves on. Desktop and phone viewport.
// requires: playwright
// Usage: node bin/test-terminal-prompts-browser.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { appRoot, json, loadChromium, onEachViewport, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const XTERM = { 'xterm.mjs': '@xterm/xterm/lib/xterm.mjs', 'xterm.css': '@xterm/xterm/css/xterm.css', 'addon-fit.mjs': '@xterm/addon-fit/lib/addon-fit.mjs', 'addon-clipboard.mjs': '@xterm/addon-clipboard/lib/addon-clipboard.mjs' };
// A fake WebSocket on window.fakeTerm: records what the page types (ttyd: first byte '0' = input) and pushes output.
const FAKE_WS = `(() => {
  const fake = window.fakeTerm = { sent: [], ws: null };
  class FakeWS { constructor() { this.readyState = 0; fake.ws = this; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 20); }
    send(d) { if (d instanceof Uint8Array && d[0] === 48) fake.sent.push(new TextDecoder().decode(d.subarray(1))); }
    close() {} }
  FakeWS.OPEN = 1; window.WebSocket = FakeWS;
  fake.out = (text) => { const b = new TextEncoder().encode(text); const u = new Uint8Array(b.length + 1); u[0] = 48; u.set(b, 1); fake.ws.onmessage({ data: u.buffer }); };
})();`;
const answer = (_req, p) => {
  if (p === '/api/window-ticket') return json({ ticket: 'x' });
  if (p.startsWith('/api/')) return json({});
  const v = p.startsWith('/static/vendor/') && XTERM[p.slice('/static/vendor/'.length)];
  if (v) return { status: 200, contentType: p.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(appRoot, 'node_modules', v)) };
  return p === '/terminal' ? staticResponse('/terminal.html') : null;
};
await onEachViewport(chromium, ok, { answer, init: FAKE_WS }, async (page, name, viewport) => {
  await page.goto('https://steward.test/terminal');
  // Functions, not strings: the page's CSP refuses a string that has to be evaluated (waitForFunction does that).
  await page.waitForFunction(() => /** @type {any} */ (window).fakeTerm?.ws?.readyState === 1, null, { timeout: 5000 });
  const bar = page.locator('#term-choices');
  ok(await bar.count() === 1 && !(await bar.isVisible()), `${name}: the choice bar exists and is hidden without a prompt`);
  await page.evaluate((s) => /** @type {any} */ (window).fakeTerm.out(s), '\x1b[2J\x1b[HBash command\r\n  ls -la\r\nDo you want to proceed?\r\n\u276f 1. Yes\r\n  2. Yes, and don\'t ask again\r\n  3. No (esc)\r\n');
  await bar.locator('button').first().waitFor({ state: 'visible', timeout: 3000 });
  const texts = await bar.locator('button').allTextContents();
  ok(texts.length === 3 && texts[0] === '1. Yes', `${name}: three buttons for the prompt`, texts.join(' | '));
  const box = await bar.boundingBox(), keys = await page.locator('#keys').boundingBox();
  ok(box && keys && box.y + box.height <= keys.y + 1 && box.x + box.width <= viewport.width + 1, `${name}: the bar sits above the extra keys and fits the width`, JSON.stringify(box));
  await page.waitForTimeout(600); // a new question only takes a tap once it has been on screen for a moment (#714)
  await bar.locator('button[data-choice="2"]').click();
  const sent = await page.evaluate(() => /** @type {any} */ (window).fakeTerm.sent);
  ok(JSON.stringify(sent) === '["2"]', `${name}: a tap types only the digit`, JSON.stringify(sent));
  await page.evaluate((s) => /** @type {any} */ (window).fakeTerm.out(s), '\x1b[2J\x1b[H\u25cf Running ls -la\r\ntotal 12\r\n');
  await page.waitForTimeout(400);
  ok(!(await bar.isVisible()), `${name}: the bar disappears when the screen moves on`);
});
// #714: a TUI like Claude Code's: a digit answers the question on screen, the next one has the same choices, and after
// the last one a digit lands in the input line. Without the guard a double tap sends the digit twice.
const TUI = `(() => {
  const f = window.fakeTerm, tui = f.tui = { answered: [], line: '', delay: 150, left: 2 };
  const draw = () => f.out('\\x1b[2J\\x1b[H' + (tui.left ? 'Question ' + tui.left + '\\r\\n\\u276f 1. Yes\\r\\n  2. No\\r\\n' : '> ' + tui.line));
  const push = f.sent.push.bind(f.sent);
  f.sent.push = (s) => { push(s); if (tui.left) { tui.answered.push(tui.left + ':' + s); tui.left--; } else tui.line += s; setTimeout(draw, tui.delay); return f.sent.length; };
  tui.draw = draw;
})()`;
await onEachViewport(chromium, ok, { answer, init: FAKE_WS }, async (page, name) => {
  await page.goto('https://steward.test/terminal');
  await page.waitForFunction(() => /** @type {any} */ (window).fakeTerm?.ws?.readyState === 1, null, { timeout: 5000 });
  const bar = page.locator('#term-choices'), yes = bar.locator('button[data-choice="1"]');
  const state = () => page.evaluate(() => { const f = /** @type {any} */ (window).fakeTerm; return JSON.stringify([f.sent, f.tui.answered, f.tui.line]); });
  const tap = async () => { const b = await yes.boundingBox({ timeout: 300 }).catch(() => null); if (b) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); return b; };
  const start = async (left, delay) => {
    await page.evaluate(([l, d]) => { const f = /** @type {any} */ (window).fakeTerm; Object.assign(f.tui, { left: l, delay: d, answered: [], line: '' }); f.sent.length = 0; f.tui.draw(); }, [left, delay]);
    await yes.waitFor({ state: 'visible', timeout: 3000 });
  };
  await page.evaluate(TUI);
  // Where the finger was, tapped again after `gap` ms: at once, when the next question is there, and with a slow screen.
  for (const [label, left, delay, gap] of /** @type {[string, number, number, number][]} */ ([['double tap', 2, 150, 60], ['tap when the next question has just appeared', 2, 50, 300], ['double tap on a slow link', 2, 1500, 100], ['double tap on the last question', 1, 50, 250]])) {
    await start(left, delay);
    await page.waitForTimeout(600);
    const at = await yes.boundingBox();
    await page.mouse.click(at.x + 5, at.y + 5);
    await page.waitForTimeout(gap);
    await page.mouse.click(at.x + 5, at.y + 5);
    await page.waitForTimeout(delay + 400);
    const [sent, answered, line] = JSON.parse(await state());
    ok(sent.length === 1 && answered.length === 1 && line === '', `${name} #714: ${label} types the digit once`, await state());
  }
  await start(2, 50);
  await tap(); // at once: the question has not been on screen long enough
  await page.waitForTimeout(200);
  ok(JSON.parse(await state())[0].length === 0, `${name} #714: a tap on buttons that just appeared does nothing`, await state());
  await page.waitForTimeout(500);
  await tap();
  await page.waitForTimeout(800);
  await tap();
  await page.waitForTimeout(300);
  ok(JSON.parse(await state())[1].join() === '2:1,1:1', `${name} #714: a deliberate tap on the next question answers it`, await state());
  await start(2, 50);
  await page.waitForTimeout(600);
  await yes.focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  ok(JSON.parse(await state())[0].join() === '1', `${name} #714: the keyboard can answer as well`, await state());
});
finish();
