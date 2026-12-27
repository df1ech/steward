#!/usr/bin/env node
// The Help in a browser, with the real routes of lib/help.js and the server's Content-Security-Policy: no violation and no
// script error on any chapter, search and links land on the right heading, a figure opens large, ← Back leaves the Help,
// no sideways overflow on a phone, readable in both themes, and the note for a Dutch interface.
// requires: playwright
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { cspFor } from '../lib/csp.js';
import { lowContrast } from './fixtures/contrast.mjs';
import { appRoot, listingReporter, loadChromium, staticResponse, VIEWPORTS, watchProblems } from './fixtures/browser.mjs';
import { makeUser, tempData } from './fixtures/harness.mjs';
import { as, routeApp } from './fixtures/route-app.mjs';

const chromium = await loadChromium();
const { ok, finish } = listingReporter(400);
const tmp = tempData('help-browser');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { routes } = await import('../lib/help.js');
const { db } = await import('../lib/db.js');
const app = await routeApp(routes);
const ann = makeUser(db, 'ann', 'user');
const { chapters } = JSON.parse(fs.readFileSync(path.join(appRoot, 'docs', 'manual', 'help', 'index.json'), 'utf8'));
const SHOTS = process.env.STEWARD_SHOTS || '';
const BAR = 58, BASE = 'http://steward.test';

const API = { '/api/me': { role: 'user', name: 'ann' }, '/api/pending': { items: [] }, '/api/version': { version: 'x' }, '/api/commands': [], '/api/memory': { notes: [] } };
async function serve(r, language) {
  const url = new URL(r.request().url()), p = url.pathname;
  if (p === '/api/stream') return r.abort();
  if (p.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(p === '/api/settings' ? { language, role: 'user' } : API[p] ?? {}) });
  if (!p.startsWith('/help')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  const answer = await as(app, ann, 'GET', p);
  return r.fulfill({ status: answer.statusCode, headers: { 'content-type': String(answer.headers['content-type'] || 'text/plain'), 'Content-Security-Policy': cspFor(p) }, body: answer.rawPayload });
}
const browser = await chromium.launch();
async function open(viewport, address, { language = 'en', theme = 'light', touch = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch });
  await ctx.addInitScript(([l, th]) => { try { localStorage.setItem('steward-taal', l); localStorage.setItem('steward-theme', th); } catch { /* no storage */ } }, [language, theme]);
  await ctx.route('**/*', (r) => serve(r, language));
  const page = await ctx.newPage(), problems = watchProblems(page);
  await page.goto(BASE + address);
  await page.waitForFunction(() => document.querySelector('#menu-list a[href="/help"]'));
  return { page, ctx, problems };
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `help-${name}.png`) }); };
// The heading with this id stands just below the bar (or the page is at its end).
const atHeading = async (page, id) => {
  await page.waitForTimeout(250);
  return page.evaluate(([i, bar]) => {
    const h = document.getElementById(i);
    if (!h) return `no #${i} on ${location.pathname}`;
    const { top } = h.getBoundingClientRect(), end = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    return location.hash === `#${i}` && top >= bar - 1 && (top < bar + 40 || (end && top < innerHeight)) ? '' : `${location.pathname}${location.hash} top ${Math.round(top)}`;
  }, [id, BAR]);
};

