#!/usr/bin/env node
// Help at the place where it is needed, on a computer and a phone: Help in the ☰ menu and the palette opens the section of
// the page (or of the Settings tab); from the chat it opens in a new tab, so a half typed message and an open permission
// request stay; the ? of a window never answers the request, and it moves or covers no button.
// Stub API, the real routes of lib/help.js, no running Steward needed.
// requires: playwright
// timeout: 240
import './fixtures/env.mjs';
import path from 'node:path';
import { hideConnection, listingReporter, loadChromium, stubbedContext, stubConversation, VIEWPORTS, watchProblems } from './fixtures/browser.mjs';
import { makeUser, tempData } from './fixtures/harness.mjs';
import { as, routeApp } from './fixtures/route-app.mjs';
import { cspFor } from '../lib/csp.js';
import { HELP } from '../public/js/help-links.js';

const chromium = await loadChromium();
const { ok, finish } = listingReporter(400);
const tmp = tempData('help-links-browser');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { routes } = await import('../lib/help.js');
const { db } = await import('../lib/db.js');
const app = await routeApp(routes);
const boss = makeUser(db, 'boss', 'admin');
const browser = await chromium.launch();
const SHOTS = process.env.STEWARD_SHOTS || '';
const BASE = 'http://stub.test', now = Date.now(), PLAN = 'dns-move', DRAFT = 'half a message', NARROW = 360, SETTLE_MS = 250;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `help-links-${name}.png`) }); };

