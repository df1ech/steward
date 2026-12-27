#!/usr/bin/env node
// Browser test of the chat display (#328, #423-#428, #579-#590): the order of messages around loading and reconnecting,
// the work block across a permission question, older pages, what cannot be drawn, Read output, and the small faults.
// The event stream is a stand-in the test drives. Desktop and phone.
// requires: playwright
// timeout: 240
import './fixtures/env.mjs';
import { launch, VIEWPORTS, ok, finish, now, act, res, api, context, watch } from './fixtures/turn-view.mjs';

const user = (id, text, dt) => ({ id, role: 'user', text, time: now - dt });
const answer = (id, text, dt) => ({ id, role: 'assistant', text, time: now - dt, details: { uuid: `u-${id}` } });
const base = [user('u1', 'first question', 9000), answer('a1', 'first answer', 8000)];

async function start(browser, viewport, messages, { status = 'done', extra = {} } = {}) {
  const answers = api(messages, status);
  const gate = { wait: Promise.resolve(), status: 200, older: null, olderCalls: 0, fetches: 0, extra };
  const ctx = await context(browser, answers, viewport);
  await ctx.route('**/api/conversations/c1?*', async (r) => {
    const q = new URL(r.request().url()).searchParams;
    if (q.get('before')) {
      gate.olderCalls++;
      await new Promise((done) => setTimeout(done, 300));
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(gate.older) });
    }
    gate.fetches++;
    const body = JSON.stringify({ ...answers['/api/conversations/c1'], ...gate.extra });
    await gate.wait;
    return r.fulfill({ status: gate.status, contentType: 'application/json', body: gate.status === 200 ? body : '{"error":"Bad gateway"}' });
  });
  await ctx.addInitScript(() => {
    try { localStorage.setItem('steward-taal', 'en'); } catch { /* no storage */ }
    class Stream {
      constructor(url) { this.url = url; this.handlers = {}; /** @type {any} */ (window).__stream = this; setTimeout(() => this.emit('hello', {}, 1), 0); }
      addEventListener(name, fn) { this.handlers[name] = [...(this.handlers[name] || []), fn]; }
      emit(name, data, id) { for (const fn of this.handlers[name] || []) fn({ data: JSON.stringify(data), lastEventId: String(id) }); }
      close() {}
    }
    /** @type {any} */ (window).EventSource = Stream;
  });
  const page = await ctx.newPage();
  const errors = watch(page);
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages > *', { timeout: 6000 }).catch(() => {});
  await page.waitForFunction(() => /** @type {any} */ (window).__stream, null, { timeout: 6000 }).catch(() => {});
  await page.evaluate(() => { document.getElementById('messages').className = 'messages view-extended'; });
  let seq = 100;
  const sse = (name, data, id = ++seq) => page.evaluate(([n, d, i]) => /** @type {any} */ (window).__stream.emit(n, d, i), [name, { conversation: 'c1', ...data }, id]);
  const reload = () => sse('conversation-reload', {});
  const order = () => page.evaluate(() => [...document.querySelectorAll('#messages > .message')].map((m) => m.classList.contains('live') ? `live:${m.textContent.trim()}` : m.getAttribute('data-id')).join('|'));
  return { ctx, page, errors, gate, answers, sse, reload, order, wait: (ms = 250) => page.waitForTimeout(ms) };
}
const hold = (gate) => { let release = () => {}; gate.wait = new Promise((r) => { release = () => r(undefined); }); return release; };

