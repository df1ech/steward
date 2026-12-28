#!/usr/bin/env node
// Browser test of #1032: a reload of the chat list keeps the unseen titles bold (and the sub-chat count) in the very
// first frame, without waiting for the delayed /api/chat-seen request; desktop and phone.
// requires: playwright
import './fixtures/env.mjs';
import { onBothWidths, plainChatApi } from './fixtures/plain-chat.mjs';

const api = plainChatApi({
  rows: [['c1', 'Stub chat'], ['c2', 'Chat with news'], ['c3', 'Plan chat']],
  answers: { '/api/chat-seen': { unseen: ['c2'], subs: { c3: 2 } } },
});

await onBothWidths(api, async ({ page, name, ok }) => {
  await page.waitForSelector('.conversation[data-id="c2"].unseen', { state: 'attached', timeout: 5000 }).catch(() => {});
  const marks = () => page.evaluate(() => {
    const c2 = document.querySelector('.conversation[data-id="c2"]'), c3 = document.querySelector('.conversation[data-id="c3"]');
    return { bold: c2?.classList.contains('unseen'), weight: c2 && getComputedStyle(c2.querySelector('.name')).fontWeight, subs: /** @type {HTMLElement | null} */ (c3)?.dataset.unseenSubs };
  });
  const before = await marks();
  ok(before.bold && before.subs === '2', `${name}: marks are there after the first load`, JSON.stringify(before));
  // Three reloads in a row; each is checked the moment the list is redrawn, before any timer can have run.
  const after = await page.evaluate(async (url) => {
    const { loadList } = await import(url);
    const seen = [];
    for (let i = 0; i < 3; i++) {
      const old = document.querySelector('.conversation[data-id="c2"]');
      await loadList();
      const c2 = document.querySelector('.conversation[data-id="c2"]');
      seen.push({ redrawn: old !== c2, bold: c2.classList.contains('unseen'), weight: getComputedStyle(c2.querySelector('.name')).fontWeight, subs: /** @type {HTMLElement} */ (document.querySelector('.conversation[data-id="c3"]')).dataset.unseenSubs });
    }
    return seen;
  }, '/static/js/chat-list.js');
  ok(after.every((a) => a.redrawn && a.bold && a.weight === before.weight && a.subs === '2'), `${name}: a redrawn list keeps the marks at once`, JSON.stringify(after));
});
