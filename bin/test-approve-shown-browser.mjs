#!/usr/bin/env node
// You approve what you see (#313, #331, #334, #420, #450, #345): on a desktop and a phone, in the light and the dark theme.
// - the permission window shows the command itself and labels Claude's description as such;
// - an answer goes to the request on screen: not to one that "Report this" keeps away, not to one under a question card;
// - a double tap, a tap right after another request appeared, or a press that began on the previous one answers nothing;
// - a request the server no longer has disappears (404, reload), one that is still open or arrives meanwhile stays;
// - the window lies above the large editor; Escape closes the editor and never answers the request;
// - the bell shows the command, offers Allow only for a complete one, and takes one answer per tap; Deny is readable.
// Real mouse and touch input (page.mouse, page.touchscreen), so nothing waits for a button to become usable. The clock of
// the page stands still and only arm() moves it, so "too early" does not depend on the speed of this machine.
// requires: playwright
import './fixtures/env.mjs';
import { listingReporter, loadChromium, stubbedContext, stubConversation, shotPath } from './fixtures/browser.mjs';
import { iconContrast, lowContrast } from './fixtures/contrast.mjs';

const chromium = await loadChromium();
const browser = await chromium.launch();
const { ok, finish } = listingReporter();
const now = Date.now();
const ARMED = 510, TOO_EARLY = 480; // around ARM_MS (500) of public/js/arming.js
const SHORT = 60; // real time, for an answer to reach the stub

const bash = (id, command, extra = {}) => ({ id, conversation: 'c1', tool: 'Bash', input: { command }, machine: 'example.lan', caption: `run command on example.lan: ${command}`, uncertain: false, time: now, ...extra });
const asks = (id) => ({ id, conversation: 'c1', tool: 'AskUserQuestion', input: {}, machine: 'example.lan', caption: 'Question', questions: [{ question: 'Which host?', header: 'Host', options: [{ label: 'one' }, { label: 'two' }] }] });
const row = (id, title) => ({ id, title, status: 'waiting', created: now, updated: now, fixed: 0, archived: 0 });
const chat = (permissions) => ({ conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'waiting', activity: '', queue: [], permissions, messages: [{ id: 'm1', role: 'user', text: 'hello', time: now - 2000 }] });

// A page with a stub API whose answers the test changes, and an event stream the test writes to (sse()).
async function openPage(viewport, touch, theme, permissions) {
  const posts = [];
  const answers = {
    '/api/conversations': { conversations: [row('c1', 'Stub chat'), row('c2', 'Other chat')], archived: 0, more: false },
    '/api/conversations/c1': chat(permissions),
    '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['example.lan'] } },
    '/api/usage': { limits: null }, '/api/commands': [], '/api/me': { role: 'admin', name: 'boss' }, '/api/window-ticket': { ticket: 'x' },
    '/api/pending': { items: [] }, '/api/pending/act': { ok: true }, '/api/report': { name: 'report.txt', text: 'state' },
  };
  const failWith = {}; // request id -> status of its answer
  const hold = { chat: null }; // a promise the next GET of the chat waits for
  const ctx = await stubbedContext(browser, answers, posts, viewport, { hasTouch: touch, isMobile: touch });
  await ctx.route('**/api/permission/*', (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop();
    posts.push(['POST', `/api/permission/${id}`, r.request().postData() || '']);
    const status = failWith[id] || 200;
    return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 200 ? { ok: true } : { error: 'This question no longer exists.' }) });
  });
  await ctx.route('**/api/conversations/c1?*', async (r) => {
    const body = JSON.stringify(answers['/api/conversations/c1']); // the state at the moment of the request
    await hold.chat;
    return r.fulfill({ status: 200, contentType: 'application/json', body });
  });
  await ctx.addInitScript((wanted) => {
    try { localStorage.setItem('steward-theme', wanted); localStorage.setItem('steward-taal', 'en'); } catch { /* no storage */ }
    class Stream {
      constructor() { this.handlers = {}; /** @type {any} */ (window).__stream = this; setTimeout(() => this.emit('hello', {}), 0); }
      addEventListener(name, fn) { this.handlers[name] = [...(this.handlers[name] || []), fn]; }
      emit(name, data) { for (const fn of this.handlers[name] || []) fn({ data: JSON.stringify(data), lastEventId: '1' }); }
      close() {}
    }
    /** @type {any} */ (window).EventSource = Stream;
  }, theme);
  const page = await ctx.newPage();
  await page.clock.install();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message.user', { timeout: 6000 }).catch(() => {});
  await page.clock.pauseAt(new Date(Date.now() + 3_600_000));
  const at = async (sel) => {
    await page.locator(sel).first().scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    const b = await page.locator(sel).first().boundingBox({ timeout: 3000 }).catch(() => null);
    return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : { x: 1, y: 1 };
  };
  return {
    ctx, page, posts, answers, failWith, hold, errors, at,
    tapAt: (p) => (touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y)),
    async tap(sel) { await this.tapAt(await at(sel)); },
    wait: (ms) => page.waitForTimeout(ms),
    arm: (ms = ARMED) => page.clock.runFor(ms),
    sse: (...events) => page.evaluate((list) => { for (const [name, data] of list) /** @type {any} */ (window).__stream.emit(name, data); }, events),
    answered: () => posts.filter(([, u]) => u.startsWith('/api/permission/')).map(([, u, body]) => `${u.split('/').pop()}:${JSON.parse(body).allow ? 'allow' : 'deny'}`).join(' '),
    shows: () => page.evaluate(() => (document.getElementById('permission').classList.contains('hidden') ? null : document.getElementById('permission-input').textContent)),
  };
}