const browser = await launch();
for (const [name, viewport] of /** @type {Array<[string, { width: number, height: number }]>} */ (VIEWPORTS)) {
  { // #328 order, #581 running answer, #582 failed open
    const c = await start(browser, viewport, base, { status: 'busy', extra: { live: 'Half an ', seq: 50 } });
    await c.wait();
    ok(await c.order() === 'u1|a1|live:Half an', `${name}: the running answer is there after opening`, await c.order());
    const release = hold(c.gate);
    await c.reload();
    await c.wait(100);
    ok((await c.order()).startsWith('u1|a1'), `${name}: the messages stay while the same chat is fetched again`, await c.order());
    await c.sse('delta', { text: 'old' }, 40); // already part of what the server answers
    await c.sse('delta', { text: 'answer' }, 60);
    await c.sse('message', { message: user('u2', 'second question', 100) }, 61);
    release();
    await c.wait(500);
    ok(await c.order() === 'u1|a1|live:Half an answer|u2', `${name}: events during loading come after the history, once`, await c.order());
    ok(!c.errors.length, `${name}: no page errors (order)`, c.errors.join(' | ').slice(0, 200));

    c.gate.status = 502;
    await c.page.evaluate(() => { location.hash = 'g=c2'; location.hash = 'g=c1'; });
    await c.page.evaluate(async () => { const m = await import(`/static/js/${'chat-open'}.js`); await m.open(null); await m.open('c1'); });
    await c.wait();
    ok(await c.page.locator('#messages .open-failed button').count() === 1, `${name}: a failed open says so and offers to try again`, await c.page.locator('#messages').innerText());
    c.gate.status = 200;
    await c.page.click('#messages .open-failed button', { timeout: 3000 }).catch(() => {});
    await c.wait();
    ok((await c.order()).startsWith('u1|a1'), `${name}: trying again opens the chat`, await c.order());
    await c.ctx.close();
  }
  { // #583 the place of the reader
    const many = Array.from({ length: 40 }, (_, i) => answer(`m${i}`, `paragraph ${i}\n\nmore text`, 40000 - i));
    const c = await start(browser, viewport, many);
    await c.wait(500);
    const top = () => c.page.evaluate(() => { const b = document.getElementById('messages'), y = b.getBoundingClientRect().top; return [...b.querySelectorAll('.message')].find((m) => m.getBoundingClientRect().bottom > y)?.getAttribute('data-id'); });
    await c.page.mouse.move(viewport.width - 40, viewport.height / 2);
    await c.page.mouse.wheel(0, -1500);
    await c.wait(500);
    const before = await top();
    await c.reload();
    await c.wait(1000);
    ok(before !== 'm39' && await top() === before, `${name}: drawing the chat again keeps the reading place`, `${before} → ${await top()}`);
    await c.page.evaluate(() => { const s = /** @type {any} */ (window).__stream; s.onerror?.(); });
    const fetched = c.gate.fetches;
    await c.wait(3000);
    ok(c.gate.fetches === fetched && await top() === before, `${name}: a reconnect with ?since= does not fetch the chat again`, `${fetched} → ${c.gate.fetches}`);
    ok((await c.page.evaluate(() => /** @type {any} */ (window).__stream.url)).includes('since='), `${name}: the new stream asks for what was missed`);
    await c.ctx.close();
  }
  { // #423 one block, #580 a stopped block, #585 the counter
    const c = await start(browser, viewport, [user('u1', 'go', 9000)], { status: 'busy' });
    await c.sse('message', { message: act('x1', 'T1', 'Bash', { command: 'ls' }, 'list', 5000) });
    await c.sse('status', { status: 'waiting', activity: '', queue: [] });
    await c.sse('message', { message: { id: 's1', role: 'system', text: 'Allowed: list', time: now, details: { permission: true } } });
    ok(await c.page.locator('#messages .tool-state.running').count() === 1, `${name}: a call that waits for permission is not 'no result'`);
    await c.sse('status', { status: 'busy', activity: '', queue: [] });
    await c.sse('message', { message: res('r1', 'T1', 'a b', 4000) });
    await c.sse('message', { message: act('x2', 'T2', 'Bash', { command: 'df' }, 'disk', 3000) });
    ok(await c.page.locator('#messages .work').count() === 1 && await c.page.locator('#messages .work[data-live] .work-body .message').count() === 3, `${name}: one block across a permission question`, String(await c.page.locator('#messages .work').count()));
    await c.sse('message', { message: user('u2', 'something else', 1000) });
    ok(await c.page.locator('#messages .work[data-live]').count() === 0 && await c.page.locator('#messages .tool-state.running').count() === 0, `${name}: a block that got no answer stops at the next message`);
    await c.ctx.close();
  }
  { // #585
    const many = Array.from({ length: 30 }, (_, i) => answer(`m${i}`, `paragraph ${i}\n\nmore text`, 40000 - i));
    const c = await start(browser, viewport, many, { status: 'busy' });
    await c.wait(500);
    await c.page.mouse.move(viewport.width - 40, viewport.height / 2);
    await c.page.mouse.wheel(0, -1500);
    await c.wait(500);
    await c.sse('delta', { text: 'streamed' });
    await c.sse('message', { message: answer('z', 'streamed answer', 0) });
    await c.wait();
    ok(await c.page.textContent('#jump-count') === '1', `${name}: a streamed answer counts as new`, String(await c.page.textContent('#jump-count')));
    await c.ctx.close();
  }
  { // #424 older pages
    const c = await start(browser, viewport, [answer('n1', 'newer', 1000), /** @type {any} */ (res('r9', 'T9', 'late result', 900))], { extra: { older: true } });
    c.gate.older = { messages: [user('o1', 'old question', 9000), act('o2', 'T9', 'Bash', { command: 'sleep' }, 'old call', 8000)], older: false };
    await c.wait(500);
    await c.page.evaluate(() => { const b = /** @type {HTMLButtonElement} */ (document.querySelector('#messages .older-messages')); b.click(); b.click(); });
    await c.wait(1000);
    ok(c.gate.olderCalls === 1 && await c.page.locator('#messages [data-id="o1"]').count() === 1, `${name}: two clicks fetch an older page once`, String(c.gate.olderCalls));
    ok(await c.page.locator('#messages .work[data-live]').count() === 0, `${name}: an older page that ends halfway a turn does not run`);
    ok(await c.page.locator('#messages [data-id="o2"][data-result-id="r9"]').count() === 1 && await c.page.locator('#messages .message.result').count() === 0, `${name}: the result of the newer page joins its call`);
    await c.ctx.close();
  }
  { // #426 unrenderable, #427 highlight, #428 cut, #579 tail, #589 marks, #590 link, #425 listeners
    const big = 'x\n'.repeat(130000);
    const read = [act('k1', 'R1', 'Read', { file_path: '/opt/x/app.js' }, 'Read app.js', 5000), { ...res('q1', 'R1', '     1→const a = 1;\n     2→const b = 2;', 4900), details: { tool_use_id: 'R1', shortened: true } }];
    const c = await start(browser, viewport, [
      user('u1', 'go', 9000), ...read, act('k2', 'W1', 'Write', { file_path: '/opt/x/big', content: big }, 'Write big', 4000),
      answer('deep', `${'>'.repeat(20000)} deep`, 3000), answer('stars', '*a '.repeat(10000), 2000),
      answer('link', '[see `a command`](https://example.org/x)', 1500), answer('last', 'the last one', 1000),
    ]);
    await c.wait(1500);
    const q = (s) => c.page.locator(`#messages ${s}`);
    ok(await q('[data-id="last"]').count() === 1 && await q('[data-id="deep"]').count() === 1, `${name}: a message that cannot be drawn does not stop the rest`, await c.order());
    ok(await q('[data-id="stars"] .content.plain-text').count() === 1, `${name}: thousands of loose marks are shown as text`);
    ok(await q('.read-view code span').count() === 0 && (await q('.read-view code').textContent()).includes('const b'), `${name}: a closed Read row is not highlighted yet, its text is there`);
    ok(await q('.read-view .well-cut').count() === 1 && (await q('[data-id="k1"] .tool-sum').textContent()) === '2+ lines', `${name}: a cut Read result says so`, String(await q('[data-id="k1"] .tool-sum').textContent()));
    await c.page.evaluate(() => { for (const d of document.querySelectorAll('#messages .work-fold, #messages [data-id="k1"] > details')) d.setAttribute('open', ''); });
    await c.wait();
    ok(await q('.read-view code span').count() > 0, `${name}: opening the row highlights it`);
    const followed = await c.page.evaluate(() => { const b = /** @type {HTMLElement} */ (document.querySelector('#messages [data-id="link"] a .copy')); return b ? !b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) : null; });
    ok(followed === true, `${name}: the copy button inside a link does not follow the link`, String(followed));
    await c.sse('status', { status: 'busy', activity: '', queue: [] });
    await c.sse('delta', { text: '```js\nconst live = 1;' });
    await c.wait();
    ok(await q('.message.live pre code').count() === 1 && await q('.message.live pre code span').count() === 0, `${name}: the growing code block is not highlighted`);
    ok(!c.errors.length, `${name}: no page errors (drawing)`, c.errors.join(' | ').slice(0, 300));
    await c.ctx.close();
  }
  { // #588 the hidden log, #584 the file viewer, #587 duration, #590 diagram
    const c = await start(browser, viewport, base);
    await c.wait();
    ok(await c.page.locator('#log-content > *').count() === 0, `${name}: the closed log holds nothing`);
    for (let i = 0; i < 3; i++) await c.sse('message', { message: { id: `sy${i}`, role: 'system', text: `line ${i}`, time: now } });
    const logged = await c.page.evaluate(async () => { const m = await import(`/static/js/${'chat-status'}.js`); m.setLog(true); const n = document.querySelectorAll('#log-content > *').length; for (let i = 0; i < 600; i++) m.logLine({ role: 'system', text: 'x', time: Date.now() }); return [n, document.querySelectorAll('#log-content > *').length]; });
    ok(logged[0] === 3 && logged[1] === 500, `${name}: opening the log fills it, capped at 500 lines`, String(logged));
    let slow = () => {};
    const wait = new Promise((r) => { slow = () => r(undefined); });
    await c.ctx.route('**/api/file?*', async (r) => {
      const p = new URL(r.request().url()).searchParams.get('filePath');
      if (p === '/old') { await wait; return r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"No such file"}' }); }
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ filePath: p, kind: 'text', text: 'hello', size: 5, changed: now }) });
    });
    await c.page.evaluate(async () => { const m = await import(`/static/js/${'chat-viewer'}.js`); m.openFile('/old'); m.openFile('/new'); m.openFile('/new'); });
    await c.wait();
    slow();
    await c.wait();
    ok(await c.page.locator('#viewer-content .viewer-code').count() === 1 && !(await c.page.textContent('#viewer-info')).includes('No such file'), `${name}: the file viewer shows the newest file once`, String(await c.page.textContent('#viewer-info')));
    const d = await c.page.evaluate(async () => { const m = await import(`/static/js/${'chat-core'}.js`); return [m.duration(119600), m.duration(59600), m.duration(59400)]; });
    ok(d.join() === '2 min 0 s,1 min 0 s,59 s', `${name}: durations round before they are split`, d.join());
    await c.ctx.close();
  }
  { // #425 one listener, #586 open diffs, #587 note limit and Undo, #590 diagram
    const edit = act('e1', 'E1', 'Edit', { file_path: '/opt/x/app.js', old_string: 'a', new_string: 'b' }, 'Edit app.js', 5000);
    const c = await start(browser, viewport, [user('u1', 'go', 9000), edit, answer('a1', 'done', 1000)]);
    await c.ctx.route('**/api/conversations/c1/changes**', (r) => {
      const u = new URL(r.request().url());
      const body = /changes\/1$/.test(u.pathname) ? { filePath: '/opt/x/app.js', piece: true, before: 'a', after: 'b' }
        : { count: 1, chats: 1, logs: [{ kind: 'deze', system: 'x', what: 'did', undone: 'undo it', time: now }], actions: [{ id: 1, kind: 'deze', tool: 'Edit', filePath: '/opt/x/app.js', text: 'Edit app.js', machine: 'local', time: now }] };
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    });
    await c.wait();
    await c.page.evaluate(() => {
      const w = /** @type {any} */ (window); w.__added = 0;
      const add = document.addEventListener.bind(document);
      document.addEventListener = (/** @type {string} */ kind, /** @type {any} */ fn) => { if (kind === 'steward:diff-notes') w.__added++; add(kind, fn); };
    });
    for (let i = 0; i < 3; i++) { await c.reload(); await c.wait(); }
    ok(await c.page.evaluate(() => /** @type {any} */ (window).__added) === 0 && await c.page.locator('#messages .diff-notes-bar').count() === 1, `${name}: drawing a diff adds no listener to the document`);
    await c.page.evaluate(() => {
      sessionStorage.setItem('steward-diff-notes:c1', JSON.stringify(Array.from({ length: 100 }, () => ({ file: 'f', kind: '+', line: 'l', text: 't' }))));
      for (const d of document.querySelectorAll('#messages details')) d.setAttribute('open', '');
      /** @type {HTMLElement} */ (document.querySelector('#messages .diff-notes-bar button')).click();
      /** @type {HTMLElement} */ (document.querySelector('#messages pre.diff .r.plus')).click();
      const input = /** @type {HTMLInputElement} */ (document.querySelector('#messages .note-form input'));
      input.value = 'one too many';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    ok(await c.page.locator('#messages .note-form').count() === 1 && await c.page.locator('#messages .r.noted').count() === 0, `${name}: comment 101 is refused and stays in the form`);
    await c.page.evaluate(async () => { const m = await import(`/static/js/${'chat-changes'}.js`); m.setChangePanel(true); });
    await c.wait();
    await c.page.evaluate(() => document.querySelector('#change-content details')?.setAttribute('open', ''));
    await c.wait();
    await c.sse('message', { message: act('x9', 'T9', 'Bash', { command: 'ls' }, 'list', 0) });
    await c.wait(2000);
    ok(await c.page.locator('#change-content details[open] .diff .r').count() > 0, `${name}: an open diff stays open when the panel is refreshed`);
    await c.page.evaluate(() => { document.getElementById('text').addEventListener('input', () => { /** @type {any} */ (window).__typed = true; }); });
    await c.page.click('#change-content .wijzig-log button', { timeout: 3000 }).catch(() => {});
    ok(await c.page.evaluate(() => /** @type {any} */ (window).__typed) === true, `${name}: Undo saves the draft like typing does`);
    const hidden = await c.page.evaluate(async () => {
      const img = document.createElement('img'); img.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>';
      document.getElementById('messages').append(img);
      const m = await import(`/static/js/${'lightbox'}.js`); m.openLightbox(img);
      const link = /** @type {HTMLElement} */ (document.querySelector('.lightbox a.lightbox-button'));
      return !!link && getComputedStyle(link).display === 'none';
    });
    ok(hidden, `${name}: a diagram has no 'Open original'`);
    await c.ctx.close();
  }
}
await browser.close();
finish();
