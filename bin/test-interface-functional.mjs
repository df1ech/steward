#!/usr/bin/env node
// Browser test for release 1.77 (functional interface fixes), at 360 and 1000 px with a stub API:
// #259 Escape closes only the top layer (a fork tree / net diff never denies a pending permission request),
// #260 the repo view closes with Escape and a backdrop click, #258 a chat's draft stays with its chat,
// #257 a language switch leaves the other selects alone, #263 the send-later button sits on the button row and its
// popup closes, #264 the slash menu stays above the large editor, #265 only one '@' menu at a time.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const conv = (id, title) => ({ ...stubConversation, id, title });
const chat = (id, text) => ({
  conversation: conv(id, id === 'c1' ? 'Stub chat' : 'Second'), workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [],
  permissions: id === 'c1' ? [{ id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'ls /tmp' }, machine: 'example.lan', caption: 'List files', uncertain: false }] : [],
  messages: [{ id: `m-${id}`, role: 'user', text, time: now - 2000 }],
});
const api = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }, { id: 'c2', title: 'Second', status: 'done', created: now - 5, updated: now - 5, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': chat('c1', 'Hello one'),
  '/api/conversations/c2': chat('c2', 'Hello two'),
  '/api/conversations/c1/draft': { text: '' },
  '/api/conversations/c2/draft': { text: 'draft of B' },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: ['example.lan'] } },
  '/api/usage': { limits: null },
  '/api/commands': [],
  '/api/memory': { map: 'mem', notes: [] },
  '/api/git/repos': { dirs: ['/srv/repo'] },
  '/api/git/changes': { files: [], status: [], hidden: 0 },
};
const JS = '/static/js/'; // the page's module URLs: they exist in the page, not on this disk
const browser = await chromium.launch();
const visible = (page, sel) => page.locator(sel).isVisible();