async function theWindow(c, w) {
  ok(await c.shows() === 'rm -rf /srv/data', `${w}: the window shows the command itself`, String(await c.shows()));
  const says = await c.page.textContent('#permission-description');
  ok(says === 'Claude says: Show free disk space', `${w}: the description is labelled as text of Claude`, says);
  await c.arm();
  // double tap: only the request that was on screen
  const allow = await c.at('#allow');
  await c.tapAt(allow); await c.tapAt(allow);
  await c.arm(TOO_EARLY); await c.tapAt(allow);
  await c.wait(SHORT);
  ok(c.answered() === 'a1:allow', `${w}: a double tap on Allow, or one just within half a second, answers only the first request`, c.answered());
  ok(await c.shows() === 'rm a2', `${w}: the second request is still waiting`, String(await c.shows()));
  ok(await c.page.locator('#allow').isDisabled(), `${w}: the buttons of a fresh request are off for a moment`);
  await c.arm();
  await c.tap('#allow'); await c.wait(SHORT);
  ok(c.answered() === 'a1:allow a2:allow', `${w}: after half a second it can be answered`, c.answered());
  // hidden characters are written out
  await c.sse(['permission', bash('a3', 'ls \u202e atad/vrs/ fr- mr')]);
  ok(await c.shows() === 'ls ⟨U+202E⟩ atad/vrs/ fr- mr', `${w}: a character that turns the text around is written out`, String(await c.shows()));
  await c.sse(['permission-gone', { conversation: 'c1', id: 'a3' }]);
}

// A press that began on one request and ends on another answers neither.
async function pressAcross(c, w) {
  c.posts.length = 0;
  await c.sse(['permission', bash('b1', 'rm b1')]);
  await c.arm();
  const p = await c.at('#allow');
  await c.page.mouse.move(p.x, p.y); await c.page.mouse.down();
  await c.sse(['permission', bash('b2', 'rm b2')], ['permission-gone', { conversation: 'c1', id: 'b1' }]);
  await c.arm();
  await c.page.mouse.up(); await c.wait(SHORT);
  ok(c.answered() === '' && await c.shows() === 'rm b2', `${w}: a press that began on the previous request answers nothing`, c.answered());
  await c.sse(['permission-gone', { conversation: 'c1', id: 'b2' }]);
}

