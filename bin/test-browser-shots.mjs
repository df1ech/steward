#!/usr/bin/env node
// Browser test for #129: a screenshot that the browser tool returned is shown in the chat under the tool output
// (public/js/chat-messages.js resultMessage + chat-attachments.js), loaded through the attachment route. Stub API.
// Desktop and phone viewport.
// requires: playwright
// Usage: node bin/test-browser-shots.mjs
import './fixtures/env.mjs';
import { EMPTY_MISSING, json, loadChromium, onEachViewport, reporter, shellAnswer } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
// A 2×2 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
const now = Date.now();
const CHAT = {
  conversation: { id: 'c1', title: 'Browser chat', level: 'read', rules: '{}', switches: '{}' }, queue: [], permissions: [], tasks: [], todos: [],
  messages: [
    { id: 1, time: now, role: 'action', text: 'steward-browser: browser take screenshot', details: { tool: 'mcp__steward-browser__browser_take_screenshot', input: {}, machine: 'Steward', tool_use_id: 'tu1' } },
    { id: 2, time: now, role: 'result', text: 'Took the viewport screenshot', details: { tool_use_id: 'tu1', error: false, attachments: [{ name: 'screenshot-1.png', type: 'image/png', size: PNG.length, file: '1-1-screenshot-1.png' }] } },
  ],
};
let fetched = [];
const answer = (_req, p) => {
  if (p.startsWith('/api/attachments/')) { fetched.push(p); return { status: 200, contentType: 'image/png', body: PNG }; }
  if (p === '/api/conversations/c1') return json(CHAT);
  return shellAnswer(p);
};
await onEachViewport(chromium, ok, { answer, missing: EMPTY_MISSING }, async (page, name) => {
  fetched = [];
  await page.goto('http://steward.test/#g=c1');
  const img = page.locator('.message .attachments-shown img');
  await img.first().waitFor({ state: 'attached', timeout: 8000 });
  await page.waitForFunction(() => /** @type {HTMLImageElement | null} */ (document.querySelector('.message .attachments-shown img'))?.src?.startsWith('blob:'), null, { timeout: 5000 });
  ok(await img.count() === 1, `${name}: the screenshot is shown under the tool output`);
  ok(fetched.includes('/api/attachments/c1/1-1-screenshot-1.png'), `${name}: loaded through the attachment route of the chat`, fetched.join(','));
});
finish();