const request = { id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'systemctl restart nginx' }, machine: 'proxmox', caption: 'Restart nginx', uncertain: false, fallback: { text: 'snapshot' } };
const planRequest = { id: 'p2', conversation: 'c1', tool: 'ExitPlanMode', input: { plan: 'Step 1' }, machine: 'proxmox', caption: 'Plan', plan: 'Step 1' };
const answers = (permissions, language) => ({
  '/api/conversations': { conversations: [], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions, messages: [{ id: 'm1', role: 'user', text: 'hi', time: now, details: { uuid: 'u1' } }] },
  '/api/settings': { language, default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['proxmox'], models: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/me': { role: 'admin', name: 'boss' }, '/api/pending': { items: [] }, '/api/version': { version: 'x' },
  [`/api/workplans/${PLAN}`]: { hash: 'h1', points: [{ ready: false, text: '1. one' }], machines: { estimated: true, machines: [{ name: 'proxmox', known: true, needed: 'write', points: [1] }] }, limit: null, level: null },
});
async function context([name, viewport], { permissions = [], language = 'en' } = {}) {
  const posts = [], touch = name === 'phone';
  const ctx = await stubbedContext(browser, answers(permissions, language), posts, viewport, { hasTouch: touch, isMobile: touch });
  await ctx.addInitScript((l) => { try { localStorage.setItem('steward-taal', l); } catch { /* no storage */ } }, language);
  await ctx.route((url) => url.pathname === '/help' || url.pathname.startsWith('/help/'), async (r) => {
    const p = new URL(r.request().url()).pathname, a = await as(app, boss, 'GET', p);
    return r.fulfill({ status: a.statusCode, headers: { 'content-type': String(a.headers['content-type'] || 'text/plain'), 'Content-Security-Policy': cspFor(p) }, body: a.rawPayload });
  });
  return { ctx, posts, touch };
}
async function openChat(ctx, wait = '#messages .message.user') {
  const page = await ctx.newPage(), problems = watchProblems(page);
  await page.goto(`${BASE}/#g=c1`);
  await page.waitForSelector(wait, { state: 'attached', timeout: 6000 });
  await hideConnection(page);
  return { page, problems };
}
// The Help page stands at the section of the table: the address and a visible heading.
async function atSection(help, key) {
  await help.waitForLoadState(); await help.waitForTimeout(SETTLE_MS);
  const r = await help.evaluate(() => { const h = document.getElementById(location.hash.slice(1)), box = h?.getBoundingClientRect(); return { at: location.pathname + location.hash, seen: !!box && box.top >= 0 && box.top < innerHeight }; });
  return r.at === `/help/${HELP[key]}` && r.seen ? '' : JSON.stringify(r);
}
const newTab = async (ctx, act) => { const [tab] = await Promise.all([ctx.waitForEvent('page', { timeout: 5000 }), act()]); return tab; };
const closed = async (tab) => { for (let i = 0; i < 40 && !tab.isClosed(); i++) await new Promise((r) => { setTimeout(r, 50); }); return tab.isClosed(); };
// ← Back, in a tab that may close while the click is still being reported.
const pressBack = (tab) => tab.click('#back').catch((e) => { if (!tab.isClosed()) throw e; });
const decided = (posts) => posts.filter(([, p]) => p.startsWith('/api/permission')).length;

// ---------- the pages, and the tabs of Settings ----------
async function checkPages(viewport) {
  const [name] = viewport, { ctx } = await context(viewport), page = await ctx.newPage(), bad = [];
  const go = async (key) => { await page.click('#menu-button'); await page.click('#menu-list a[href^="/help"]'); await page.waitForURL('**/help/**'); const where = await atSection(page, key); if (where) bad.push(`${key}: ${where}`); };
  const sameTab = ['/status', '/memory', '/workplans', '/users', '/code-review', '/claude-config'];
  for (const key of sameTab) { await page.goto(BASE + key); await page.waitForSelector('#menu-list a[href^="/help"]', { state: 'attached' }); await go(key); }
  ok(!bad.length && ctx.pages().length === 1, `${name}: Help on ${sameTab.length} pages opens their section in the same tab`, bad.join(' | '));
  await page.click('#back'); await page.waitForURL('**/claude-config');
  ok(true, `${name}: ← Back returns to the page`);

  bad.length = 0;
  const tabs = Object.keys(HELP).filter((k) => k.startsWith('/settings#')).map((k) => k.split('#')[1]);
  for (const tab of tabs) { await page.goto(`${BASE}/settings`); await page.click(`.tabs .tab[data-tab="${tab}"]`); await go(`/settings#${tab}`); }
  ok(tabs.length === 5 && !bad.length, `${name}: every tab of Settings opens its own section`, bad.join(' | '));

  await page.goto(`${BASE}/terminal`);
  const link = await page.evaluate(() => { const a = /** @type {HTMLAnchorElement} */ (document.querySelector('#menu-list a[href^="/help"]')); return `${a.getAttribute('href')} ${a.target}`; });
  ok(link === `/help/${HELP['/terminal']} _blank`, `${name}: from the terminal in a new tab`, link);
  await ctx.close();
}

// ---------- the chat: a new tab, the message stays, Back closes the tab ----------
async function checkChat(viewport) {
  const [name] = viewport, { ctx } = await context(viewport), { page, problems } = await openChat(ctx);
  await page.fill('#text', DRAFT);
  await page.click('#menu-button');
  const help = await newTab(ctx, () => page.click('#menu-list a[href^="/help"]'));
  const where = await atSection(help, '/');
  ok(!where, `${name}: Help in the chat opens its section in a new tab`, where);
  ok(await page.inputValue('#text') === DRAFT && page.url() === `${BASE}/#g=c1`, `${name}: the half typed message stays`, page.url());
  ok(await help.evaluate(() => window.opener === null), `${name}: the Help tab holds no grip on the chat`);
  await help.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.help-around a[rel=next]')).click());
  await help.waitForURL('**/managing-chats');
  await help.waitForFunction(() => document.querySelector('#menu-list a[href="/help"]'));
  await pressBack(help);
  ok(await closed(help) && await page.inputValue('#text') === DRAFT, `${name}: ← Back in that tab closes it, also after another chapter`);

  // A tab that was not opened by Steward (an address typed by hand) goes to the chat instead.
  const typed = await ctx.newPage(); await typed.goto(`${BASE}/help/settings`); await typed.waitForFunction(() => document.querySelector('#menu-list a[href="/help"]'));
  await typed.click('#back'); await typed.waitForURL((u) => u.pathname === '/');
  ok(!typed.isClosed(), `${name}: ← Back in a Help tab opened by hand goes to the chat`);
  await typed.close();

  await page.bringToFront();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Help');
  const row = page.locator('dialog[open] [role="option"]').filter({ hasText: /^Help/ }).first();
  await row.waitFor({ timeout: 3000 });
  const fromPalette = await newTab(ctx, () => row.click()), there = await atSection(fromPalette, '/');
  ok(!there && await page.inputValue('#text') === DRAFT, `${name}: Help in the palette does the same`, there);
  ok(!problems.length, `${name}: chat without script or policy error`, problems.slice(0, 3).join(' | '));
  await ctx.close();
}

// ---------- the ? of a window ----------
// Where every button of the window is with and without the ?, and what the ? covers.
const layout = (page, win) => page.evaluate(async (id) => {
  const el = document.getElementById(id);
  await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))); // the window has stopped growing
  const mark = /** @type {HTMLElement} */ (el.querySelector('.help-mark')), card = el.querySelector('.window-card');
  const buttons = () => [...el.querySelectorAll('button, input, summary')].filter((b) => b.getClientRects().length).map((b) => ({ name: b.id || b.className || b.tagName, box: b.getBoundingClientRect() }));
  const withMark = buttons(), m = mark.getBoundingClientRect(), edge = Number.parseFloat(getComputedStyle(mark, '::after').top) + Number.parseFloat(getComputedStyle(mark).borderTopWidth); // negative: the target for a finger is larger
  const covered = withMark.filter(({ box: b }) => m.left + edge < b.right && m.right - edge > b.left && m.top + edge < b.bottom && m.bottom - edge > b.top).map((b) => b.name);
  mark.style.setProperty('display', 'none'); const without = buttons(); mark.style.removeProperty('display');
  const place = ({ name, box: b }) => `${name} ${[b.left, b.top, b.right, b.bottom].map(Math.round)}`;
  const moved = withMark.map((b, i) => [place(b), place(without[i])]).filter(([a, b]) => a !== b).map((x) => x.join(' was '));
  const c = card.getBoundingClientRect();
  return { moved, covered, n: withMark.length, target: m.width - 2 * edge, inside: m.left >= c.left && m.right <= c.right && m.top >= c.top, wide: card.scrollWidth - card.clientWidth };
}, win);
async function checkMark(page, ctx, name, win, key) {
  const l = await layout(page, win);
  ok(l.n > 0 && !l.moved.length && !l.covered.length && l.inside && l.wide <= 0 && l.target >= 44, `${name}: the ? moves and covers no button and is large enough`, JSON.stringify(l));
  await shot(page, name.replace(/\W+/g, '-'));
  const help = await newTab(ctx, () => page.locator(`#${win} .help-mark`).click()), where = await atSection(help, key);
  ok(!where, `${name}: the ? opens its section in a new tab`, where);
  await help.close(); await page.bringToFront();
  ok(await page.evaluate((id) => !document.getElementById(id).classList.contains('hidden'), win), `${name}: the window is still open`);
}
async function checkWindows([name, viewport], language) {
  const label = `${name} ${viewport.width} ${language}`;
  for (const [what, ask, key] of /** @type {[string, any, string][]} */ ([['permission', request, 'permission'], ['plan', planRequest, 'permission-plan']])) {
    const { ctx, posts, touch } = await context([name, viewport], { permissions: [ask], language }), { page, problems } = await openChat(ctx, '#permission:not(.hidden)');
    await page.waitForTimeout(SETTLE_MS * 4); // past the moment in which the buttons ignore a click
    await checkMark(page, ctx, `${label} ${what}`, 'permission', key);
    if (touch) { const tab = await newTab(ctx, () => page.locator('#permission .help-mark').tap()); await tab.close(); }
    await page.locator('#permission .help-mark').focus();
    const tab = await newTab(ctx, () => page.keyboard.press('Enter')); await tab.close();
    await page.locator('#permission .help-mark').focus();
    await page.keyboard.press(' '); await page.waitForTimeout(SETTLE_MS);
    ok(decided(posts) === 0 && await page.isVisible('#permission'), `${label} ${what}: click, tap, Enter and Space on the ? answer nothing`, JSON.stringify(posts));
    ok(!problems.length, `${label} ${what}: no script or policy error`, problems.slice(0, 3).join(' | '));
    if (what === 'permission') { await page.locator('#allow').click(); await page.waitForTimeout(SETTLE_MS); ok(decided(posts) === 1, `${label}: Allow still answers after the ?`); }
    await ctx.close();
  }
  const { ctx } = await context([name, viewport], { language }), { page } = await openChat(ctx);
  await page.fill('#text', DRAFT);
  await page.evaluate(async () => (await import(/** @type {any} */ ('/static/js/chat-context.js'))).contextCard());
  await checkMark(page, ctx, `${label} context`, 'context-card', 'context');
  await page.locator('#context-card .close').click();
  await page.evaluate(async ([js, plan]) => { await (await import(js)).accessWindow(plan); }, ['/static/js/chat-access.js', PLAN]);
  await checkMark(page, ctx, `${label} access`, 'access', 'access');
  ok(await page.inputValue('#text') === DRAFT, `${label}: the half typed message stays`);
  await ctx.close();
}

