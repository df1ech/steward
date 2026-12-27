#!/usr/bin/env node
// The permission level of a work plan in the browser, on a desktop and a phone:
// - the 🔐 start popup asks for the level (#309): preset to the level of the chat, never wider because the plan file asks,
//   Everything free only for an admin and after a warning that names the plan, and it says where the items will wait (#308);
// - Everything free in the main chat of a running plan warns with the running items and the open questions (#498), and the
//   permission dialog of an item says that "allow everything" counts for the whole plan (#308);
// - a change of level or model that fails shows what the server has, not what was tried (#438).
// Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import { json, listingReporter, loadChromium, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const browser = await chromium.launch();
const { ok, finish } = listingReporter();
const now = Date.now();
const PLAN = 'dns-move';
const machines = [{ name: 'proxmox', known: true, needed: 'write', points: [1, 2] }, { name: 'router', known: true, needed: 'read', points: [2] }, { name: 'nas', known: true, needed: 'write', points: [3], fixed: true }, { name: 'nosuchbox', known: false, needed: 'read', points: [3] }];
const running = { name: PLAN, current: '1, 2', total: 3, active: [{ point: 1, sub: 's1' }, { point: 2, sub: 's2' }], status: 'running', done: [], failed: [], go: [{ id: 'q9', sub: 's1', point: 1, tool: 'Bash', machine: 'proxmox', caption: 'x', digest: 'd', since: now }] };

// o: { role, level, workplan, permissions, plan } → a page on chat c1 whose answers and failures the test sets.
/** @param {any} viewport @param {boolean} touch @param {any} [o] */
async function openPage(viewport, touch, o = {}) {
  const posts = [], fail = {};
  const answers = {
    '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
    '/api/conversations/c1': { conversation: { ...stubConversation, level: o.level || 'read' }, workplan: o.workplan || null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: o.permissions || [], messages: [{ id: 'm1', role: 'user', text: 'hello', time: now - 2000 }, { id: 'm2', role: 'system', text: 'the plan', time: now - 1000, details: { workplan: PLAN, summary: true } }] },
    '/api/settings': { language: o.language || 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['proxmox', 'router'], models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', selectable: true }] } },
    '/api/usage': { limits: null }, '/api/commands': [], '/api/me': { role: o.role || 'admin', name: 'boss' }, '/api/pending': { items: [] },
    [`/api/workplans/${PLAN}`]: { points: [{ ready: false, text: '1. one' }], machines: { estimated: true, machines }, limit: null, level: null, unattended: false, ...o.plan },
  };
  const ctx = await stubbedContext(browser, answers, posts, viewport, { hasTouch: touch, isMobile: touch });
  await ctx.route('**/api/conversations/c1', (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback();
    posts.push(['PATCH', '/api/conversations/c1', r.request().postData() || '']);
    return fail.patch ? r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"bad gateway"}' }) : r.fulfill(json({ ok: true }));
  });
  await ctx.addInitScript((language) => { try { localStorage.setItem('steward-taal', language); } catch { /* no storage */ } }, o.language || 'en');
  const page = await ctx.newPage();
  const errors = [], dialogs = [];
  let accept = true;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { dialogs.push(d.message()); return accept ? d.accept() : d.dismiss(); });
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message.user', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(200);
  return {
    ctx, page, posts, answers, fail, errors, dialogs,
    accept: (v) => { accept = v; },
    press: (sel) => (touch ? page.locator(sel).tap() : page.locator(sel).click()),
    async popup() { // the ▶ button of the plan summary
      const start = page.locator('#messages .message.system button', { hasText: 'Start work plan' });
      await (touch ? start.tap() : start.click());
      await page.waitForSelector('#access:not(.hidden)', { timeout: 3000 }).catch(() => {});
    },
    text: (sel) => page.evaluate((q) => { const e = /** @type {HTMLElement} */ (document.querySelector(q)); return e && e.offsetParent !== null ? e.textContent : null; }, sel),
    levels: () => page.evaluate(() => /** @type {HTMLElement[]} */ ([...document.querySelectorAll('#access-levels button')]).map((b) => `${b.dataset.level}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`).join(' ')),
    patches: () => posts.filter(([m, p]) => m === 'PATCH' && p === '/api/conversations/c1').map(([, , body]) => JSON.parse(body)),
  };
}
const levelButton = (l) => `#access-levels button[data-level="${l}"]`;

