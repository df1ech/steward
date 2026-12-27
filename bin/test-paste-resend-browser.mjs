#!/usr/bin/env node
// Browser test for #194 (paste with files: text wins, notice, duplicate warning) and #206 (no "Send again" on read-only forks).
// Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter } from './fixtures/browser.mjs';
import { composerStub } from './fixtures/composer-stub.mjs';

const { ok, finish } = reporter();
const chromium = await loadChromium();
const browser = await chromium.launch();
const { pageAt } = composerStub(browser);
const pasteFiles = (page, text) => page.evaluate((x) => {
  const dt = new DataTransfer();
  dt.items.add(new File(['same bytes'], 'clip.bin', { type: 'application/octet-stream' }));
  if (x) dt.setData('text/plain', x);
  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
  document.getElementById('text').focus();
  document.getElementById('text').dispatchEvent(ev);
  return ev.defaultPrevented;
}, text);
const toasts = (page) => page.locator('#toasts').innerText().catch(() => '');
for (const width of [360, 1000]) {
  const { ctx, page, errors } = await pageAt(width);
  const w = `w${width}`;
  // #194
  const prevented = await pasteFiles(page, 'some words');
  await page.waitForTimeout(200);
  ok(!prevented && (await page.locator('#attachments .attachment').count()) === 0, `${w}: files + text in the clipboard: text pastes, nothing attached`);
  await pasteFiles(page, '');
  await page.waitForSelector('#attachments .attachment:not(.busy)', { timeout: 3000 });
  ok(/Attached from the clipboard/.test(await toasts(page)), `${w}: a pasted attachment gets a short notice`, await toasts(page));
  await page.evaluate(() => document.getElementById('toasts')?.replaceChildren());
  await page.fill('#text', 'first'); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
  ok((await page.locator('#attachments .attachment').count()) === 0, `${w}: sent, composer empty`);
  await pasteFiles(page, '');
  await page.waitForSelector('#attachments .attachment:not(.busy)', { timeout: 3000 });
  ok(/identical to an attachment of your previous message/.test(await toasts(page)), `${w}: the same bytes as in the previous message give a warning`, await toasts(page));
  // #206
  await page.waitForSelector('#messages .resend-bar', { timeout: 3000 }).catch(() => {});
  ok((await page.locator('#messages .resend-bar').count()) === 1, `${w}: the last unanswered own message shows Send again`);
  // The module path goes in as an argument (as in test-chat-page), so the unused-code check does not try to resolve it.
  await page.evaluate(async (url) => {
    (await import(url)).st.forkOnlyRead = true;
    const m = document.getElementById('messages'); m.append(document.createElement('div')); // wakes the resend observer
  }, '/static/js/chat-core.js');
  await page.waitForTimeout(300);
  ok((await page.locator('#messages .resend-bar').count()) === 0, `${w}: read-only fork subchat: no Send again`);
  ok(errors.length === 0, `${w}: no script errors`, errors.join(' | ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
