#!/usr/bin/env node
// Every way to close the start popup of a work plan gives the page back (#663): ✕, a tap next to it, Escape, Back,
// Cancel and a start that worked, on a desktop and a phone. While the popup is open the page behind it is inert (#641)
// and while a start runs no way closes it (#597). Every other window leaves the page usable too.
// Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import { json, hideConnection, listingReporter, loadChromium, stubbedContext, stubConversation, VIEWPORTS } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const browser = await chromium.launch();
const { ok, finish } = listingReporter();
const now = Date.now(), PLAN = 'dns-move', WORKPLAN = '/api/conversations/c1/workplan';
const answers = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [{ id: 'm1', role: 'user', text: 'hi', time: now, details: { uuid: 'u1' } }] },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['proxmox'], models: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/me': { role: 'admin', name: 'boss' }, '/api/pending': { items: [] },
  [`/api/workplans/${PLAN}`]: { hash: 'h1', points: [{ ready: false, text: '1. one' }], machines: { estimated: true, machines: [{ name: 'proxmox', known: true, needed: 'write', points: [1] }] }, limit: null, level: null },
};

/** @type {[string, (page: any, id: string) => Promise<any>][]} */
const WINDOW_WAYS = [
  ['✕', (page, id) => page.locator(`#${id} .close`).first().click()],
  ['a tap next to it', (page, id) => page.locator(`#${id}`).click({ position: { x: 3, y: 3 } })],
  ['Escape', (page) => page.keyboard.press('Escape')],
  ['Back', (page) => page.evaluate(() => history.back())],
];
/** @type {typeof WINDOW_WAYS} */
const POPUP_WAYS = [...WINDOW_WAYS,
  ['Cancel', (page) => page.locator('#access-cancel').click()],
  ['a start that worked', (page) => page.locator('#access-start').click()]];

const state = (page, id = 'access') => page.evaluate((w) => {
  const el = (x) => /** @type {HTMLElement} */ (document.getElementById(x));
  return `${el(w).classList.contains('hidden') ? 'closed' : 'open'} ${['sidebar', 'main'].filter((x) => el(x).inert).join('+') || 'free'}`;
}, id);
// Waits for the wanted state; returns what it is in the end.
async function becomes(page, want, id) {
  for (let i = 0; i < 20 && await state(page, id) !== want; i++) await page.waitForTimeout(50);
  return state(page, id);
}
// Real input: the composer takes the focus from a click and gets the typed text.
async function usable(page, text) {
  await page.locator('#text').click({ timeout: 500 }).catch(() => {});
  await page.keyboard.type(text);
  const typed = await page.locator('#text').inputValue();
  await page.locator('#text').evaluate((e) => { e.value = ''; });
  return typed;
}
const openPopup = (page) => page.evaluate(async ([js, plan]) => { await (await import(js)).accessWindow(plan); }, ['/static/js/chat-access.js', PLAN]);

async function onViewport(w, viewport) {
  const touch = w === 'phone';
  const ctx = await stubbedContext(browser, answers, [], viewport, { hasTouch: touch, isMobile: touch });
  let release = () => {}, hold = false, waiting = false; // hold: a start waits until release()
  await ctx.route(`**${WORKPLAN}`, async (r) => {
    if (hold) await new Promise((res) => { release = () => res(null); waiting = true; });
    return r.fulfill(json({ ok: true }));
  });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message.user', { timeout: 6000 });
  await hideConnection(page);

  // On the same page, one after the other: each way also has to leave a popup that opens again.
  for (const [name, close] of POPUP_WAYS) {
    await openPopup(page);
    ok(await becomes(page, 'open sidebar+main') === 'open sidebar+main', `${w} ${name}: the page behind the open popup is inert`, await state(page));
    await close(page, 'access');
    const after = await becomes(page, 'closed free');
    ok(after === 'closed free', `${w} ${name}: the popup is closed and the page is free`, after);
    const typed = await usable(page, 'abc');
    ok(typed === 'abc', `${w} ${name}: typing works again`, typed);
    if (after !== 'closed free') await page.evaluate(() => { for (const id of ['sidebar', 'main']) /** @type {HTMLElement} */ (document.getElementById(id)).inert = false; });
  }

  // A running start: nothing closes the popup or frees the page until the start is done.
  hold = true;
  await openPopup(page);
  await page.locator('#access-start').click();
  for (let i = 0; i < 40 && !waiting; i++) await page.waitForTimeout(50);
  for (const [name, close] of WINDOW_WAYS) {
    await close(page, 'access');
    await page.waitForTimeout(100);
    ok(await state(page) === 'open sidebar+main', `${w} ${name} during a start: the popup stays`, await state(page));
  }
  release(); hold = false;
  ok(await becomes(page, 'closed free') === 'closed free', `${w}: the start is done, the page is free`, await state(page));

  // The other windows share closeWindow(): the page is never left inert, also not with the popup below them.
  for (const id of ['viewer', 'context-card', 'help', 'rewind', 'sessions', 'full-question']) {
    for (const [name, close] of WINDOW_WAYS) {
      await page.evaluate((x) => document.getElementById(x)?.classList.remove('hidden'), id);
      await close(page, id);
      ok(await becomes(page, 'closed free', id) === 'closed free', `${w} ${id} with ${name}: closed, page free`, await state(page, id));
    }
  }
  await openPopup(page);
  await page.keyboard.press('Control+/');
  await page.keyboard.press('Escape');
  ok(await state(page, 'help') === 'closed sidebar+main' && await state(page) === 'open sidebar+main', `${w}: Escape on the help above the popup closes only the help`, `${await state(page, 'help')} / ${await state(page)}`);
  await page.keyboard.press('Escape');
  ok(await becomes(page, 'closed free') === 'closed free', `${w}: the next Escape closes the popup and frees the page`, await state(page));
  ok(errors.length === 0, `${w}: no script errors`, errors.join(' | '));
  await ctx.close();
}
await Promise.all(VIEWPORTS.map(([w, viewport]) => onViewport(w, viewport)));
await browser.close();
finish();