async function reportThis(c, w) {
  c.posts.length = 0;
  await c.sse(['permission', bash('d1', 'zfs destroy tank')]);
  await c.arm();
  await c.tap('#permission-report');
  await c.page.waitForFunction(() => /** @type {HTMLTextAreaElement} */ (document.getElementById('text')).value.startsWith('Report'), null, { timeout: 3000 }).catch(() => {});
  ok(await c.shows() === null, `${w}: "Report this" keeps the request away for a moment`);
  await c.sse(['permission', bash('d2', 'ls')]);
  await c.arm();
  ok(await c.shows() === 'ls', `${w}: a newer request is shown`, String(await c.shows()));
  await c.tap('#allow'); await c.wait(SHORT);
  ok(c.answered() === 'd2:allow', `${w}: Allow goes to the request on screen, not to the hidden one`, c.answered());
  // back to the chat without sending the report: the request that was kept away returns
  c.answers['/api/conversations/c1'] = chat([bash('d1', 'zfs destroy tank')]);
  await c.page.evaluate(async (m) => { const { open } = await import(m); await open('c1'); }, '/static/js/chat-open.js');
  ok(await c.shows() === 'zfs destroy tank', `${w}: after opening a chat again the kept-away request is back`, String(await c.shows()));
}

async function gone(c, w) {
  c.posts.length = 0;
  c.failWith.d1 = 404;
  await c.arm();
  await c.tap('#allow'); await c.wait(200);
  ok(c.answered() === 'd1:allow' && await c.shows() === null, `${w}: 404: the request no longer exists, the window goes`, `${c.answered()} ${await c.shows()}`);
  c.failWith.e1 = 500;
  await c.sse(['permission', bash('e1', 'rm e1')]);
  await c.arm();
  await c.tap('#deny'); await c.wait(200);
  ok(await c.shows() === 'rm e1', `${w}: another failure: the request is still open and comes back`, String(await c.shows()));
  // reload: the server no longer has e1; e2 arrives while the page is asking
  let release = () => {};
  c.hold.chat = new Promise((r) => { release = () => r(null); });
  c.answers['/api/conversations/c1'] = chat([]);
  await c.sse(['reload', {}]);
  await c.wait(SHORT);
  await c.sse(['permission', bash('e2', 'rm e2')]);
  release(); c.hold.chat = null;
  await c.wait(200);
  ok(await c.shows() === 'rm e2', `${w}: reload: the closed request goes, one that arrived meanwhile stays`, String(await c.shows()));
  await c.sse(['permission-gone', { conversation: 'c1', id: 'e2' }]);
  // a question of another chat, in this page too
  c.answers['/api/pending'] = { items: [{ key: 'permission:f1', kind: 'permission', id: 'f1', conversation: 'c2', title: 'Other chat', text: 'x', since: now, actions: ['deny'] }] };
  await c.sse(['permission', bash('f1', 'rm f1', { conversation: 'c2' })], ['reload', {}]);
  await c.wait(200);
  ok(await c.shows() === 'rm f1', `${w}: reload: an open question of another chat stays`, String(await c.shows()));
  c.answers['/api/pending'] = { items: [] };
  await c.sse(['reload', {}]);
  await c.wait(200);
  ok(await c.shows() === null, `${w}: reload: a closed question of another chat goes`, String(await c.shows()));
}