async function startPopup(w, viewport, touch) {
  const c = await openPage(viewport, touch);
  await c.popup();
  ok(await c.levels() === 'ask read* all', `${w} popup: three levels, the one of the chat is chosen`, await c.levels());
  ok(/wait for your answer on proxmox \(write\), nosuchbox \(unknown machine name\)\.$/.test(await c.text('#access-gap') || ''), `${w} popup: it says where the items will wait (not on a read or a machine with a fixed rule)`, String(await c.text('#access-gap')));
  await c.press(levelButton('ask'));
  ok(/proxmox \(write\), router \(read\), nosuchbox/.test(await c.text('#access-gap') || ''), `${w} popup: on Strict reading waits too`, String(await c.text('#access-gap')));
  c.accept(false);
  await c.press(levelButton('all'));
  ok(c.dialogs.length === 1 && /every item of work plan dns-move/.test(c.dialogs[0]) && await c.levels() === 'ask* read all', `${w} popup: Everything free warns first; no = the choice stays`, `${c.dialogs[0]} ${await c.levels()}`);
  await c.page.locator(levelButton('all')).evaluate((b) => { b.focus(); });
  await c.page.keyboard.press('Enter'); await c.page.keyboard.press('Space');
  ok(c.dialogs.length === 1 && await c.levels() === 'ask* read all', `${w} popup: the keyboard never chooses Everything free`, await c.levels());
  c.accept(true);
  await c.press(levelButton('all'));
  ok(await c.levels() === 'ask read all*' && /WARNING.*proxmox, router.*every item of work plan dns-move/.test(await c.text('#access-level-note') || ''), `${w} popup: chosen, and the warning stays in view`, String(await c.text('#access-level-note')));
  ok(await c.text('#access-choices') === null && await c.text('#access-rows') === null && await c.text('#access-gap') === null, `${w} popup: nothing left to choose per machine`);
  const box = await c.page.evaluate(() => { const card = document.querySelector('.access-card'), wide = [...document.querySelectorAll('.access-card *')].filter((e) => e.getBoundingClientRect().right > card.getBoundingClientRect().right + 1); return { wide: wide.length, heights: /** @type {HTMLElement[]} */ ([...document.querySelectorAll('#access-levels button')]).map((b) => b.offsetHeight) }; });
  ok(box.wide === 0 && box.heights.every((h) => h >= 44), `${w} popup: the levels fit and are large enough to tap`, JSON.stringify(box));
  await c.press('#access-start');
  await c.page.waitForTimeout(200);
  ok(JSON.stringify(c.patches()) === JSON.stringify([{ level: 'all', rules: {}, workplanAccess: 'step' }]), `${w} popup: Start sends the level`, JSON.stringify(c.patches()));
  ok(c.posts.at(-1)?.[1] === '/api/conversations/c1/workplan', `${w} popup: and only then starts the plan`, JSON.stringify(c.posts.map((x) => x[1])));
  ok(c.errors.length === 0, `${w} popup: no script errors`, c.errors.join(' | '));
  await c.ctx.close();
}

// role and the wish of the plan file: [name, page options, expected levels, expected note]
/** @type {[string, any, string, RegExp][]} */
const PRESETS = [
  ['a user without the admin role', { role: 'user' }, 'ask read*', /./],
  ['a chat in plan mode', { level: 'plan' }, 'ask* read all', /Every action asks/],
  ['a chat on Everything free', { level: 'all' }, 'ask read all*', /WARNING/],
  ['a plan that asks for less', { level: 'read', plan: { level: 'ask' } }, 'ask* read all', /Every action asks/],
  ['a plan that asks for more', { level: 'read', plan: { level: 'all' } }, 'ask read* all', /plan file asks for "Everything free"; you decide/],
];
async function presets(w, viewport, touch) {
  for (const [name, options, want, note] of PRESETS) {
    const c = await openPage(viewport, touch, options);
    await c.popup();
    const got = await c.levels(), text = await c.text('#access-level-note');
    ok(got === want && note.test(text || '') && c.dialogs.length === 0, `${w} popup for ${name}: ${want}`, `${got} ${text}`);
    await c.ctx.close();
  }
  const c = await openPage(viewport, touch, { plan: { unattended: true } });
  await c.popup();
  ok(/runs unattended.*is denied on proxmox \(write\)/.test(await c.text('#access-gap') || ''), `${w} popup of an unattended plan: the questions are denied, not waited for`, String(await c.text('#access-gap')));
  await c.ctx.close();
}

