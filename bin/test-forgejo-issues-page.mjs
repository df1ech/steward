#!/usr/bin/env node
// Browser test for the Forgejo issues panel (public/js/issues-list.js, #116) and the answer check (public/js/answer-check.js,
// #107), desktop and phone: issue text is shown as text only (no HTML, no script), comment/close only for an admin, starting a
// chat hands the quoted draft over to the new chat, the dialog fits a phone screen, and the verdict badge shows.
// requires: playwright
// Uses a stub API, no running Steward needed. Usage: node bin/test-forgejo-issues-page.mjs
import './fixtures/env.mjs';
import { loadChromium, staticResponse, reporter } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const XSS = '<img src=x onerror="window.__pwned=1">';
const ISSUE = { number: 5, title: `Broken ${XSS}`, state: 'open', labels: ['bug'], user: 'eve', comments: 1, updated: '', url: 'http://forgejo.test/i/5' };
const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/static/style.css"></head>
<body data-role="ROLE"><div id="menu"><span class="menu-language"></span></div><div id="msg" class="message"></div>
<script type="module">
import { addMenuButtons } from '/static/js/issue.js';
import { checkButton } from '/static/js/answer-check.js';
window.__ready = (async () => {
  await addMenuButtons(document.getElementById('menu'));
  const d = document.getElementById('msg'); const bar = document.createElement('div'); bar.className = 'bar';
  bar.append(checkButton({ id: 11, role: 'assistant', text: 'x', details: {} }, 'c1', (el) => d.insertBefore(el, bar))); d.append(bar);
  const d2 = document.createElement('div'); d2.id = 'stored'; document.body.append(d2);
  d2.append(checkButton({ id: 12, role: 'assistant', text: 'y', details: { check: { verdict: 'false', text: 'Wrong port. ' + ${JSON.stringify(XSS)} } } }, 'c1', (el) => d2.append(el)));
})();
</script></body></html>`;

// The stub API and the static files of public/; `calls` records the API requests.
function answer(r, role, calls, broken) {
  const p = new URL(r.request().url()).pathname;
  const json = (o) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
  if (p === '/t.html') return r.fulfill({ status: 200, contentType: 'text/html', body: PAGE.replace('ROLE', role) });
  if (!p.startsWith('/api/')) { const s = staticResponse(p); return s ? r.fulfill(s) : r.fulfill({ status: 404, body: '' }); }
  calls.push(`${r.request().method()} ${p}`);
  const issue = { ...ISSUE, body: `Body ${XSS}\nline two`, comments: broken ? [] : [{ user: 'mallory', body: `C ${XSS}`, created: '' }], commentsError: broken };
  const api = {
    '/api/issues/config': { enabled: true, repos: ['projecten/steward', 'projecten/tools'], defaultRepo: 'projecten/steward' },
    '/api/forgejo-issues': { repo: 'projecten/steward', state: 'open', page: 1, issues: [ISSUE] },
    '/api/forgejo-issues/5': { repo: 'projecten/steward', issue },
    '/api/forgejo-issues/5/chat': { id: 'new-chat', text: '> quoted draft' },
  };
  // #825: the comment went out, closing did not.
  if (p.endsWith('/close') && calls.halfClose) return json({ repo: 'projecten/steward', number: 5, comment: {}, closeError: 'HTTP 500' });
  if (p.endsWith('/check')) return json({ verdict: 'partly', text: 'Half right.\nVERDICT: partly', time: 1 });
  return json(Object.hasOwn(api, p) ? api[p] : {});
}

const openIssue = async (page) => {
  // The stub page has no real menu: the item is clicked directly (its place in the real menu: bin/test-role-pages.mjs).
  await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.menu-forgejo-issues')).click());
  await page.waitForSelector('#fi-list .fi-item'); await page.click('#fi-list .fi-item');
  await page.waitForSelector('#fi-detail:not(.hidden) .fi-body');
};

async function checkDetail(page, role, label, calls) {
  ok((await page.textContent('#fi-list .fi-item')).includes('<img'), `${label}: issue title shown as text`);
  const st = await page.evaluate(() => ({
    imgs: document.querySelectorAll('#fi-dialog img').length, pwned: Boolean(/** @type {any} */ (window).__pwned),
    admin: Boolean(document.getElementById('fi-comment')), docSW: document.documentElement.scrollWidth, vw: innerWidth,
    card: document.querySelector('#fi-dialog .issue-card').getBoundingClientRect().right <= innerWidth + 1,
    body: document.querySelector('#fi-detail .fi-body').textContent,
  }));
  ok(st.imgs === 0 && !st.pwned && st.body.includes('<img'), `${label}: body and comments are text, no HTML runs`, JSON.stringify({ imgs: st.imgs, pwned: st.pwned }));
  ok(st.admin === (role === 'admin'), `${label}: comment/close ${role === 'admin' ? 'shown to admin' : 'hidden for a user'}`);
  ok(st.docSW <= st.vw + 1 && st.card, `${label}: dialog fits the screen`, `${st.docSW} vs ${st.vw}`);
  if (role !== 'admin') return;
  calls.halfClose = true;
  await page.fill('#fi-comment-text', 'half');
  await page.click('#fi-shut');
  await page.waitForFunction(() => /not closed|niet gesloten/.test(document.getElementById('fi-status').textContent));
  ok(await page.inputValue('#fi-comment-text') === '' && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: a half failure is said and the comment box is empty`);
  calls.halfClose = false;
  await page.fill('#fi-comment-text', 'done');
  await page.click('#fi-shut');
  await page.waitForFunction(() => /closed|gesloten/i.test(document.getElementById('fi-status').textContent));
  ok(calls.includes('POST /api/forgejo-issues/5/close'), `${label}: close goes to the server`);
}

