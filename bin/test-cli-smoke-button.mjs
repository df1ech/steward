#!/usr/bin/env node
// Browser test for the CLI smoke test button on /status (#205): while a run is in flight the button is off and a second
// click sends nothing; a run started elsewhere (smoke_running from the API) keeps the button off until it is done; a 409
// shows a translated message. Desktop and phone viewport; no script errors.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, routeApi } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const browser = await chromium.launch();
for (const [label, viewport] of [['desktop', { width: 1000, height: 700 }], ['phone', { width: 390, height: 800 }]]) {
  const ctx = await browser.newContext({ viewport, isMobile: label === 'phone', hasTouch: label === 'phone' });
  const state = { running: false, posts: 0, postStatus: 200 };
  /** @type {(value?: unknown) => void} */
  let release = () => {};
  const answers = {
    '/api/me': () => ({ role: 'admin', name: 'admin' }),
    // status.js loads the event history for admins and iterates rows, so the stub has to answer in that shape.
    '/api/events': () => ({ rows: [], kinds: [] }),
    '/api/status': () => ({ checks: [], time: now, backup: { active: false } }),
    '/api/cli-version': () => ({ state: 'ok', w: { v: '2.1.0' }, guard: 'warn', known_good: '2.1.0', pinned: null, history: [], smoke_running: state.running }),
  };
  await routeApi(ctx, [], (_req, p) => ({ body: JSON.stringify(answers[p]?.() ?? { ok: true }) }));
  // The smoke test POST has to stay open until the test releases it, which routeApi's synchronous answer cannot do; a
  // route registered later wins in Playwright, so this one takes only that call.
  await ctx.route('**/api/cli-version/smoke-test', async (route) => {
    state.posts++;
    if (state.postStatus === 409) return route.fulfill({ status: 409, json: { error: 'A smoke test is already running' } });
    await new Promise((r) => { release = r; });
    return route.fulfill({ json: { version: '2.1.0', good: true, reason: null, at: now } });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/status.html');
  const button = page.locator('#cli-version button');
  await button.waitFor({ timeout: 5000 }).catch(() => {});
  ok(await button.count() === 1 && await button.isEnabled(), `${label}: the smoke test button is there and on`);

  // Own run: off while the POST is in flight, a second click sends nothing, on again afterwards.
  await button.click();
  await page.waitForTimeout(200);
  ok(await button.isDisabled(), `${label}: the button is off while the smoke test runs`);
  await button.click({ force: true }).catch(() => {});
  await page.waitForTimeout(200);
  ok(state.posts === 1, `${label}: a second click during the run sends no second request`, `posts=${state.posts}`);
  release();
  await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.querySelector('#cli-version button')).disabled, null, { timeout: 5000 }).catch(() => {});
  ok(await button.isEnabled(), `${label}: the button is on again after the run`);

  // A run started elsewhere: the status says so → button off; when it is done, the poll turns it on again.
  state.running = true;
  await page.reload();
  await button.waitFor({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => /** @type {HTMLButtonElement} */ (document.querySelector('#cli-version button'))?.disabled, null, { timeout: 5000 }).catch(() => {});
  ok(await button.isDisabled(), `${label}: a run started elsewhere keeps the button off after a reload`);
  state.running = false;
  await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.querySelector('#cli-version button')).disabled, null, { timeout: 8000 }).catch(() => {});
  ok(await button.isEnabled(), `${label}: the button comes back on when that run is done`);

  // The server refuses (another admin was faster): a translated message.
  state.postStatus = 409;
  await button.click();
  const note = page.locator('#notification');
  await page.waitForFunction(() => /rooktest/i.test(document.querySelector('#notification')?.textContent || ''), null, { timeout: 3000 }).catch(() => {});
  ok(/Er loopt al een rooktest/.test(await note.innerText().catch(() => '')), `${label}: a 409 shows a translated message`, await note.innerText().catch(() => ''));
  const box = await button.boundingBox();
  ok(box && box.width > 0 && box.height > 0, `${label}: the button is visible`);
  ok(errors.length === 0, `${label}: no script errors`, errors.join(' | ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
