#!/usr/bin/env node
// Browser test of the chat view fixes (#702, #832-#843): the answer menu under the header, the way back after the
// session ended, hits in folded parts, the find bar, late answers, older pages, a drawing error, a silent connection and
// the small display faults. The server and its event stream are stand-ins. Desktop and phone.
// requires: playwright
// timeout: 400
import './fixtures/env.mjs';
import { launch, VIEWPORTS, ok, finish, now, act, res, api, context, watch } from './fixtures/turn-view.mjs';
import { shotPath } from './fixtures/browser.mjs';

const user = (id, text, dt = 9000) => ({ id, role: 'user', text, time: now - dt });
const answer = (id, text, dt = 8000) => ({ id, role: 'assistant', text, time: now - dt, details: { uuid: `u-${id}` } });
const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(browser, viewport, messages, { status = 'done', extra = /** @type {Record<string, any>} */ ({}), older = null, olderStatus = 200, olderDelay = 0, clock = false, path = '/#g=c1' } = {}) {
  const answers = api(messages, status);
  const gate = { olderCalls: 0, searches: [] };
  const ctx = await context(browser, answers, viewport);
  await ctx.route('**/api/conversations/c1?*', async (r) => {
    if (new URL(r.request().url()).searchParams.get('before')) {
      gate.olderCalls++;
      await sleep(olderDelay);
      return r.fulfill(olderStatus === 200 ? json(older) : json({ error: 'Bad gateway' }, olderStatus));
    }
    const body = { ...answers['/api/conversations/c1'], ...extra };
    if (extra.broken) delete body.permissions;
    return r.fulfill(json(body));
  });
  await ctx.route('**/api/search?*', (r) => {
    const q = new URL(r.request().url()).searchParams.get('q');
    gate.searches.push(q);
    return r.fulfill(json(gate.search?.(q) ?? { conversations: [], messages: [] }));
  });
  await ctx.addInitScript(() => {
    try { localStorage.setItem('steward-taal', 'en'); } catch { /* no storage */ }
    class Stream {
      constructor(url) {
        this.url = url; this.handlers = {}; this.readyState = 1;
        const w = /** @type {any} */ (window); w.__stream = this; w.__streams = [...(w.__streams || []), url];
        setTimeout(() => this.emit('hello', {}, 1), 0);
      }
      addEventListener(name, fn) { this.handlers[name] = [...(this.handlers[name] || []), fn]; }
      emit(name, data, id) { for (const fn of this.handlers[name] || []) fn({ data: JSON.stringify(data), lastEventId: String(id) }); }
      close() { this.readyState = 2; }
    }
    /** @type {any} */ (window).EventSource = Stream;
  });
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  const errors = watch(page);
  await page.goto(`http://stub.test${path}`);
  await page.waitForFunction(() => /** @type {any} */ (window).__stream, null, { timeout: 6000 }).catch(() => {});
  await page.waitForSelector('#messages > *', { timeout: 6000 }).catch(() => {});
  if (path === '/#g=c1') await page.evaluate(() => { document.getElementById('messages').className = 'messages view-extended'; });
  let seq = 100;
  const sse = (name, data, id = ++seq) => page.evaluate(([n, d, i]) => /** @type {any} */ (window).__stream.emit(n, d, i), [name, { conversation: 'c1', ...data }, id]);
  return { ctx, page, errors, gate, sse, wait: (ms = 300) => page.waitForTimeout(ms) };
}
// A search result in the sidebar, clicked without looking at the sidebar (closed on a phone).
async function openHit(c, id, term = 'needle') {
  c.gate.search = () => ({ conversations: [], messages: [{ id, conversation: 'c1', role: 'user', fragment: term, time: now, title: 'Stub chat' }] });
  await c.page.evaluate(() => document.getElementById('search-results').replaceChildren()); // not the hit of the search before
  await c.page.evaluate((q) => { const s = /** @type {HTMLInputElement} */ (document.getElementById('search')); s.value = q; s.dispatchEvent(new Event('input')); }, term);
  await c.page.waitForSelector('#search-results .result', { state: 'attached' });
  await c.page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#search-results .result')).click());
  await c.wait(900);
}
// Whether a mark inside the message can be seen: rendered, not in a closed part.
const seenMark = (page, id) => page.evaluate((i) => [...document.querySelectorAll(`#messages [data-id="${i}"] mark`)].some((m) => m.checkVisibility() && m.getClientRects().length > 0), id);
const chatPage = (page) => page.evaluate(() => [...document.querySelectorAll('#messages .found')].map((m) => m.getAttribute('data-id')).join());