async function checkAnswer(page, label) {
  ok(await page.evaluate(() => document.querySelector('#stored .answer-check.verdict-false') !== null && !document.querySelector('#stored img')), `${label}: stored verdict badge shown, text only`);
  await page.click('#msg .answer-check-button');
  await page.waitForSelector('#msg .answer-check.verdict-partly');
  ok(await page.evaluate(() => document.querySelector('#msg .answer-check').nextElementSibling?.className === 'bar'), `${label}: badge placed above the bar`);
}

// #419: comments that could not be read are reported, not shown as none.
async function checkCommentsError(viewport, label) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport });
  await ctx.route('**/*', (r) => answer(r, 'user', [], true));
  const page = await ctx.newPage();
  await page.goto('http://x.test/t.html');
  await page.evaluate(() => /** @type {any} */ (window).__ready);
  await openIssue(page);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(await page.locator('.fi-comments-error').isVisible() && over <= 1, `${label}: unreadable comments are reported`);
  await browser.close();
}

async function run(role, viewport, label) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 800 });
  const calls = [];
  await ctx.route('**/*', (r) => answer(r, role, calls));
  const page = await ctx.newPage();
  await page.goto('http://x.test/t.html');
  await page.evaluate(() => /** @type {any} */ (window).__ready);
  ok(await page.locator('.menu-forgejo-issues').count() === 1, `${label}: menu item present`);
  await openIssue(page);
  await checkDetail(page, role, label, calls);
  await page.click('#fi-close');
  await checkAnswer(page, label);
  // Start chat: the draft waits in sessionStorage for the new chat, the page goes to it.
  await openIssue(page);
  await Promise.all([page.waitForURL(/#g=new-chat/), page.click('#fi-chat')]);
  ok(await page.evaluate(() => sessionStorage.getItem('steward-handoff-new-chat')) === '> quoted draft', `${label}: chat draft handed over`);
  await browser.close();
}

await run('user', { width: 1280, height: 800 }, 'desktop user');
await run('admin', { width: 1280, height: 800 }, 'desktop admin');
await run('user', { width: 375, height: 740 }, 'phone user');
await run('admin', { width: 375, height: 740 }, 'phone admin');
await checkCommentsError({ width: 1280, height: 800 }, 'desktop');
await checkCommentsError({ width: 375, height: 740 }, 'phone');
finish();
