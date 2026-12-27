#!/usr/bin/env node
// Browser test of the input and the sidebar (audit 1.95, part 11): the question card keeps its place and what was typed
// (#846), the chat list shows the newest answer and keeps an open row menu (#847), the label filter finds a tagged
// sub-chat of a collapsed chat (#848), Ctrl-C copies from any text field (#849), nothing is rebuilt under a finger
// (#851) and the small ones (#852). Against a stub API. Skipped (exit 77) without playwright.
// requires: playwright
// timeout: 240
import './fixtures/env.mjs';
import { browser, finish, later, now, ok } from './fixtures/stubbed.mjs';
import { staticResponse, stubConversation, VIEWPORTS } from './fixtures/browser.mjs';

const chat = (id, extra = {}) => ({ id, title: `Chat ${id}`, status: 'done', created: now, updated: now, fixed: 0, archived: 0, ...extra });

// over(method, path, url, body) → object | [status, object] | undefined (the default answer); may be async.
/** @typedef {(method: string, path: string, url: URL, body: string | null) => any} Answer */
async function open(viewport, over = /** @type {Answer} */ (() => undefined), { data = {}, chats = [chat('c1')] } = {}) {
  const ctx = await browser.newContext({ viewport });
  const calls = [];
  const conversation = { conversation: stubConversation, workplan: null, status: 'done', activity: '', queue: [], permissions: [], tasks: [], todos: [], messages: [{ id: 'm1', role: 'user', text: 'hello', time: now }], ...data };
  const defaults = {
    '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['alpha'] } },
    '/api/conversations/c1': conversation, '/api/usage': { limits: null }, '/api/commands': [], '/api/me': {}, '/api/window-ticket': { ticket: 'x' },
    '/api/search': { conversations: [], messages: [] }, '/api/memory': { map: '/m', notes: [] },
  };
  await ctx.addInitScript(() => {
    try { localStorage.setItem('steward-taal', 'en'); } catch { /* no storage */ } // the chat page reads it before the settings
    class Stream {
      constructor() { this.handlers = {}; /** @type {any} */ (window).__stream = this; }
      addEventListener(name, fn) { this.handlers[name] = [...(this.handlers[name] || []), fn]; }
      emit(name, d, id) { for (const fn of this.handlers[name] || []) fn({ data: JSON.stringify(d), lastEventId: String(id) }); }
      close() {}
    }
    /** @type {any} */ (window).EventSource = Stream;
  });
  await ctx.route('**/*', async (r) => {
    const req = r.request(), u = new URL(req.url()), p = u.pathname, method = req.method();
    if (p === '/api/stream') return r.abort();
    if (!p.startsWith('/api/')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
    if (method !== 'GET') calls.push([method, p, req.postData() || '']);
    let a = await over(method, p, u, req.postData());
    if (a === undefined) a = p === '/api/conversations' ? { conversations: chats, archived: 0, more: false } : defaults[p] ?? {};
    const [status, body] = Array.isArray(a) && a.length === 2 && typeof a[0] === 'number' ? a : [200, a];
    return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://steward.test/#g=c1');
  await page.waitForSelector('#messages .message', { timeout: 6000 }).catch(() => {});
  await page.waitForFunction(() => /** @type {any} */ (window).__stream, null, { timeout: 6000 }).catch(() => {});
  let seq = 100;
  const sse = (name, d) => page.evaluate(([n, v, i]) => /** @type {any} */ (window).__stream.emit(n, v, i), [name, { conversation: 'c1', ...d }, ++seq]);
  const wait = (ms = 300) => page.waitForTimeout(ms);
  const done = async (name) => { ok(!errors.length, `${name}: no page errors`, errors.join(' | ').slice(0, 200)); await ctx.close(); };
  return { page, ctx, calls, errors, sse, wait, done };
}
const has = (page, sel) => page.locator(sel).count();
const visible = (page, sel) => page.isVisible(sel);

for (const [vp, viewport] of VIEWPORTS) {
  // ---------- #846 question card ----------
  {
    const q = (question, multiSelect) => ({ question, header: '', multiSelect, options: [1, 2, 3, 4].map((n) => ({ label: `${question}-${n}`, description: 'a longer description of this option' })) });
    const ask = { id: 'p1', conversation: 'c1', tool: 'AskUserQuestion', machine: 'x', input: {}, questions: [q('A', false), q('B', true), q('C', false), q('D', false)] };
    const o = await open({ width: viewport.width, height: 500 }, () => undefined, { data: { status: 'busy', permissions: [ask] } });
    const { page } = o;
    const card = page.locator('#ask-card');
    const other = (i) => card.locator('.ask-other').nth(i);
    const option = (label) => card.locator('.ask-option', { hasText: label });
    await other(0).fill('typed A');
    await other(1).fill('typed B');
    await other(3).fill('typed D');
    const top = () => page.evaluate(() => Math.max(...[...document.querySelectorAll('#ask-card, #ask-card .window-card')].map((e) => e.scrollTop)));
    await option('D-4').scrollIntoViewIfNeeded();
    const before = await top();
    await option('D-4').click();
    ok(before > 0 && await top() === before, `${vp} #846: a choice keeps the card where it was`, `${before} → ${await top()}`);
    ok(await other(3).inputValue() === 'typed D', `${vp} #846: a choice keeps what was typed in that question (single)`);
    ok(await card.locator('.ask-other.unused').count() === 1, `${vp} #846: the text that no longer counts is marked`);
    await option('A-1').click(); await option('B-2').click(); await option('C-1').click();
    ok(await other(0).inputValue() === 'typed A' && await other(1).inputValue() === 'typed B', `${vp} #846: typed text of the other questions stays`);
    await other(2).fill('typed C');
    ok(await option('C-1').getAttribute('aria-pressed') === 'false', `${vp} #846: typing takes the mark off the chosen option`);
    await option('A-2').click();
    await other(0).fill('typed A again');
    ok(await option('A-2').getAttribute('aria-pressed') === 'false' && await card.locator('.ask-other.unused').count() === 1, `${vp} #846: typing again makes the text count`);
    await card.locator('.ask-submit').click();
    await o.wait();
    const sent = JSON.parse(o.calls.find((c) => c[1] === '/api/permission/p1')?.[2] || '{}').answers || {};
    ok(sent.A === 'typed A again' && sent.C === 'typed C' && sent.D === 'D-4' && JSON.stringify(sent.B) === '["B-2","typed B"]', `${vp} #846: the answer holds what counts`, JSON.stringify(sent));
    await o.done(`${vp} #846`);
  }

  // ---------- #847 the newest list wins, an open menu stays ----------
  {
    let slow = 0, title = 'Old title';
    const o = await open(viewport, async (_m, p, u) => {
      if (p !== '/api/conversations') return undefined;
      const archive = u.searchParams.get('view') === 'archive';
      if (slow && !archive) await later(slow);
      return { conversations: archive ? [chat('z', { title: 'Archived one', archived: 1 })] : [chat('c1', { title }), chat('c2')], archived: 1, more: false };
    });
    const { page } = o;
    await page.evaluate(() => document.getElementById('sidebar').classList.add('open'));
    await o.wait();
    slow = 900;
    await o.sse('conversations', {});
    await o.wait(50);
    await page.click('#archive-button');
    await o.wait(1400);
    ok(await has(page, '#conversations [data-id="z"]') === 1 && await has(page, '#conversations [data-id="c2"]') === 0, `${vp} #847: a late older answer does not replace the archive`);
    slow = 0;
    await page.click('#archive-button'); // back to the chats
    await o.wait();
    const row = page.locator('#conversations [data-id="c2"]');
    const toggle = row.locator('.actions-toggle');
    if (await toggle.isVisible()) {
      for (const event of ['conversations', 'reload']) {
        title = `New title ${event}`;
        await toggle.click();
        await o.sse(event, {});
        await o.wait(500);
        ok(await has(page, '#conversations .actions.open') === 1, `${vp} #847: the row menu stays open through '${event}'`);
        ok((await page.locator('#conversations [data-id="c1"] .name').innerText()) !== title, `${vp} #847: the list waits while the menu is open (${event})`);
        await toggle.click();
        await o.wait();
        ok((await page.locator('#conversations [data-id="c1"] .name').innerText()) === title && await has(page, '#conversations .actions.open') === 0, `${vp} #847: and is drawn as soon as it closes (${event})`);
      }
      title = 'Scrolled';
      await toggle.click();
      await o.sse('conversations', {});
      await o.wait();
      await page.evaluate(() => document.getElementById('conversations').dispatchEvent(new Event('scroll')));
      ok((await page.locator('#conversations [data-id="c1"] .name').innerText()) === title, `${vp} #847: also drawn when a scroll closes the menu`);
    }
    await o.done(`${vp} #847`);
  }

  // ---------- #848 label filter ----------
  {
    const chats = [chat('c1'), chat('m'), chat('s', { parent: 'm', plan_point: 1 }), chat('s2', { parent: 'm', plan_point: 2 }), chat('deep', { parent: 's2' }), chat('t'), chat('tsub', { parent: 't', plan_point: 1 }), chat('o')];
    const o = await open(viewport, (_m, p) => (p === '/api/chat-tags' ? { tags: { s: ['net'], deep: ['deep'], t: ['main'] } } : undefined), { chats });
    const { page } = o;
    await page.evaluate(() => document.getElementById('sidebar').classList.add('open'));
    await o.wait();
    const shown = () => page.evaluate(() => [...document.querySelectorAll('#conversations .conversation:not(.tag-hidden)')].map((e) => e.getAttribute('data-id')).sort().join());
    const chip = (tag) => page.click(`#tag-filter .tag-chip:has-text("#${tag}")`);
    const expand = async (id) => { await page.locator(`#conversations [data-id="${id}"] > button`).first().click(); await o.wait(); };
    await chip('net');
    ok(await shown() === 'm', `${vp} #848: a collapsed chat shows for the tag of its sub-chat`, await shown());
    await expand('m');
    ok(await shown() === 'm,s', `${vp} #848: opened, only the tagged branch shows`, await shown());
    await chip('net'); await chip('deep');
    await expand('s2');
    ok(await shown() === 'deep,m,s2', `${vp} #848: also two levels down`, await shown());
    await chip('deep'); await chip('main');
    await expand('t');
    ok(await shown() === 't,tsub', `${vp} #848: a tagged main chat keeps all its sub-chats`, await shown());
    await chip('main');
    ok((await shown()).split(',').length === 8, `${vp} #848: without a filter everything shows`, await shown());
    await o.done(`${vp} #848`);
  }

  // ---------- #849 Ctrl-C ----------
  {
    const perm = { id: 'p1', conversation: 'c1', tool: 'Bash', machine: 'x', uncertain: true, caption: 'run', input: { command: 'ls' } };
    for (const [label, selector, permission] of [['the input', '#text', false], ['the search field', '#search', false], ['the deny reason', '#deny-reason', true], ['"Other"', '#ask-card .ask-other', 'ask'], ['a textarea elsewhere', '#profile-prompt', 'profile']]) {
      const ask = { id: 'p1', conversation: 'c1', tool: 'AskUserQuestion', machine: 'x', input: {}, questions: [{ question: 'Q', header: '', multiSelect: false, options: [{ label: 'a' }] }] };
      const o = await open(viewport, () => undefined, { data: { status: 'busy', permissions: permission === true ? [perm] : permission === 'ask' ? [ask] : [] } });
      const { page } = o;
      // Firefox gives no text in getSelection() for a selection inside a field.
      await page.evaluate(() => { window.getSelection = () => /** @type {any} */ ({ toString: () => '' }); });
      if (permission === 'profile') await page.evaluate(async () => { (await import(`/static/js/${'chat-profiles'}.js`)).showProfiles(); });
      if (selector === '#search') await page.evaluate(() => document.getElementById('sidebar').classList.add('open'));
      await o.wait(700);
      await page.fill(selector, 'copy this');
      await page.locator(selector).selectText();
      await page.keyboard.press('Control+c');
      await o.wait(150);
      const stops = () => o.calls.filter((c) => c[1] === '/api/conversations/c1/stop').length;
      ok(stops() === 0, `${vp} #849: Ctrl-C with selected text in ${label} does not stop the turn`);
      await page.evaluate((s) => { const f = /** @type {HTMLInputElement} */ (document.querySelector(s)); f.focus(); f.setSelectionRange(0, 0); }, selector);
      await page.keyboard.press('Control+c');
      await o.wait(150);
      ok(stops() === 1, `${vp} #849: Ctrl-C without a selection in ${label} stops the turn`, String(stops()));
      await o.done(`${vp} #849 ${label}`);
    }
  }

  // ---------- #851 nothing rebuilt under a finger ----------
  {
    const diff = { id: 'p1', conversation: 'c1', tool: 'Write', machine: 'x', uncertain: true, caption: 'write', input: { file_path: '/tmp/a', content: Array.from({ length: 450 }, (_, i) => `line ${i}`).join('\n') } };
    const task = (status, extra = {}) => ({ id: 'k1', status, caption: 'sleep 99', kind: 'local_bash', start: Date.now() - 5000, ...extra });
    const o = await open(viewport, () => undefined, { data: { status: 'busy', permissions: [diff], tasks: [task('busy')], todos: [{ content: 'one', status: 'pending' }] } });
    const { page } = o;
    const hidden = () => page.evaluate(() => document.querySelectorAll('#permission-input .r[hidden]').length);
    const folded = await hidden();
    await page.click('#permission-input button.more');
    ok(folded > 0 && await hidden() === 0, `${vp} #851: the diff opens`, `${folded} → ${await hidden()}`);
    await o.sse('permission', { id: 'p2', conversation: 'other', tool: 'Bash', machine: 'x', input: { command: 'ls' }, caption: 'ls' });
    await o.wait();
    ok(await hidden() === 0, `${vp} #851: another question leaves the diff open`, String(await hidden()));
    ok((await page.locator('#permission-counter').innerText()).includes('1'), `${vp} #851: and only counts`, await page.locator('#permission-counter').innerText());
    await o.sse('permission-gone', { id: 'p2' });
    await o.wait();
    ok(await hidden() === 0 && (await page.locator('#permission-counter').textContent()) === '', `${vp} #851: also when it goes again`);
    await o.sse('permission-gone', { id: 'p1' });
    await o.sse('permission', { id: 'p3', conversation: 'c1', tool: 'Bash', machine: 'x', input: { command: 'whoami' }, caption: 'who' });
    await o.wait(700);
    ok((await page.locator('#permission-input').innerText()).includes('whoami'), `${vp} #851: the next question is drawn`);
    await page.click('#deny');
    await o.wait();

    await page.keyboard.press('Alt+t');
    await o.wait();
    await page.evaluate(() => { const w = /** @type {any} */ (window); w.__stop = document.querySelector('.task-stop'); w.__ring = document.querySelector('#tasks-button svg'); w.__info = document.querySelector('#tasks-content .task .sub').textContent; });
    await o.wait(2200);
    const same = () => page.evaluate(() => { const w = /** @type {any} */ (window); return [document.querySelector('.task-stop') === w.__stop, document.querySelector('#tasks-button svg') === w.__ring, document.querySelector('#tasks-content .task .sub').textContent !== w.__info]; });
    let s = await same();
    ok(s[0] && s[1], `${vp} #851: the ✕ and the tasks button stay the same element while time runs`, s.join());
    ok(s[2], `${vp} #851: the running time still moves`);
    await o.sse('tasks', { tasks: [task('busy', { tokens: 50, lastTool: 'Read' })], todos: [{ content: 'one', status: 'pending' }] });
    await o.sse('tasks', { tasks: [task('busy', { tokens: 60 })], todos: [{ content: 'one', status: 'completed' }] });
    s = await same();
    ok(s[0] && await has(page, '#tasks-content .todos li.completed') === 1, `${vp} #851: progress and the to-do list change without touching the ✕`, s.join());
    await o.sse('tasks', { tasks: [task('done', { end: Date.now() })], todos: [] });
    ok(await has(page, '.task-stop') === 0 && await has(page, '#tasks-content .task.done') === 1 && await has(page, '#tasks-content .todos') === 0, `${vp} #851: a finished task is drawn anew`);
    await o.sse('tasks', { tasks: [], todos: [] });
    ok((await page.locator('#tasks-content').innerText()).includes('No tasks'), `${vp} #851: no tasks says so`);
    await o.done(`${vp} #851`);
  }

  // ---------- #852 small ones ----------
  {
    let slow = false, rules = 200, mcp = [{ name: 'srv', on: true }];
    const o = await open(viewport, async (m, p, u) => {
      if (p === '/api/conversations/c1/later') { if (slow) await later(500); return { items: [{ id: 'l1', at: now + 3600_000, text: 'later text' }] }; }
      if (p === '/api/conversations/c1/workplan/waiting') return { waiting: [] };
      if (p === '/api/conversations/c1' && u.searchParams.get('limit') === '1' && rules !== 200) return [rules, { error: 'Bad gateway' }];
      if (p === '/api/mcp') return mcp;
      if (p === '/api/chat-profiles') return m === 'GET' ? [] : {};
      if (p === '/api/mention/paths') return { items: [] };
      if (p === '/api/conversations') return { conversations: [chat('c1'), chat('c2', { title: 'zebra notes' })], archived: 0, more: false };
      return undefined;
    });
    const { page } = o;
    // The clock is hidden on a phone until the input has the focus: the click is given to the button itself.
    const clock = () => page.locator('#later').dispatchEvent('click');
    await page.click('#text');
    slow = true;
    await clock(); await clock(); await clock();
    await o.wait(1200);
    ok(await has(page, '#later-pop .later-item') === 1, `${vp} #852: "Send later" opened again lists a message once`, String(await has(page, '#later-pop .later-item')));
    slow = false;
    for (const button of ['#mcp-button', '#options-button']) {
      if (await page.locator('#later-pop').isHidden()) { await page.click('#text'); await clock(); }
      await o.wait(200);
      if (!await visible(page, button)) continue;
      await page.click(button);
      await o.wait(200);
      ok(await page.locator('#later-pop').isHidden(), `${vp} #852: ${button} closes "Send later"`);
      await page.keyboard.press('Escape');
    }
    await page.evaluate(async () => { await (await import(`/static/js/${'chat-workplan-go'}.js`)).showGo([{ id: 'g1', sub: 's', digest: 'd' }]); });
    ok(await page.locator('#workplan-go').isHidden(), `${vp} #852: nothing waiting shows no "0 sub-chats" box`);
    rules = 502;
    await page.evaluate(async () => { await (await import(`/static/js/${'chat-profiles'}.js`)).showProfiles(); });
    await page.fill('#profile-name', 'mine');
    await page.click('#profiles button:has-text("Save current settings")');
    await o.wait();
    ok(!o.calls.some((c) => c[1] === '/api/chat-profiles'), `${vp} #852: unreadable rules store no profile`);
    ok((await page.locator('#profiles [role="status"]').innerText()).startsWith('Not saved'), `${vp} #852: and say why`, await page.locator('#profiles [role="status"]').innerText());
    ok(await page.inputValue('#profile-name') === 'mine', `${vp} #852: the typed name stays`);
    rules = 200;
    await page.click('#profiles button:has-text("Save current settings")');
    await o.wait();
    ok(o.calls.some((c) => c[1] === '/api/chat-profiles'), `${vp} #852: a readable chat saves`);
    await page.click('#profiles .close');
    await page.fill('#text', '');
    await page.locator('#text').pressSequentially('@zebra', { delay: 10 });
    await o.wait(700);
    ok(await visible(page, '#chatref'), `${vp} #852: '@' with no machine or note offers the chats without another key`);
    await o.done(`${vp} #852`);
  }
}

await browser.close();
finish();
