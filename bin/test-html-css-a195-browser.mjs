#!/usr/bin/env node
// HTML, CSS and phone faults of the 1.95 audit in a real browser with a stub API: the large editor and what lies over it
// (#715), Escape and focus of the bell (#716, #867), the chosen row of the command palette (#862), reduced motion (#865),
// shortcuts and numbers (#866, #870), users on the phone (#734), the log line, sub-chat titles, form fields, the loading
// state and task boxes (#895, #899, #900, #901, #902).
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, openStubChat, listingReporter, stubbedContext, stubConversation, watchProblems, VIEWPORTS, staticResponse, shotPath } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = listingReporter(300);
const now = Date.now();
const chat = { ...stubConversation, status: 'done', updated: now, created: now };
const messages = [{ id: 'u1', role: 'user', text: 'hello', time: now - 9000 },
  { id: 'a1', role: 'assistant', text: 'List:\n\n- [ ] open task\n- [x] done task\n', time: now - 8000, details: { uuid: 'x' } }];
const row = (id, title, more = {}) => ({ id, title, status: 'done', created: now, updated: now, fixed: 0, archived: 0, ...more });
const item = { key: 'permission:p1', kind: 'permission', id: 'p1', conversation: 'c2', title: '▸ item 2: second', text: 'run a command', detail: 'ls', whole: true, actions: ['allow', 'deny'] };
const full = { key: 'full:c3', kind: 'full', conversation: 'c3', title: 'Full chat', context: 123456, actions: ['further'] };
const api = {
  '/api/me': { role: 'admin', name: 'boss' },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/conversations': { conversations: [row('c1', 'Stub chat'), row('c2', '▸ item 2: second'), row('c4', '▸ punt 3+4: older')], archived: 0, more: false },
  '/api/conversations/c1': { conversation: chat, workplan: null, messages, permissions: [], status: 'done', activity: '', queue: [], tasks: [], todos: [] },
  '/api/pending': { items: [item, full] },
  '/api/conversations/c1/outline': { items: [] },
  '/api/issues/config': { enabled: true, repos: ['a/b'], defaultRepo: 'a/b' },
  '/api/users': { users: [{ name: 'a-rather-long-user-name', role: 'user', disabled: false, passkeys: 2, sessions: 14 }, { name: 'boss', role: 'admin', disabled: true, passkeys: 0, sessions: 1 }] },
  '/api/status': { checks: [], time: now, backup: { active: false } },
  '/api/events': { rows: [], kinds: [] }, '/api/commands': [], '/api/window-ticket': { ticket: 'x' }, '/api/chat-seen': { unseen: [], subs: {} },
};
const browser = await chromium.launch();
async function open(url, viewport, { lang = 'en', extra = '', before = null } = {}) {
  // the site's language wins for an admin, so the stub says the same as the browser
  const ctx = await stubbedContext(browser, { ...api, '/api/settings': { ...api['/api/settings'], language: lang } }, [], viewport, extra);
  await ctx.addInitScript((l) => { try { localStorage.setItem('steward-taal', l); localStorage.setItem('steward-taal-own', '1'); } catch { /* no storage */ } }, lang);
  if (before) await before(ctx);
  const page = await ctx.newPage();
  const problems = watchProblems(page);
  if (url === '/#g=c1') await openStubChat(page); else await page.goto(`http://stub.test${url}`);
  await page.waitForTimeout(500);
  return { ctx, page, problems };
}
// Is the element what a click in its middle would hit?
const onTop = (page, selector) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return `missing ${s}`;
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return r.width && r.height && (el === hit || el.contains(hit)) ? 'yes' : `covered by ${hit?.tagName}#${hit?.id}.${hit?.className}`;
}, selector);
const reachable = async (page, label, selector) => { await page.waitForTimeout(350); const r = await onTop(page, selector); ok(r === 'yes', label, r); };
const paste = (page, text) => page.evaluate((v) => {
  const data = new DataTransfer(); data.setData('text/plain', v);
  document.getElementById('text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, text);
const bigOpen = (page) => page.evaluate(() => document.body.classList.contains('composer-big'));
const shown = (page, id) => page.evaluate((i) => !document.getElementById(i).classList.contains('hidden'), id);

// 1. The large editor (#715): what lies over it.
async function strips(page, name) {
  await page.keyboard.press('Alt+m'); // the button is away on the phone until the input box has the focus
  await paste(page, 'a long line of pasted text\n'.repeat(400));
  await reachable(page, `${name}: large editor: "Paste as text" of a long paste can be clicked`, '.toast a');
  await reachable(page, `${name}: large editor: the attachment is in view`, '#attachments .attachment .remove');
  // a message lies on top of everything until it goes; closed here so the next checks see what is under it
  await page.evaluate(() => { for (const x of document.querySelectorAll('.toast')) x.remove(); });
  await paste(page, `hidden\u200b\u202e characters`);
  await reachable(page, `${name}: large editor: the notice about hidden characters is in view`, '#paste-notice button');
  await reachable(page, `${name}: large editor: the attachment stays in view under the notice`, '#attachments .attachment .remove');
  const gap = await page.evaluate(() => document.getElementById('text').getBoundingClientRect().top - document.getElementById('attachments').getBoundingClientRect().bottom);
  await page.screenshot({ path: shotPath(`a195-big-${name}.png`) }).catch(() => {});
  ok(gap >= 0, `${name}: large editor: the text does not lie under the strips`, String(gap));
  await reachable(page, `${name}: large editor: the send button stays reachable`, '#big-button');
}
// Side panels, windows and dialogs lie above it and close first.
async function layersAbove(page, name) {
  /** @type {[string, () => Promise<any>][]} */
  const panels = [['task-panel', () => page.keyboard.press('Alt+t')], ['outline', () => page.evaluate(() => document.getElementById('action-outline').click())], ['change-panel', () => page.evaluate(() => document.getElementById('action-change').click())], ['help', () => page.keyboard.press('Control+/')]];
  for (const [panel, openIt] of panels) {
    await openIt();
    await reachable(page, `${name}: large editor: ${panel} lies above it`, `#${panel} button`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    ok(!(await shown(page, panel)) && await bigOpen(page), `${name}: large editor: Escape closes ${panel} first, the editor stays`);
  }
  await page.evaluate((m) => import(m).then((x) => x.openIssue()), '/static/js/issue.js');
  await reachable(page, `${name}: large editor: the report dialog lies above it`, '.issue-card h2');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  ok(await bigOpen(page), `${name}: large editor: Escape closes the report dialog first`);
  await page.keyboard.press('Escape');
  ok(!(await bigOpen(page)), `${name}: large editor: the next Escape closes the editor`);
}
for (const [name, viewport] of VIEWPORTS) {
  const { ctx, page, problems } = await open('/#g=c1', viewport);
  await strips(page, name);
  await layersAbove(page, name);
  // 2. Sub-chat titles (#899) and task boxes (#902)
  const names = await page.$$eval('#messages input[type=checkbox]', (l) => l.map((x) => x.getAttribute('aria-label')));
  ok(names.join() === 'Task open,Task done', `${name}: every task box of an answer has a name`, names.join());
  ok(problems.length === 0, `${name}: no script errors (chat)`, problems.join(' | ').slice(0, 300));
  await ctx.close();
}

// 3. Dutch: titles, numbers (#899, #870)
{
  const { ctx, page, problems } = await open('/#g=c1', { width: 1280, height: 800 }, { lang: 'nl' });
  const titles = await page.$$eval('#conversations .name', (l) => l.map((x) => x.textContent));
  ok(titles.includes('▸ punt 2: second') && titles.includes('▸ punt 3+4: older'), 'nl: sub-chats are called "punt" in the sidebar', titles.join(' | '));
  await page.click('.bell-button.global');
  const bell = await page.textContent('#bell-panel');
  ok(bell.includes('▸ punt 2: second') && bell.includes('123.456'), 'nl: the bell shows "punt" and a Dutch number', bell.slice(0, 200));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(400);
  ok((await page.textContent('#palette')).includes('▸ punt 2: second') && !(await page.textContent('#palette')).includes('▸ item'), 'nl: the palette shows "punt"');
  await page.keyboard.press('Escape');
  // shortcuts (#866)
  await page.keyboard.press('Control+/');
  const keys = await page.$$eval('#help-list kbd', (l) => l.map((x) => x.textContent));
  ok(keys.length > 5 && new Set(keys).size === keys.length, 'no shortcut is listed twice', keys.filter((k, i) => keys.indexOf(k) !== i).join());
  ok(await page.evaluate(() => !document.getElementById('search').title && !/Ctrl/.test(document.getElementById('search').getAttribute('aria-label'))), 'the search field does not claim Ctrl+K');
  ok(problems.length === 0, 'nl: no script errors', problems.join(' | ').slice(0, 300));
  await ctx.close();
}

// 4. The line next to "Log" (#895)
{
  const { ctx, page } = await open('/#g=c1', { width: 390, height: 780 }, { lang: 'nl' });
  const lines = await page.evaluate(async (m) => {
    const { showStatus } = await import(m);
    showStatus('busy', 'writing answer', { s: 'writing answer' });
    const server = document.getElementById('log-activity').textContent;
    showStatus('busy', 'writing answer');
    return [server, document.getElementById('log-activity').textContent];
  }, '/static/js/chat-status.js');
  ok(lines.every((x) => x && x !== 'writing answer'), 'nl: the line next to "Log" is translated', lines.join(' | '));
  await ctx.close();
}

// 5. The bell: Escape stays on the page, focus stays and comes back (#716, #867)
for (const url of ['/status', '/users', '/#g=c1']) {
  const { ctx, page } = await open(url, { width: 1280, height: 800 });
  const at = page.url();
  await page.click('.bell-button.global');
  await page.waitForTimeout(700);
  await page.focus('#bell-panel [data-act="deny"]');
  const feed = (changed) => page.evaluate(async ([m, c]) => {
    const { bellFeed, pendingNow } = await import(m);
    bellFeed(c ? pendingNow().slice(0, 1) : JSON.parse(JSON.stringify(pendingNow())));
  }, /** @type {const} */ (['/static/js/bell.js', changed]));
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-act') || document.activeElement?.id || document.activeElement?.className);
  await feed(false);
  ok(await focused() === 'deny', `${url}: an identical update keeps the focus`, await focused());
  await feed(true);
  await page.waitForTimeout(50);
  ok(['deny', 'bell-panel'].includes(await focused()), `${url}: a changed list keeps the focus in the panel`, await focused());
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  ok(page.url() === at && !(await shown(page, 'bell-panel')), `${url}: Escape closes the bell and stays on the page`, page.url());
  ok(/bell-button/.test(await focused()), `${url}: the focus goes back to the bell`, await focused());
  await ctx.close();
}

// 6. The command palette keeps the chosen row when the sources arrive (#862)
{
  let release = (_) => {};
  const held = new Promise((r) => { release = r; });
  const { ctx, page } = await open('/#g=c1', { width: 1280, height: 800 });
  await ctx.route(/\/api\/(pending|conversations\?view=active&limit=100)/, async (r) => { await held; return r.fallback(); });
  const active = () => page.textContent('#palette .palette-row.active');
  await page.keyboard.press('Control+k');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  const chosen = await active();
  release(null);
  await page.waitForFunction(() => document.querySelector('#palette')?.textContent.includes('second'), null, { timeout: 4000 }).catch(() => {});
  ok((await page.textContent('#palette')).includes('second') && await active() === chosen, 'the chosen row is still chosen after loading', `${chosen} → ${await active()}`);
  await ctx.close();
}

// 7. Reduced motion (#865): no rule of the chat page that animates for ever still does.
// In the page: the selectors that animate for ever.
function endless() {
  const rules = [...document.styleSheets].flatMap((sheet) => /** @type {any[]} */ ([...sheet.cssRules]));
  return rules.filter((r) => r.selectorText && /infinite/.test(r.style.animation || r.style.animationIterationCount)).flatMap((r) => r.selectorText.split(','));
}
// In the page: builds elements that match each selector and returns the selectors that still animate.
function stillMoving(selectors) {
  const build = (part) => {
    const plain = part.replace(/::?[\w-]+(\([^)]*\))?/g, '');
    const el = document.createElement(/^[a-z]+/.exec(plain)?.[0] || 'span');
    for (const [, c] of plain.matchAll(/\.([\w-]+)/g)) el.classList.add(c);
    const id = /#([\w-]+)/.exec(plain)?.[1]; if (id) el.id = id;
    for (const [, k, v] of plain.matchAll(/\[([\w-]+)(?:="?([^"\]]*)"?)?\]/g)) el.setAttribute(k, v || '');
    return el;
  };
  return selectors.filter((selector) => {
    const parts = selector.trim().split(/\s+/).filter((x) => x !== '>');
    const chain = parts.map(build);
    chain.reduce((host, el) => { host.append(el); return el; }, document.body);
    const moves = getComputedStyle(chain.at(-1), /::(after|before)/.exec(parts.at(-1))?.[0]).animationName !== 'none';
    chain[0].remove();
    return moves;
  });
}
{
  const { ctx, page } = await open('/#g=c1', { width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const selectors = await page.evaluate(endless);
  const out = await page.evaluate(stillMoving, selectors);
  ok(selectors.length >= 15 && selectors.some((x) => x.includes('.sub-state')) && out.length === 0, 'reduced motion stops every endless animation', `${selectors.length} rules; still moving: ${out.join(' ; ')}`);
  await ctx.close();
}

// 8. The users page: every button on the screen, fields apart (#734, #900)
for (const [name, viewport] of VIEWPORTS) {
  const { ctx, page } = await open('/users', viewport);
  const outside = await page.$$eval('#list button', (l) => l.filter((b) => { const r = b.getBoundingClientRect(), box = b.closest('.card').getBoundingClientRect(); return !r.width || r.left < box.left || r.right > box.right; }).map((b) => b.textContent));
  ok(await page.locator('#list button').count() === 6 && outside.length === 0, `${name}: users: every button is within the card`, outside.join());
  await page.screenshot({ path: shotPath(`a195-users-${name}.png`) }).catch(() => {});
  const gaps = await page.$$eval('#new-user > *', (l) => l.slice(1).map((x, i) => Math.round(x.getBoundingClientRect().top - l[i].getBoundingClientRect().bottom)));
  ok(gaps.length === 3 && gaps.every((g) => g >= 8), `${name}: users: the fields do not stick together`, gaps.join());
  if (name === 'phone') ok(await page.evaluate(() => getComputedStyle(document.querySelector('#list td[data-label]'), '::before').content.includes('Passkeys')), 'phone: a number says what it counts');
  await ctx.close();
}

// 9. Before the scripts run (#901), and small CSS points (#870)
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.route('**/*', (r) => { const p = new URL(r.request().url()).pathname; return r.fulfill(/\.js$/.test(p) ? { status: 200, contentType: 'application/javascript', body: '' } : staticResponse(p) || { status: 404, body: '' }); });
  const page = await ctx.newPage();
  await page.goto('http://stub.test/');
  const bare = await page.evaluate(() => ({
    stop: Number(getComputedStyle(document.getElementById('stop')).opacity),
    level: getComputedStyle(document.getElementById('level')).color,
    placeholder: getComputedStyle(document.getElementById('text'), '::placeholder').color,
  }));
  ok(bare.stop < 1, 'before the scripts: no full stop button', String(bare.stop));
  ok(bare.level === 'rgba(0, 0, 0, 0)' && bare.placeholder === 'rgba(0, 0, 0, 0)', 'before the scripts: no level and no English placeholder', JSON.stringify(bare));
  await ctx.close();
  const loaded = await open('/#g=c1', { width: 390, height: 780 });
  ok(await loaded.page.evaluate(() => !document.getElementById('level').hasAttribute('data-loading') && !document.getElementById('text').hasAttribute('data-untranslated')), 'afterwards both are shown');
  ok(await loaded.page.evaluate(() => getComputedStyle(document.getElementById('choices')).pointerEvents === 'none'), 'phone: the closed options panel takes no clicks');
  await loaded.page.emulateMedia({ media: 'print' });
  ok(await loaded.page.evaluate(() => { const t = document.createElement('table'); t.innerHTML = '<tr><th>a</th></tr>'; const host = document.createElement('div'); host.className = 'print'; host.append(t); document.body.append(host); return getComputedStyle(t.querySelector('th')).color; }) === 'rgb(0, 0, 0)', 'print: table heads are black');
  await loaded.ctx.close();
}
await browser.close();
finish();
