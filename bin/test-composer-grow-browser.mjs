#!/usr/bin/env node
// Browser test of #1031: typing in a message field of several lines neither moves the chat (no clamp-and-glide of
// #messages) nor gives the field a scrollbar; at the bottom and scrolled up, desktop and phone.
// requires: playwright
import './fixtures/env.mjs';
import { onBothWidths, plainChatApi } from './fixtures/plain-chat.mjs';

const now = Date.now();
const api = plainChatApi({ messages: Array.from({ length: 40 }, (_, i) => ({ id: `a${i}`, role: 'assistant', text: `Answer ${i}\n\n${'filler words '.repeat(20)}`, time: now - 90000 + i, model: 'claude-sonnet-5-6' })) });

await onBothWidths(api, async ({ page, name, ok }) => {
  await page.waitForSelector('[data-id="a39"]');
  await page.waitForTimeout(600);
  const field = page.locator('#text');
  const state = () => page.evaluate(() => {
    const b = document.getElementById('messages'), f = /** @type {HTMLTextAreaElement} */ (document.getElementById('text'));
    return { top: b.scrollTop, gap: Math.round(b.scrollHeight - b.scrollTop - b.clientHeight), height: f.offsetHeight, over: f.scrollHeight - f.clientHeight };
  });
  const watch = () => page.evaluate(() => {
    const w = /** @type {any} */ (window); w.moves = 0;
    if (!w.watching) { w.watching = true; document.getElementById('messages').addEventListener('scroll', () => { w.moves++; }, { passive: true }); }
  });
  const moves = () => page.evaluate(() => /** @type {any} */ (window).moves);
  await field.click();
  for (const where of ['at the bottom', 'scrolled up']) {
    await field.fill('');
    await page.evaluate((up) => {
      const b = document.getElementById('messages'); b.scrollTop = b.scrollHeight;
      if (up) { b.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 })); b.scrollTop -= 300; }
    }, where === 'scrolled up');
    await page.waitForTimeout(300);
    for (let line = 1; line <= 4; line++) {
      if (line > 1) await field.press('Shift+Enter');
      await field.pressSequentially('x');
      await page.waitForTimeout(500); // a new line may move the chat once; wait until it rests
      const before = await state();
      await watch();
      await field.pressSequentially('abcdefgh', { delay: 40 });
      await page.waitForTimeout(400);
      const after = await state(), n = await moves();
      const label = `${name} ${where}, ${line} line(s)`;
      ok(n === 0 && after.top === before.top, `${label}: typing does not move the chat`, `${n} scroll events, ${before.top} -> ${after.top}`);
      ok(after.over <= 0, `${label}: the field has no scrollbar`, `${after.over}px too much`);
      ok(after.height === before.height, `${label}: the field keeps its height`, `${before.height} -> ${after.height}`);
      if (where === 'at the bottom') ok(after.gap <= 1, `${label}: the chat stays at the bottom`, `${after.gap}px above`);
    }
  }
});