for (const width of [360, 1000]) {
  const w = `w${width}`;
  const posts = [];
  const ctx = await stubbedContext(browser, api, posts, { width, height: 800 });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => document.querySelector('.connection')?.classList.add('hidden'));
  // The permission shows as soon as the data is there; wait until every module of the page has run.
  await page.evaluate(async (js) => { for (const m of ['fork-tree', 'net-diff', 'chat-profiles', 'repo-view', 'chat-later']) await import(`${js}${m}.js`); }, JS);
  await page.bringToFront();
  await page.focus('#text');
  const denied = () => posts.some(([m, u, b]) => m === 'POST' && u === '/api/permission/p1' && b.includes('"allow":false'));

  // #259: windows that are not in the old WINDOWS list close alone, the permission request stays
  for (const id of ['fork-tree', 'net-diff']) {
    await page.evaluate((i) => document.getElementById(i).classList.remove('hidden'), id);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    const state = [await visible(page, `#${id}`), await visible(page, '#permission'), denied()];
    ok(!state[0] && state[1] && !state[2], `${w}: Escape closes #${id} and does not deny the permission`, `open/permission/denied ${state}`);
  }
  await page.evaluate(async (js) => { (await import(`${js}chat-profiles.js`)).showProfiles(); }, JS);
  await page.waitForTimeout(100);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  ok(!(await visible(page, '.window:has(#profile-name)')) && !denied(), `${w}: Escape closes the profiles window without denying`);

  // #260: repo view (⋯ menu entry), Escape and backdrop click
  await page.waitForSelector('#action-repo-view', { state: 'attached', timeout: 3000 }).catch(() => {});
  for (const how of ['escape', 'backdrop']) {
    await page.evaluate(() => document.getElementById('action-repo-view').click());
    await page.waitForTimeout(500);
    const open = await visible(page, '#repo-view');
    if (how === 'escape') await page.keyboard.press('Escape'); else await page.mouse.click(4, 400);
    await page.waitForTimeout(500);
    ok(open && !(await visible(page, '#repo-view')) && !denied(), `${w}: the repo view closes with ${how} (permission untouched)`, `open=${open} still=${await visible(page, '#repo-view')} denied=${denied()}`);
  }

  // #263: send later
  await page.focus('#text');
  await page.waitForTimeout(400);
  const box = async (sel) => page.locator(sel).boundingBox();
  const later = await box('#later'), send = await box('#send');
  ok(later && send && Math.abs(later.y + later.height / 2 - (send.y + send.height / 2)) < 6, `${w}: the send-later button is on the row of the send button`, JSON.stringify({ later, send }));
  const closes = [];
  for (const how of ['outside click', 'Escape', 'chat switch']) {
    await page.evaluate(() => document.getElementById('later').click());
    await page.waitForTimeout(200);
    const open = await visible(page, '#later-pop');
    if (how === 'outside click') await page.mouse.click(width / 2, 120);
    else if (how === 'Escape') await page.keyboard.press('Escape');
    else await page.evaluate(() => document.dispatchEvent(new CustomEvent('steward:chat-open', { detail: { id: 'c2' } })));
    await page.waitForTimeout(500);
    closes.push(`${how}:${open}/${!(await visible(page, '#later-pop'))}`);
  }
  ok(closes.every((c) => c.endsWith('true/true')), `${w}: the send-later popup opens and closes on outside click, Escape and chat switch`, closes.join(' '));
  ok(!denied() && await visible(page, '#permission'), `${w}: ... and Escape on the popup left the permission alone`);
  const zl = await page.evaluate(() => getComputedStyle(document.getElementById('later-pop')).zIndex);
  ok(Number(zl) > 0, `${w}: the popup has a z-index`, zl);

  // #258: drafts per chat
  await page.fill('#text', 'text typed in A');
  await page.evaluate(() => document.querySelector('#text').dispatchEvent(new Event('input')));
  await page.evaluate(async (js) => { (await import(`${js}chat-core.js`)).act.open('c2'); }, JS);
  await page.waitForFunction(() => /** @type {HTMLTextAreaElement} */ (document.querySelector('#text')).value === 'draft of B', null, { timeout: 4000 }).catch(() => {});
  const inB = await page.inputValue('#text');
  const saved = await page.evaluate(() => localStorage.getItem('steward-draft-c1'));
  ok(inB === 'draft of B' && JSON.parse(saved || '{}').text === 'text typed in A', `${w}: chat B shows its own draft and A keeps its own`, JSON.stringify({ inB, saved }));
  await page.fill('#text', '');
  await page.evaluate(() => document.querySelector('#text').dispatchEvent(new Event('input')));

  // #265: one '@' menu at a time
  await page.fill('#text', '@e');
  await page.evaluate(() => document.querySelector('#text').dispatchEvent(new Event('input')));
  await page.waitForTimeout(700);
  const both = await page.evaluate(() => [...document.querySelectorAll('#mention:not(.hidden), #chatref:not(.hidden)')].map((e) => e.id).join());
  ok(both === 'mention', `${w}: only the mention menu is open after '@e'`, both);
  await page.fill('#text', '');
  await page.evaluate(() => document.querySelector('#text').dispatchEvent(new Event('input')));

  // #264: the menus above the large editor; #450: an open permission request (p1) above both
  await page.evaluate(() => {
    document.body.classList.add('composer-big');
    const s = document.getElementById('slash'); s.classList.remove('hidden');
    const b = document.createElement('button'); b.type = 'button'; b.className = 'slash-item'; b.textContent = '/stub'; s.replaceChildren(b);
  });
  await page.waitForTimeout(200);
  const onTopOfMenu = () => page.evaluate(() => { const r = document.querySelector('#slash .slash-item').getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e?.closest('#slash, #permission')?.id; });
  ok(await onTopOfMenu() === 'permission', `${w}: the permission window is on top of the slash menu and the large editor`, await onTopOfMenu());
  await page.evaluate(() => document.getElementById('permission').classList.add('hidden'));
  await page.waitForTimeout(700); // the window fades out
  ok(await onTopOfMenu() === 'slash', `${w}: the slash menu is on top of the large editor`, await onTopOfMenu());
  ok(problems.length === 0, `${w}: no script errors`, problems.join(' | ').slice(0, 200));
  await ctx.close();
}

// #257 on the settings page
for (const width of [360, 1000]) {
  const ctx = await stubbedContext(browser, api, [], { width, height: 800 });
  const page = await ctx.newPage();
  await page.goto('http://stub.test/settings');
  await page.waitForSelector('#theme', { state: 'attached', timeout: 4000 }).catch(() => {});
  const r = await page.evaluate(async (js) => {
    const { setLanguage, translatePage } = await import(`${js}language.js`);
    const sels = [.../** @type {NodeListOf<HTMLSelectElement>} */ (document.querySelectorAll('select.large'))].filter((s) => s.id !== 'language');
    const before = sels.map((s) => s.selectedIndex);
    setLanguage('nl'); setLanguage('en'); translatePage?.();
    return { n: sels.length, before, after: sels.map((s) => s.selectedIndex), lang: /** @type {HTMLSelectElement} */ (document.getElementById('language')).value };
  }, JS);
  ok(r.n >= 13 && r.before.every((v, i) => v === r.after[i]) && r.lang === 'en', `w${width}: a language switch leaves the other selects selected`, JSON.stringify(r));
  await ctx.close();
}
await browser.close();
finish();
