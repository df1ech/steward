#!/usr/bin/env node
// Layout, phone and search-jump faults of the 1.93 audit, checked in a real browser with a stub API.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, openStubChat, reporter, stubbedContext, stubConversation, watchProblems } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const rich = 'Task:\n\n- [ ] open task\n\n| Machine | Host | Port | Role | Status | Note |\n|---|---|---|---|---|---|\n| proxmox | 192.0.2.10 | 8006 | hypervisor | running | main |\n';
const messages = [{ id: 1, role: 'user', text: 'needle here', time: now - 90_000, details: { uuid: 'u1' } },
  ...Array.from({ length: 80 }, (_, i) => ({ id: i + 2, role: i % 2 ? 'user' : 'assistant', text: i === 78 ? rich : `message ${i}\n\nsecond line\n\nthird line`, time: now - 80_000 + i, details: { uuid: `u${i + 2}` } }))];
const plan = { name: 'p.md', title: 'Plan P', text: '# Work plan: P\n\n- [ ] 1. first\n  Model: opus\n  Na: geen\n', masked: false, changed: now, points: [{ number: 1, ready: false, title: '1. first', state: 'open', outcome: null, rule: '', sub: null }], status: 'busy', runStatus: null, parent: null, started: null, versions: [], lint: [] };
const chat = { ...stubConversation, title: 'A chat with a fairly long title', updated: now, created: now, status: 'done' };
const routes = (role = 'admin') => ({
  '/api/me': { role, name: role },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] }, time_zone: 'Europe/Amsterdam' },
  '/api/conversations': { conversations: [{ ...chat, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/chat-seen': { unseen: [], subs: {} }, '/api/chat-profiles': { profiles: [] }, '/api/conversations/c1/later': { items: [] },
  '/api/chat-tags': { tags: { c1: ['homelab', 'network'] } },
  '/api/conversations/c1': { conversation: chat, workplan: null, messages, permissions: [], status: 'done', activity: '', queue: [], tasks: [], todos: [] },
  '/api/pending': { items: [] },
  '/api/workplan-panel/p.md': plan,
  '/api/workplan-panel': { map: '/plans', plans: [] },
  '/api/users': { users: [{ name: 'a-rather-long-user-name', role: 'user', disabled: false, passkeys: 2, sessions: 14 }] },
  '/api/status': { checks: [{ id: 'data', name: 'Data', state: 'ok', detail: `/var/lib/steward/${'x'.repeat(90)}` }], time: now, backup: { active: false } },
  '/api/events': { rows: [], kinds: [] },
});
const DESKTOP = { width: 1280, height: 800 }, PHONE = { width: 390, height: 780 };
const browser = await chromium.launch();
async function open(url, viewport, role = 'admin', extra = {}) {
  const ctx = await stubbedContext(browser, routes(role), [], viewport, extra);
  const page = await ctx.newPage();
  const problems = watchProblems(page);
  await page.goto(`http://stub.test${url}`);
  await page.waitForTimeout(500);
  return { ctx, page, problems };
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  const c = await open('/#g=c1', viewport, 'user');
  await c.page.waitForSelector('#messages table', { state: 'attached', timeout: 5000 }).catch(() => {});
  ok(await c.page.evaluate(() => getComputedStyle(document.getElementById('new')).display !== 'none'), `${name}: role user has "+ New chat" (#478)`);
  const m = await c.page.evaluate(() => {
    const box = document.querySelector('#messages li input[type=checkbox]'), cell = document.querySelector('#messages td');
    return { box: box?.getBoundingClientRect().width, cell: cell?.getBoundingClientRect().height, line: cell ? parseFloat(getComputedStyle(cell).lineHeight) : 0 };
  });
  ok(m.box > 0 && m.box < 30, `${name}: a task list box is small (#474)`, String(m.box));
  ok(m.cell > 0 && m.cell < m.line * 2, `${name}: a table word stays whole (#480)`, `${m.cell} / ${m.line}`);
  // #344: a jump to a hit far above stays there.
  const seen = await c.page.evaluate(async (js) => {
    const { jumpTo } = await import(js);
    const box = document.getElementById('messages');
    jumpTo(1, false);
    await new Promise((r) => setTimeout(r, 1500));
    const e = box.querySelector('[data-id="1"]').getBoundingClientRect(), b = box.getBoundingClientRect();
    return e.bottom > b.top && e.top < b.bottom;
  }, '/static/js/chat-open.js');
  ok(seen, `${name}: the search hit stays in view (#344)`);
  ok(c.problems.length === 0, `${name} chat: no script errors`, c.problems.join(' | ').slice(0, 200));
  await c.ctx.close();

  for (const url of ['/status.html', '/users.html']) {
    const p = await open(url, viewport);
    ok(await overflow(p.page) <= 0, `${name} ${url}: not wider than the screen (#475)`, String(await overflow(p.page)));
    ok(await p.page.locator('.page-nav .bell-button.global.docked').count() === 1, `${name} ${url}: the bell sits next to the menu (#642)`);
    ok(await p.page.locator('#menu-list a[href="/workplans"]').count() === 1, `${name} ${url}: the menu has its pages`);
    ok(p.problems.length === 0, `${name} ${url}: no script errors`, p.problems.join(' | ').slice(0, 200));
    await p.ctx.close();
  }
}
{
  const w = await open('/workplans.html#p.md', DESKTOP);
  await w.page.waitForSelector('#plan-box:not(.hidden)', { timeout: 5000 }).catch(() => {});
  const m = await w.page.evaluate(() => ({ pad: getComputedStyle(document.querySelector('.card.wide')).paddingLeft, start: /** @type {HTMLButtonElement} */ (document.getElementById('start')).disabled, lines: document.querySelectorAll('#format li br').length }));
  ok(m.pad === '24px', 'work plans: the page card keeps its margin (#477)', m.pad);
  ok(m.start, 'work plans: Start is off while the plan runs (#645)');
  ok(m.lines >= 1, 'work plans: detail lines stand under each other (#646)', String(m.lines));
  await w.ctx.close();

  const c = await open('/#g=c1', DESKTOP);
  const title = await c.page.evaluate(() => document.querySelector('.conversation.active .name')?.getBoundingClientRect().width || 0);
  ok(title >= 60, 'the open chat keeps its title next to the labels (#476)', String(title));
  await c.page.click('#menu-button');
  await c.page.click('#actions-button');
  ok(await c.page.evaluate(() => document.getElementById('menu-list').classList.contains('hidden') && !document.getElementById('actions-list').classList.contains('hidden')), 'one menu at a time (#641)');
  await c.page.click('#actions-button');
  ok(await c.page.evaluate(() => getComputedStyle(document.getElementById('actions-list')).pointerEvents === 'none'), 'a closing menu takes no clicks (#454)');
  const gap = await c.page.evaluate(() => {
    const bar = document.getElementById('connection'); bar.classList.remove('hidden');
    return document.querySelector('header.head').getBoundingClientRect().top - bar.getBoundingClientRect().bottom;
  });
  ok(gap >= -0.5, '"Connection lost" does not cover the header (#638)', String(gap));
  await c.ctx.close();

  // #640: phone in landscape with the keyboard up.
  const l = await openStubAt({ width: 780, height: 200 });
  const send = await l.page.evaluate(() => document.getElementById('send').getBoundingClientRect().bottom);
  ok(send <= 200, 'landscape with keyboard: the send button is on screen (#640)', String(send));
  await l.ctx.close();
}
async function openStubAt(viewport) {
  const ctx = await stubbedContext(browser, routes(), [], viewport);
  const page = await ctx.newPage();
  await openStubChat(page);
  await page.waitForTimeout(400);
  return { ctx, page };
}
// #452: the offline page is styled from the files the service worker keeps.
{
  const o = await open('/static/offline.html', PHONE);
  ok(await o.page.evaluate(() => getComputedStyle(document.querySelector('.card')).borderTopWidth === '1px' && !!document.documentElement.dataset.theme), 'offline page: style sheet and theme');
  await o.ctx.close();
}
await browser.close();
finish();