// ---------- side by side ----------
async function checkSplit() {
  const { ctx } = await context(VIEWPORTS[0], { permissions: [request] }), page = await ctx.newPage();
  await page.goto(`${BASE}/split`);
  await page.waitForSelector('iframe.panel-frame');
  await page.click('#menu-button');
  const help = await newTab(ctx, () => page.click('#menu-list a[href^="/help"]')), where = await atSection(help, '/split');
  ok(!where && new URL(page.url()).pathname === '/split', 'side by side: Help opens its section in a new tab', where);
  await help.close();
  // The ? inside a panel leaves the panel alone and opens a tab too.
  await page.goto('about:blank'); await page.goto(`${BASE}/split`);
  const panel = page.frameLocator('iframe.panel-frame').first();
  await page.waitForSelector('iframe.panel-frame');
  await page.evaluate(() => { const f = /** @type {HTMLIFrameElement} */ (document.querySelector('iframe.panel-frame')); f.src = '/?panel=1#g=c1'; });
  await panel.locator('#messages .message.user').waitFor({ state: 'attached', timeout: 6000 });
  const tab = await newTab(ctx, () => panel.locator('#permission .help-mark').click()), there = await atSection(tab, 'permission');
  ok(!there && await panel.locator('#permission').isVisible(), 'side by side: the ? in a panel opens a new tab and the request stays', there);
  await pressBack(tab);
  ok(await closed(tab), 'side by side: ← Back closes that tab');
  await ctx.close();
}

// Every check has its own contexts, so they run side by side.
await Promise.all([...VIEWPORTS.flatMap((v) => [checkPages(v), checkChat(v), checkWindows(v, 'en'), checkWindows(v, 'nl')]),
  checkWindows(['phone', { width: NARROW, height: 640 }], 'nl'), checkSplit()]);
await browser.close();
finish();