const ask = (extra) => ({ id: 'q1', conversation: 'c1', tool: 'Bash', input: { command: 'rm /srv/x' }, machine: 'proxmox', caption: 'rm', uncertain: false, time: now, ...extra });
async function warnings(w, viewport, touch) {
  const c = await openPage(viewport, touch, { workplan: running });
  c.accept(false);
  await c.page.selectOption('#level', 'all');
  ok(c.dialogs.length === 1 && /running items \(1, 2\) of work plan dns-move/.test(c.dialogs[0]) && /1 open question/.test(c.dialogs[0]), `${w}: Everything free in the main chat names the items and the open questions`, c.dialogs[0]);
  ok(await c.page.inputValue('#level') === 'read' && c.patches().length === 0, `${w}: no = nothing changes`);
  await c.ctx.close();
  const plain = await openPage(viewport, touch);
  plain.accept(false);
  await plain.page.selectOption('#level', 'all');
  ok(/Only for this chat/.test(plain.dialogs[0] || '') && !/work plan/.test(plain.dialogs[0] || ''), `${w}: without a running plan the warning is about this chat`, plain.dialogs[0]);
  await plain.ctx.close();
  for (const [name, extra, want] of /** @type {[string, any, RegExp][]} */ ([['of an item', { workplan: { name: PLAN, point: 1 } }, /whole work plan/], ['of another chat', {}, /in this chat \(full auto\)/]])) {
    const d = await openPage(viewport, touch, { level: 'ask', permissions: [ask(extra)] });
    ok(want.test(await d.text('#allow-all') || ''), `${w}: "allow everything" in the dialog ${name}`, String(await d.text('#allow-all')));
    await d.ctx.close();
  }
}

async function failures(w, viewport, touch) {
  const c = await openPage(viewport, touch, { level: 'all' });
  c.fail.patch = true;
  await c.page.selectOption('#level', 'ask');
  await c.page.waitForTimeout(300);
  ok(c.patches().length === 1 && await c.page.inputValue('#level') === 'all', `${w}: a level that could not be changed: the page shows Everything free, like the server`, await c.page.inputValue('#level'));
  c.answers['/api/conversations/c1'].conversation.level = 'read'; // changed elsewhere, or the answer got lost
  await c.page.selectOption('#level', 'ask');
  await c.page.waitForTimeout(300);
  ok(await c.page.inputValue('#level') === 'read', `${w}: the level of the server counts, not the one the page had`, await c.page.inputValue('#level'));
  await c.page.evaluate(() => { const m = /** @type {HTMLSelectElement} */ (document.getElementById('model')); m.value = 'claude-opus-5-6'; m.dispatchEvent(new Event('change', { bubbles: true })); });
  await c.page.waitForTimeout(300);
  ok(await c.page.inputValue('#model') === 'auto', `${w}: the same for the model`, await c.page.inputValue('#model'));
  c.fail.patch = false;
  await c.page.selectOption('#level', 'ask');
  await c.page.waitForTimeout(100);
  ok(await c.page.inputValue('#level') === 'ask', `${w}: a change that works stays`);
  ok(c.errors.length === 0, `${w}: no script errors`, c.errors.join(' | '));
  await c.ctx.close();
}

for (const [w, viewport, touch] of /** @type {[string, any, boolean][]} */ ([['desktop', { width: 1280, height: 900 }, false], ['phone', { width: 390, height: 844 }, true]])) {
  await startPopup(w, viewport, touch);
  await presets(w, viewport, touch);
  await warnings(w, viewport, touch);
  await failures(w, viewport, touch);
}
await browser.close();
finish();
