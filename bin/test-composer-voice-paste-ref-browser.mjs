#!/usr/bin/env node
// Browser test for composer part 2: long paste → text attachment with undo (#100), @chat menu (#99) and the
// microphone button (#101), at 360 and 1000 px. Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter } from './fixtures/browser.mjs';
import { composerStub } from './fixtures/composer-stub.mjs';

const { ok, finish } = reporter();
const chromium = await loadChromium();
const browser = await chromium.launch();
// A fake microphone: MediaRecorder hands over one chunk when stopped.
const fakeMicrophone = () => {
  // stub.test is plain http, so navigator.mediaDevices does not exist there (it does on https Steward): define it.
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
  window.MediaRecorder = /** @type {any} */ (class { constructor() { this.mimeType = 'audio/webm'; this.l = {}; } static isTypeSupported() { return true; } addEventListener(n, f) { this.l[n] = f; } start() {} stop() { this.l.dataavailable({ data: new Blob(['x'.repeat(50)]) }); this.l.stop(); } });
};
const stub = composerStub(browser);
const { posts } = stub;
const pageAt = (width, voice = true) => stub.pageAt(width, { voice, init: fakeMicrophone });
// Menus fade out when closed (style.css), so wait for the end of that before checking.
const closed = (page) => page.locator('#chatref').waitFor({ state: 'hidden', timeout: 2000 }).then(() => true, () => false);
const paste = (page, text) => page.evaluate((x) => {
  const dt = new DataTransfer(); dt.setData('text/plain', x);
  document.getElementById('text').focus();
  document.getElementById('text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}, text);

for (const width of [360, 1000]) {
  const { ctx, page, errors } = await pageAt(width);
  const w = `w${width}`;
  // #100
  await paste(page, 'short text');
  ok((await page.locator('#attachments .attachment').count()) === 0, `${w}: a short paste stays text (no attachment)`);
  const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
  await paste(page, long);
  ok((await page.locator('#attachments .attachment .name').allTextContents()).join() === 'pasted-text.txt', `${w}: a 40-line paste becomes pasted-text.txt`);
  ok((await page.locator('#text').inputValue()) === '', `${w}: the long text is not put in the field`);
  ok(await page.locator('.toast a', { hasText: 'Paste as text' }).isVisible(), `${w}: undo link in a toast`);
  await page.locator('.toast a', { hasText: 'Paste as text' }).click();
  ok((await page.locator('#attachments .attachment').count()) === 0 && (await page.locator('#text').inputValue()) === long, `${w}: undo removes the attachment and pastes the text`);
  await paste(page, 'x'.repeat(2000)); await paste(page, 'y'.repeat(2000));
  ok((await page.locator('#attachments .attachment .name').allTextContents()).join() === 'pasted-text.txt,pasted-text-2.txt', `${w}: a second paste gets its own name`);
  posts.length = 0;
  await page.fill('#text', 'see file'); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
  const sent = posts.find(([m, u]) => m === 'POST' && u === '/api/conversations/c1/message');
  const body = sent ? JSON.parse(sent[2]) : {};
  ok(body.attachments?.length === 2 && body.attachments[0].type === 'text/plain' && Buffer.from(body.attachments[0].data, 'base64').toString() === 'x'.repeat(2000), `${w}: the text travels as a text/plain attachment`);
  // #99
  await page.fill('#text', 'compare with @pro');
  await page.waitForSelector('#chatref:not(.hidden)', { timeout: 3000 }).catch(() => {});
  ok((await page.locator('#chatref .slash-item').allTextContents()).join() === 'Proxmox backup', `${w}: @pro offers the matching chat only`);
  await page.keyboard.press('Enter');
  ok((await page.locator('#text').inputValue()) === 'compare with [Proxmox backup](steward:chat/11111111-1111-1111-1111-111111111111) ', `${w}: Enter inserts the chat link`);
  ok(await closed(page), `${w}: menu closed after choosing`);
  ok((await page.locator('#messages .message').count()) === 1, `${w}: Enter in the menu did not send the message`);
  await page.fill('#text', '@');
  await page.waitForSelector('#chatref:not(.hidden)', { timeout: 3000 }).catch(() => {});
  ok((await page.locator('#chatref .slash-item').count()) === 2, `${w}: a bare @ lists the other chats (not the open one)`);
  await page.keyboard.press('Escape');
  ok(await closed(page), `${w}: Escape closes the menu`);
  await page.fill('#text', 'mail me@pro');
  ok(await closed(page), `${w}: @ inside a word opens nothing`);
  // #101
  await page.fill('#text', 'before');
  ok(await page.locator('#voice-button').isVisible(), `${w}: microphone button present when the server has STT`);
  // Toasts of the steps before (the paste notice) would cover the button on a phone; they are not what this step tests.
  await page.evaluate(() => document.getElementById('toasts')?.replaceChildren());
  posts.length = 0;
  await page.click('#voice-button');
  // Recording starts once the microphone is granted: wait for it, a slow machine needs a moment.
  await page.waitForSelector('#voice-button.recording', { timeout: 15_000 }).catch(() => {});
  ok((await page.locator('#voice-button.recording').count()) === 1, `${w}: first tap starts recording`);
  await page.click('#voice-button');
  await page.waitForFunction(() => /** @type {HTMLTextAreaElement} */ (document.getElementById('text')).value.includes('dictated'), null, { timeout: 3000 }).catch(() => {});
  ok((await page.locator('#text').inputValue()) === 'before dictated words', `${w}: transcript appended to the field`, await page.locator('#text').inputValue());
  ok(!posts.some(([, u]) => u === '/api/conversations/c1/message') && posts.some(([, u]) => u === '/api/voice/transcribe'), `${w}: dictation never sends the message`);
  const box = await page.locator('#voice-button').boundingBox();
  ok(box && box.x >= 0 && box.x + box.width <= width, `${w}: the microphone button is inside the screen`);
  ok(errors.length === 0, `${w}: no script errors`, errors.join(' | ').slice(0, 200));
  await ctx.close();
}
{
  const { ctx, page } = await pageAt(1000, false);
  ok((await page.locator('#voice-button').count()) === 0, 'voice off on the server: no microphone button');
  await ctx.close();
}
await browser.close();
finish();