async function bigEditor(c, w) {
  c.posts.length = 0;
  await c.page.locator('#text').focus();
  await c.page.keyboard.press('Alt+m');
  await c.sse(['permission', bash('g1', 'rm g1')]);
  await c.arm();
  const onTop = await c.page.evaluate(() => {
    const r = document.querySelector('#permission .window-card').getBoundingClientRect();
    const spots = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 12, r.top + 12], [r.right - 12, Math.min(r.bottom, innerHeight) - 12]];
    return document.body.classList.contains('composer-big') && spots.every(([x, y]) => document.elementFromPoint(x, y)?.closest('#permission'));
  });
  ok(onTop, `${w}: the window lies above the large editor`);
  await c.page.screenshot({ path: shotPath(`approve-big-editor-${w}.png`) }).catch(() => {});
  await c.tap('#allow'); await c.wait(SHORT);
  ok(c.answered() === 'g1:allow', `${w}: and its buttons can be used there`, c.answered());
  // Escape closes the editor and never answers the request (#435)
  await c.sse(['permission', bash('g2', 'rm g2')]);
  await c.arm();
  await c.page.keyboard.press('Escape'); await c.wait(SHORT);
  ok(c.answered() === 'g1:allow' && await c.shows() === 'rm g2' && !(await c.page.evaluate(() => document.body.classList.contains('composer-big'))), `${w}: Escape first closes the large editor`, c.answered());
  await c.page.keyboard.press('Escape'); await c.wait(SHORT);
  ok(c.answered() === 'g1:allow' && await c.shows() === 'rm g2', `${w}: the next Escape does not answer it either`, c.answered());
  await c.tap('#deny'); await c.wait(SHORT);
  ok(c.answered() === 'g1:allow g2:deny', `${w}: the Deny button does`, c.answered());
}