// ---------- every chapter ----------
async function checkPages(page, name) {
  const bad = [];
  for (const url of ['/help', ...chapters.map((c) => `/help/${c.slug}`)]) {
    await page.goto(BASE + url);
    const r = await page.evaluate(() => {
      const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const text = document.getElementById('help-text'), limit = document.querySelector('main').getBoundingClientRect().right + 1;
      const out = [...text.querySelectorAll('*')].filter((e) => !e.closest('.table') && e.getBoundingClientRect().right > limit).map((e) => e.tagName + e.className);
      return { wide, out: out.slice(0, 3), title: document.title, links: document.querySelectorAll('#help-contents a').length };
    });
    if (r.wide > 1 || r.out.length || !/Steward$/.test(r.title) || r.links < 18) bad.push(`${url} ${JSON.stringify(r)}`);
  }
  ok(!bad.length, `${name}: no sideways overflow on any page`, bad.join(' | '));
  // Every image really decodes: load them all, not only those in view.
  await page.goto(`${BASE}/help/installation`);
  const broken = await page.evaluate(async () => {
    const images = /** @type {HTMLImageElement[]} */ ([...document.querySelectorAll('#help-text img')]);
    const state = await Promise.all(images.map((i) => { i.loading = 'eager'; return i.decode().then(() => '', () => i.src); }));
    return { n: images.length, bad: state.filter(Boolean) };
  });
  ok(broken.n > 0 && !broken.bad.length, `${name}: WebP and SVG figures are shown`, JSON.stringify(broken));
}
// ---------- jumping ----------
async function checkJumps(page, name) {
  await page.goto(`${BASE}/help/permissions-and-safety#rules-for-a-machine`);
  let where = await atHeading(page, 'rules-for-a-machine');
  ok(!where, `${name}: an address with a section opens at its heading`, where);
  await shot(page, `${name}-section`);
  await page.goto(`${BASE}/help/introduction`);
  await page.fill('#help-query', 'fork tree');
  await page.waitForSelector('#help-hits a');
  await shot(page, `${name}-search`);
  const hit = await page.evaluate(() => { const a = document.querySelector('#help-hits a'); return { href: a.getAttribute('href'), marks: document.querySelectorAll('#help-hits mark').length, count: document.getElementById('help-count').textContent }; });
  ok(/^\/help\/managing-chats#forks-and-the-fork-tree$/.test(hit.href) && hit.marks > 0 && /\d+ sections/.test(hit.count), `${name}: the search finds the section`, JSON.stringify(hit));
  await page.keyboard.press('Enter');
  await page.waitForURL('**/help/managing-chats#*');
  where = await atHeading(page, 'forks-and-the-fork-tree');
  ok(!where, `${name}: Enter opens the first hit at its heading`, where);
  await page.fill('#help-query', 'tags');
  await page.click('#help-hits a[href="/help/managing-chats#tags"]');
  where = await atHeading(page, 'tags');
  ok(!where && !(await page.isVisible('#help-results')), `${name}: a hit in the same chapter jumps there and closes the list`, where);
  await page.fill('#help-query', 'zzzqqq');
  await page.waitForFunction(() => document.getElementById('help-count').textContent === 'Nothing found.');
  await page.keyboard.press('Escape');
  ok(!(await page.isVisible('#help-results')) && /managing-chats/.test(page.url()), `${name}: Escape closes the results and stays on the page`);
}
// ---------- contents ----------
async function checkContents(page, name) {
  const phone = name === 'phone';
  if (phone) {
    ok(!(await page.isVisible('#help-contents')), 'phone: the contents are behind a button');
    await page.click('#help-contents-button');
    await shot(page, 'phone-contents');
    const small = await page.evaluate(() => [...document.querySelectorAll('.help-bar button:not(.menu-list button), .help-contents li a')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 40).map((e) => e.textContent));
    ok(!small.length, 'phone: buttons and entries are large enough to tap', small.slice(0, 4).join());
  }
  await page.click('#help-contents a[href="#searching"]');
  const where = await atHeading(page, 'searching');
  ok(!where && (!phone || !(await page.isVisible('#help-contents'))), `${name}: an entry of the contents jumps to its section`, where);
  const reachable = await page.evaluate(() => { const a = document.getElementById('help-pdf'); return a.getAttribute('href') === '/help/steward-manual.pdf' && a.hasAttribute('download'); });
  ok(reachable, `${name}: a button for the PDF`);
  await page.click('.help-around a[rel=next]');
  await page.waitForURL('**/help/writing-messages');
}
// ---------- figures, menu and Back ----------
async function checkFiguresAndMenu(page, name) {
  await page.click('#help-text figure img');
  await page.waitForSelector('dialog.lightbox[open]');
  await shot(page, `${name}-figure`);
  await page.keyboard.press('Escape');
  ok(await page.evaluate(() => !document.querySelector('dialog.lightbox').hasAttribute('open')) && /writing-messages/.test(page.url()), `${name}: a figure opens large and Escape closes only that`);
  await page.click('#menu-button');
  const menu = await page.evaluate(() => [...document.querySelectorAll('#menu-list a')].map((a) => a.getAttribute('href')));
  ok(menu.at(-1) === '/help' && !menu.includes('/settings'), `${name}: Help is in the menu, also for role user`, menu.join());
  await page.keyboard.press('Escape');
  await page.goto(`${BASE}/memory`); await page.waitForTimeout(200);
  await page.goto(`${BASE}/help/introduction`); await page.click('.help-around a[rel=next]'); await page.waitForURL('**/getting-started');
  await page.waitForFunction(() => document.querySelector('#menu-list a[href="/help"]'));
  await page.click('#back'); await page.waitForTimeout(300);
  ok(new URL(page.url()).pathname === '/memory', `${name}: ← Back goes to the page before the Help, not through its chapters`, page.url());
}
// ---------- both themes ----------
async function checkThemes(viewport, name) {
  for (const theme of ['dark', 'light']) {
    const c = await open(viewport, '/help/permissions-and-safety', { theme });
    await c.page.fill('#help-query', 'machine'); await c.page.waitForSelector('#help-hits mark');
    const low = [];
    for (const url of ['', '/help', '/help/maintenance-and-recovery']) {
      if (url) await c.page.goto(BASE + url);
      const r = await c.page.evaluate(lowContrast, ['.help-bar', '.help-columns']);
      if (r.checked < 40 || r.low.length) low.push(`${url} ${r.checked}: ${r.low.slice(0, 3).join(' | ')}`);
      if (url === '') await c.page.keyboard.press('Escape');
    }
    ok(!low.length, `${name}, ${theme}: every text has contrast >= 4.5:1`, low.join(' ; '));
    await c.page.goto(`${BASE}/help/permissions-and-safety`); await c.page.waitForTimeout(300);
    await shot(c.page, `${name}-${theme}`);
    await c.ctx.close();
  }
}
await Promise.all(VIEWPORTS.map(async ([name, viewport]) => {
  const { page, ctx, problems } = await open(viewport, '/help', { touch: name === 'phone' });
  for (const check of [checkPages, checkJumps, checkContents, checkFiguresAndMenu]) await check(page, name);
  ok(!problems.length, `${name}: no Content-Security-Policy or script error`, problems.slice(0, 3).join(' | '));
  await ctx.close();
  await checkThemes(viewport, name);
}));
// ---------- Dutch interface ----------
const nl = await open(VIEWPORTS[1][1], '/help/introduction', { language: 'nl' });
const texts = await nl.page.evaluate(() => ({ note: document.getElementById('help-english').textContent, shown: !document.getElementById('help-english').classList.contains('hidden'), button: document.getElementById('help-contents-button').textContent, lang: document.getElementById('help-text').lang, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
ok(texts.shown && texts.note === 'De handleiding is in het Engels.' && texts.button === 'Inhoud' && texts.lang === 'en' && texts.wide <= 1, 'a Dutch interface says that the manual is in English', JSON.stringify(texts));
await shot(nl.page, 'phone-dutch');
await nl.ctx.close();
const en = await open(VIEWPORTS[0][1], '/help/introduction');
ok(!(await en.page.isVisible('#help-english')), 'an English interface does not');
await shot(en.page, 'desktop-introduction');
await en.page.keyboard.press('Control+k');
await en.page.fill('#palette-input', 'Help');
ok(await en.page.evaluate(() => [...document.querySelectorAll('#palette-list .palette-title')].some((e) => e.textContent === 'Help')), 'Help is in the command palette, which also opens on this page');
await en.ctx.close();
await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
finish();