const browser = await launch();
for (const [name, viewport] of /** @type {Array<[string, { width: number, height: number }]>} */ (VIEWPORTS)) {
  if (name === 'phone') { // #702: the menu at every height of the button
    const many = Array.from({ length: 14 }, (_, i) => answer(`m${i}`, `short answer ${i}`, 40000 - i));
    const c = await start(browser, viewport, many);
    await c.wait(600);
    const cut = [], places = [];
    await c.page.mouse.move(viewport.width / 2, viewport.height / 2);
    await c.page.mouse.wheel(0, -200); // as a reader does: the chat stops following its end
    await c.wait(500);
    for (const at of [10, 60, 110, 160, 210, 260, 330, 420]) {
      const bad = await c.page.evaluate(async (y) => {
        const box = document.getElementById('messages'), top = box.getBoundingClientRect().top;
        const more = /** @type {HTMLElement} */ (document.querySelector('#messages [data-id="m7"] .answer-more'));
        for (let i = 0; i < 4; i++) { // messages far off have an estimated height until they were drawn
          box.scrollTop += more.getBoundingClientRect().top - top - y;
          await new Promise((r) => setTimeout(r, 150));
        }
        const place = Math.round(more.getBoundingClientRect().top - top);
        more.click();
        const hidden = [...more.parentElement.querySelectorAll('.answer-menu button')].filter((b) => b.getClientRects().length).filter((b) => { const r = b.getBoundingClientRect(); return [r.top + 3, r.bottom - 3].some((y) => !b.contains(document.elementFromPoint(r.left + r.width / 2, y))); }).map((b) => b.textContent);
        return [hidden.join(' / '), place];
      }, at);
      if (at === 210 && process.env.ANSWER_MENU_SHOT !== '') await c.page.screenshot({ path: shotPath('answer-menu-under-header.png') });
      places.push(bad[1]);
      if (bad[0]) cut.push(`${at}px: ${bad[0]}`);
      await c.page.keyboard.press('Escape');
    }
    ok(Math.min(...places) < 80 && Math.max(...places) > 300 && places.filter((p) => p > 180 && p < 300).length, 'phone: the button was tried from top to bottom', places.join());
    ok(!cut.length, 'phone: the answer menu is whole at every height', cut.join(' ; '));
    await c.ctx.close();
  }

  // #832: each way the page learns that the session is over leads back to the chat, with the typed text kept
  for (const way of ['logged-out event', 'ticket refused', 'me refused']) {
    const c = await start(browser, viewport, [user('u1', 'go'), answer('a1', 'ok')]);
    await c.wait();
    await c.page.fill('#text', 'typed before the end');
    await c.ctx.route('**/login*', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>login</p>' }));
    const refuse = (r) => r.fulfill(json({ error: 'Not logged in' }, 401));
    if (way === 'ticket refused') await c.ctx.route('**/api/window-ticket*', refuse);
    if (way === 'me refused') { await c.ctx.route('**/api/me', refuse); await c.ctx.route('**/api/window-ticket*', (r) => r.fulfill(json({ error: 'x' }, 500))); }
    if (way === 'logged-out event') await c.sse('logged-out', {});
    else await c.page.evaluate(() => /** @type {any} */ (window).__stream.onerror());
    await c.page.waitForURL(/\/login/, { timeout: 15000 }).catch(() => {});
    const url = new URL(c.page.url());
    ok(url.pathname === '/login' && url.searchParams.get('back') === '/#g=c1', `${name}: ${way}: to the login and back to the chat`, c.page.url());
    ok((await c.page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).includes('typed before the end'), `${name}: ${way}: the typed text is kept`);
    await c.ctx.close();
  }
  { // #832: a page that only has the stream of the bell
    const c = await start(browser, viewport, [], { path: '/memory' });
    await c.ctx.route('**/login*', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>login</p>' }));
    await c.wait(600);
    await c.page.evaluate(() => /** @type {any} */ (window).__stream?.emit('logged-out', {}, 2));
    await c.page.waitForURL(/\/login/, { timeout: 5000 }).catch(() => {});
    ok(new URL(c.page.url()).searchParams.get('back') === '/memory', `${name}: another page comes back to itself`, c.page.url());
    await c.ctx.close();
  }

  { // #833: a hit in every kind of folded part
    const lines = (n, at, word = 'needle') => Array.from({ length: n }, (_, i) => (i === at ? `the ${word} here` : `line ${i}`)).join('\n');
    const huge = `${'filler words '.repeat(2100)}needle`;
    const c = await start(browser, viewport, [
      user('long', lines(41, 30), 9000), user('huge', huge, 8900),
      act('k1', 'B1', 'Bash', { command: 'seq 60' }, 'long output', 8000), res('q1', 'B1', lines(60, 50), 7900),
      act('e1', 'W1', 'Write', { file_path: '/opt/x/big', content: lines(400, 350) }, 'Write big', 7000),
      answer('last', 'done', 1000),
    ]);
    await c.wait(800);
    for (const [id, what] of [['long', 'a folded long message'], ['huge', 'a message of which only a slice is shown'], ['k1', 'the hidden lines of an output'], ['e1', 'the hidden rows of a diff']]) {
      await openHit(c, id);
      ok(await seenMark(c.page, id), `${name}: a search hit in ${what} is visible`);
    }
    await c.ctx.close();
  }

  { // #834 the find bar after closing, #835 two quick steps
    const c = await start(browser, viewport, [answer('n1', 'needle one', 3000), answer('n2', 'needle two', 2000)], { extra: { older: true }, older: { messages: [answer('o1', 'needle old', 9000)], older: false }, olderDelay: 700 });
    c.gate.search = () => ({ conversations: [], messages: [{ id: 'n1' }, { id: 'o1' }, { id: 'n2' }], total: 3, offset: 0 });
    await c.wait();
    await c.page.keyboard.press('Control+f');
    await c.page.fill('#find-input', 'needle');
    await c.wait(700);
    await c.page.press('#find-input', 'Enter');
    await c.page.press('#find-input', 'Enter');
    await c.wait(1500);
    const marked = () => c.page.evaluate(() => [...document.querySelectorAll('#messages mark.find-hit')].map((m) => m.closest('.message').getAttribute('data-id')).join());
    ok(await marked() === 'n2' && (await c.page.textContent('.find-count')) === '3 / 3', `${name}: two quick steps end at the second one`, `${await marked()} ${await c.page.textContent('.find-count')}`);
    await c.page.press('#find-input', 'Escape');
    await c.page.keyboard.press('Control+f');
    await c.wait(600);
    await c.page.press('#find-input', 'Enter');
    await c.wait(600);
    ok(await marked() === 'o1', `${name}: after closing and opening, Enter steps again`, await marked());
    await c.ctx.close();
  }
  { // #835: closing during a slow step does not jump afterwards
    const c = await start(browser, viewport, [answer('n1', 'needle one', 3000)], { extra: { older: true }, older: { messages: [answer('o1', 'needle old', 9000)], older: false }, olderDelay: 800 });
    c.gate.search = () => ({ conversations: [], messages: [{ id: 'o1' }], total: 1, offset: 0 });
    await c.wait();
    await c.page.keyboard.press('Control+f');
    await c.page.fill('#find-input', 'needle');
    await c.wait(500);
    await c.page.press('#find-input', 'Escape');
    await c.wait(1200);
    ok(await c.page.locator('#messages mark.find-hit').count() === 0 && await chatPage(c.page) === '', `${name}: a closed find bar does not jump later`);
    await c.ctx.close();
  }

  { // #836: Enter in the sidebar search takes the term that is in the field
    const c = await start(browser, viewport, [answer('a1', 'alpha', 3000), answer('a2', 'beta', 2000)]);
    const hit = (id) => ({ conversations: [], messages: [{ id, conversation: 'c1', role: 'assistant', fragment: 'x', time: now, title: 'Stub chat' }] });
    c.gate.search = (q) => hit(q === 'alpha' ? 'a1' : 'a2');
    const type = (v, enter) => c.page.evaluate(([value, press]) => { const s = /** @type {HTMLInputElement} */ (document.getElementById('search')); s.value = value; s.dispatchEvent(new Event('input')); if (press) s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })); }, [v, enter]);
    for (const [first, second, want] of [['alpha', 'beta', 'a2'], ['beta', 'alpha', 'a1']]) {
      await type(first, false);
      await c.wait(600);
      await type(second, true);
      await c.wait(600);
      ok(await chatPage(c.page) === want, `${name}: Enter right after typing "${second}" opens its result`, await chatPage(c.page));
      await c.wait(2500);
    }
    await type('alpha', false);
    await c.wait(600);
    await type('a', true);
    await c.wait(600);
    ok(await chatPage(c.page) === '', `${name}: Enter with a term too short opens nothing`, await chatPage(c.page));
    await c.ctx.close();
  }

  { // #837: late answers of the changes panel and the net diff
    const c = await start(browser, viewport, [user('u1', 'go')]);
    let calls = 0;
    const row = (text) => ({ count: 1, chats: 1, logs: [], actions: [{ id: 1, kind: 'deze', tool: 'Bash', text, machine: 'local', time: now }] });
    await c.ctx.route('**/api/conversations/c1/changes**', async (r) => {
      const u = new URL(r.request().url());
      if (u.searchParams.get('count')) return r.fulfill(json({ count: 1 }));
      const n = ++calls;
      if (n === 1) { await sleep(900); return r.fulfill(json({ error: 'late error' }, 500)); }
      if (n === 2) await sleep(100);
      if (n === 3) await sleep(900);
      return r.fulfill(json(row(`change ${n}`)));
    });
    await c.wait();
    await c.page.click('#actions-button');
    await c.page.click('#action-change');
    await c.page.click('#change-closed');
    await c.page.click('#actions-button');
    await c.page.click('#action-change');
    await c.wait(1500);
    const panel = () => c.page.textContent('#change-content');
    ok((await panel()).includes('change 2') && !(await panel()).includes('late error'), `${name}: a late error does not replace the newer rows`, await panel());
    await c.page.click('#change-closed');
    await c.page.click('#actions-button');
    await c.page.click('#action-change');
    await c.page.evaluate(() => document.dispatchEvent(new CustomEvent('steward:chat-open', { detail: { id: 'c2', prev: 'c1' } })));
    ok(await panel() === '', `${name}: another chat empties the panel at once`, await panel());
    await c.wait(1500);
    ok(await panel() === '', `${name}: the rows of the chat left behind do not come back`, await panel());
    await c.ctx.close();
  }
  { // #837 net diff
    const c = await start(browser, viewport, [user('u1', 'go')]);
    let nets = 0;
    await c.ctx.route('**/api/conversations/c1/changes/net*', async (r) => {
      const n = ++nets;
      if (n === 1) await sleep(900);
      return r.fulfill(json({ files: [], messages: n, cost: 0 }));
    });
    await c.wait();
    await c.page.evaluate(async () => { const m = await import(`/static/js/${'net-diff'}.js`); m.showNetDiff(1); m.showNetDiff(2); });
    await c.wait(1600);
    const text = await c.page.textContent('#net-diff-content');
    ok(text.includes('2 messages'), `${name}: the newest net diff stays`, text);
    await c.ctx.close();
  }

  { // #838: a failing older page is asked once, from a search result and from the find bar
    const c = await start(browser, viewport, [answer('n1', 'needle', 3000)], { extra: { older: true }, olderStatus: 502 });
    await c.wait();
    await openHit(c, 'o1');
    await c.wait(800);
    ok(c.gate.olderCalls === 1, `${name}: a failing older page is not asked over and over`, String(c.gate.olderCalls));
    const before = c.gate.olderCalls;
    c.gate.search = () => ({ conversations: [], messages: [{ id: 'o1' }], total: 1, offset: 0 });
    await c.page.keyboard.press('Control+f');
    await c.page.fill('#find-input', 'needle');
    await c.wait(1200);
    ok(c.gate.olderCalls - before === 1, `${name}: the find bar asks a failing page once`, String(c.gate.olderCalls - before));
    ok(!c.errors.length, `${name}: no page errors (failing page)`, c.errors.join(' | '));
    await c.ctx.close();
  }

  { // #841: a part of the chat that cannot be drawn does not hold the live events
    const c = await start(browser, viewport, [user('u1', 'go'), answer('a1', 'ok')], { extra: { broken: true, seq: 50 } });
    await c.wait(800);
    await c.sse('message', { message: answer('a2', 'arrives later', 0) });
    await c.wait();
    ok(await c.page.locator('#messages [data-id="a2"]').count() === 1, `${name}: a live message is shown after a drawing error`);
    await c.ctx.close();
  }

  { // #843: a silent stream is opened again, one with pings is left alone
    const c = await start(browser, viewport, [user('u1', 'go')], { clock: true });
    const streams = () => c.page.evaluate(() => /** @type {any} */ (window).__streams.length);
    await c.page.clock.runFor(1000);
    const first = await streams();
    for (let i = 0; i < 6; i++) { await c.page.clock.runFor(20000); await c.page.evaluate(() => /** @type {any} */ (window).__stream.emit('ping', {}, '')); }
    ok(await streams() === first, `${name}: pings keep the connection`, `${first} → ${await streams()}`);
    await c.page.clock.runFor(60000);
    await c.page.waitForTimeout(200);
    const after = await streams();
    ok(after > first && (await c.page.evaluate(() => /** @type {any} */ (window).__stream.url)).includes('since='), `${name}: a silent connection is replaced and asks for what was missed`, `${first} → ${after}`);
    await c.ctx.close();
  }

  { // #842: the reader stays, comment marks survive a redraw, counts and rounding, #839 cut Read
    const edit = act('e1', 'E1', 'Edit', { file_path: '/tmp/report (old)', old_string: 'aaa', new_string: 'bbb' }, 'Edit report', 5000);
    const bash = act('b1', 'C1', 'Bash', { command: 'sed -i x *' }, 'sed', 4000);
    const bashResult = { ...res('q2', 'C1', 'ok', 3900), details: { tool_use_id: 'C1', bashEditDiff: [{ file_path: '/srv/a', old_string: 'x', new_string: 'y' }, { file_path: '/srv/b', old_string: 'x', new_string: 'y' }], bashEditMore: 4 } };
    const read = act('r1', 'R1', 'Read', { file_path: '/opt/x/app.js' }, 'Read app.js', 3000);
    const readResult = { ...res('q3', 'R1', '     1→const a = 1;\n     2→const b = 2;\n     3', 2900), details: { tool_use_id: 'R1', shortened: true } };
    const filler = Array.from({ length: 25 }, (_, i) => answer(`f${i}`, `paragraph ${i}\n\nmore text`, 2000 - i));
    const c = await start(browser, viewport, [user('u1', 'go'), edit, bash, bashResult, read, readResult, ...filler]);
    await c.wait(800);
    const q = (s) => c.page.locator(`#messages ${s}`);
    ok(await q('[data-id="r1"] .read-view').count() === 1, `${name}: a Read result cut inside a line number keeps its line numbers`);
    const sum = await q('.bash-edit-diff > summary').textContent();
    ok(sum.includes('+2') && sum.includes('−2') && (await q('.bash-edit-diff > p').textContent()).endsWith(': 4'), `${name}: a command that changed more files counts them all`, sum);
    await c.page.evaluate(() => { for (const d of document.querySelectorAll('#messages details')) d.setAttribute('open', ''); });
    await c.page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#messages [data-id="e1"] .diff-notes-bar .choice')).click());
    await c.page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#messages [data-id="e1"] .diff .r.plus')).click());
    await c.page.fill('#messages .note-form input', 'why?');
    await c.page.press('#messages .note-form input', 'Enter');
    await c.sse('conversation-reload', {});
    await c.wait(1000);
    ok(await q('[data-id="e1"] .r.noted').count() === 1 && await q('[data-id="e1"] .r.plus.noted').count() === 1, `${name}: the mark of a comment survives a redraw`, String(await q('.r.noted').count()));
    await c.page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#messages [data-id="e1"] .diff-notes-bar .choice:not(.hidden) + .choice')).click());
    ok((await c.page.inputValue('#text')).includes('/tmp/report (old)\n'), `${name}: the comment names the whole path`, await c.page.inputValue('#text'));
    const top = () => c.page.evaluate(() => document.getElementById('messages').scrollTop);
    await c.page.mouse.move(viewport.width - 40, viewport.height / 2);
    await c.page.mouse.wheel(0, -1500);
    await c.wait(600);
    const at = await top();
    await c.sse('message', { message: user('u9', 'from another device', 0) });
    await c.wait(800);
    ok(Math.abs(await top() - at) < 5, `${name}: a message from elsewhere does not pull the reader down`, `${at} → ${await top()}`);
    const formats = await c.page.evaluate(async () => {
      const tools = await import(`/static/js/${'chat-tools'}.js`), core = await import(`/static/js/${'chat-core'}.js`);
      return [...[999.4, 999.6, 59940, 59960, 61000].map(tools.formatDuration), ...[999, 999940, 999960].map(core.k), ...[1048000, 1048575].map(core.size)].join('|');
    });
    ok(formats === '999 ms|1.0 s|59.9 s|1:00|1:01|999|999.9k|1.00 M|1023 kB|1.0 MB', `${name}: rounding happens before the unit is chosen`, formats);
    ok(!c.errors.length, `${name}: no page errors (small faults)`, c.errors.join(' | ').slice(0, 300));
    await c.ctx.close();
  }
}
await browser.close();
finish();