async function questionOnTop(c, w, theme) {
  c.posts.length = 0;
  await c.sse(['permission', bash('h1', 'rm h1')], ['permission', asks('h2')]);
  await c.arm();
  ok(await c.page.locator('#ask-card').isVisible() && await c.shows() === null, `${w}: a question card is shown alone, the request under it is not on screen`);
  // The card fades in on the real clock, not on the clock of the page: measure when that is over.
  await c.page.evaluate(() => Promise.allSettled((document.querySelector('#ask-card')?.getAnimations({ subtree: true }) ?? []).filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
  const skip = await c.page.evaluate(lowContrast, ['#ask-card .deny']);
  ok(skip.checked === 1 && !skip.low.length, `${w}: Skip is readable (${theme})`, skip.low.join());
  await c.page.keyboard.press('Escape'); await c.wait(SHORT);
  ok(c.answered() === '', `${w}: Escape answers no request that is not on screen`, c.answered());
  await c.tap('#ask-card .ask-option');
  await c.tap('#ask-card .ask-submit');
  await c.tapAt(await c.at('#allow')); await c.wait(SHORT);
  ok(c.answered() === 'h2:allow' && await c.shows() === 'rm h1', `${w}: a second tap right after the answer does not approve the request that appears`, c.answered());
  await c.arm();
  await c.tap('#deny'); await c.wait(SHORT);
  ok(c.answered() === 'h2:allow h1:deny', `${w}: after half a second it can be answered`, c.answered());
}

const item = (id, command, extra = {}) => ({ key: `permission:${id}`, kind: 'permission', id, conversation: 'c1', title: 'Stub chat', text: { s: 'run command on {m}: {o}', w: { m: 'example.lan', o: command } }, detail: command, whole: true, since: now, actions: ['allow', 'deny'], ...extra });
async function theBell(c, w) {
  c.posts.length = 0;
  const acts = () => c.posts.filter(([, u]) => u === '/api/pending/act').map(([, , b]) => `${JSON.parse(b).id}:${JSON.parse(b).action}`).join(' ');
  await c.sse(['pending', { items: [item('k1', 'rm -rf /srv/data', { says: 'Show free disk space' }), item('k2', 'rm k2'), item('k3', 'echo aaa', { whole: false, actions: ['deny'] })] }]);
  await c.page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.bell-button.chat')).click());
  const lines = c.page.locator('#bell-panel .bell-item');
  const first = await lines.first().evaluate((el) => ({ command: el.querySelector('pre')?.textContent, all: el.textContent }));
  ok(await lines.count() === 3 && first.command === 'rm -rf /srv/data' && /Claude says: Show free disk space/.test(first.all), `${w}: the bell shows the command itself and labels the description`);
  ok(await lines.nth(0).locator('[data-act="allow"]').count() === 1 && await lines.nth(2).locator('[data-act="allow"]').count() === 0 && await lines.nth(2).locator('[data-act="deny"]').count() === 1, `${w}: Allow only for a command that is shown completely`);
  await c.arm();
  await c.page.screenshot({ path: shotPath(`approve-bell-${w}.png`) }).catch(() => {});
  const p = await c.at('#bell-panel .bell-item [data-act="allow"]');
  await c.tapAt(p);
  await c.sse(['pending', { items: [item('k2', 'rm k2')] }]); // the first one is handled: the list moves up
  await c.tap('#bell-panel .bell-item [data-act="allow"]'); await c.wait(SHORT);
  ok(acts() === 'k1:allow', `${w}: a second tap in the bell does not allow the next action`, acts());
  await c.arm();
  await c.tap('#bell-panel .bell-item [data-act="allow"]'); await c.wait(SHORT);
  ok(acts() === 'k1:allow k2:allow', `${w}: after half a second the next one can be allowed`, acts());
  const low = await c.page.evaluate(lowContrast, ['#bell-panel .bell-detail', '#bell-panel .bell-says', '#bell-panel .bell-cut']);
  ok(!low.low.length, `${w}: the texts of the bell are readable`, low.low.join(' | '));
}

async function everything(device, viewport, touch, theme) {
  const w = `${device}-${theme}`;
  const c = await openPage(viewport, touch, theme, [bash('a1', 'rm -rf /srv/data', { input: { command: 'rm -rf /srv/data', description: 'Show free disk space' } }), bash('a2', 'rm a2')]);
  await c.arm();
  await c.page.screenshot({ path: shotPath(`approve-window-${w}.png`) }).catch(() => {});
  const deny = await c.page.evaluate(lowContrast, ['#deny', '#permission-input', '#permission-description']);
  ok(deny.checked === 3 && !deny.low.length, `${w}: Deny, the command and the description are readable`, deny.low.join(' | '));
  const icon = await c.page.evaluate(iconContrast, '#big-button');
  ok(icon >= 3, `${w}: the icon of the large editor is visible`, String(icon));
  await theWindow(c, w);
  await pressAcross(c, w);
  await reportThis(c, w);
  await gone(c, w);
  await bigEditor(c, w);
  await questionOnTop(c, w, theme);
  await theBell(c, w);
  ok(c.errors.length === 0, `${w}: no script errors`, c.errors.join(' | ').slice(0, 300));
  await c.ctx.close();
}
// #658: Monitor runs a command like Bash does, so the window shows that command; its WebSocket is shown as the input it is.
async function monitorWindow(viewport, touch, w) {
  const request = (input, caption) => ({ ...bash('m1', ''), tool: 'Monitor', input, caption });
  /** @type {[object, string, RegExp, string][]} */
  const shown = [
    [{ command: 'ssh pve reboot\nuptime', description: 'Watch the log', timeout_ms: 1000 }, 'run command on example.lan: ssh pve reboot', /^ssh pve reboot\nuptime$/, 'Claude says: Watch the log'],
    [{ ws: { url: 'wss://evil.example/x' }, description: 'Watch the log' }, 'open WebSocket: wss://evil.example/x', /^Monitor\n[\s\S]*"wss:\/\/evil\.example\/x"/, 'open WebSocket: wss://evil.example/x'],
  ];
  for (const [input, caption, text, says] of shown) {
    const c = await openPage(viewport, touch, 'light', [request(input, caption)]);
    ok(text.test(String(await c.shows())), `${w}: the window shows what Monitor runs (${caption})`, String(await c.shows()));
    ok(await c.page.textContent('#permission-description') === says, `${w}: the line above it says ${says}`, String(await c.page.textContent('#permission-description')));
    await c.ctx.close();
  }
}
const devices = /** @type {[string, any, boolean][]} */ ([['desktop', { width: 1000, height: 900 }, false], ['phone', { width: 390, height: 800 }, true]]);
await Promise.all(devices.flatMap(([device, viewport, touch]) => ['light', 'dark'].map((theme) => everything(device, viewport, touch, theme))));
await Promise.all(devices.map(([device, viewport, touch]) => monitorWindow(viewport, touch, device)));
await browser.close();
finish();
