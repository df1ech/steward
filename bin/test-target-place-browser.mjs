#!/usr/bin/env node
// Browser test: typed text, files and actions stay with the chat they belong to, also when the user moves on or types
// on while a request runs (#700 #701 #705-#708 #710 #774 #844 #845 #850).
// Against a stub API, desktop and phone. Skipped (exit 77) without playwright.
// requires: playwright
import './fixtures/env.mjs';
import { stubConversation, hideConnection, VIEWPORTS } from './fixtures/browser.mjs';
import { setup } from './fixtures/place-stub.mjs';

const { ok, open, done, later, posts, finish } = await setup();

// ---------- the chat page ----------
const rows = ['c1', 'c2'].map((id) => ({ id, title: `Chat ${id}`, status: 'done', created: 1, updated: 1, fixed: 0, archived: 0 }));
const message = (id, role, text) => ({ id, role, text, time: Date.now(), details: { uuid: `u-${id}` } });
const chatOf = (id, extra = {}) => ({ conversation: { ...stubConversation, id, title: `Chat ${id}` }, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [],
  messages: [message(id === 'c1' ? 5 : 8, 'user', `question in ${id}`)], ...extra });
// special(method, path, body, url) goes first.
/** @param {(...a: any[]) => any} [special] */
function chatApi(special = () => undefined) {
  return async (method, p, body, u) => {
    const own = await special(method, p, body, u);
    if (own !== undefined) return own;
    if (method === 'GET' && Object.hasOwn(SHELL, p)) return SHELL[p];
    const id = /^\/api\/conversations\/(c\d|n\d)$/.exec(p)?.[1];
    if (id) return chatOf(id, id.startsWith('n') ? { messages: [] } : {});
    if (p === '/api/window-ticket') return { ticket: 't' };
    return method === 'GET' && p.endsWith('/draft') ? { text: '', age: 0 } : undefined;
  };
}
const SHELL = { '/api/conversations': { conversations: rows, archived: 0, more: false }, '/api/pending': { items: [] },
  '/api/commands': [200, [{ name: 'compact', explanation: 'x', argument: '' }]], '/api/mcp': [200, []] };
const goChat = async (page, id) => { await page.evaluate((h) => { location.hash = h; }, `g=${id}`); await page.waitForTimeout(350); };
const stored = (page, id) => page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k))?.text ?? null; } catch { return null; } }, `steward-draft-${id}`);
const rewindButton = (page) => page.getByRole('button', { name: /Rewind/ }).first().click({ force: true });
const CHECKPOINTS = { files: [{ path: '/tmp/a.txt', machine: 'here', allowed: true, action: 'restore', changed: true }] };

// Both sizes at once: one after the other comes close to the time limit of a test file.
await Promise.all(VIEWPORTS.map(async ([vp, viewport]) => {
  { // #705 #710 #774: the rewind window
    let skip = true;
    const o = await open(viewport, '/#g=c1', chatApi((_method, p, body) => {
      if (p.endsWith('/rewind')) return JSON.parse(body).test ? { conversation: { can: true, messages: 1 } } : { ok: true, text: 'question in c1' };
      if (p.endsWith('/checkpoints')) return CHECKPOINTS;
      if (p.endsWith('/checkpoints/restore')) return skip ? { restored: [], skipped: [{ path: '/tmp/a.txt', machine: 'here', reason: 'EACCES' }] } : { restored: [{ path: '/tmp/a.txt' }], skipped: [] };
      if (p.endsWith('/changes/net')) return { files: [], messages: 1, cost: 0 };
      return undefined;
    }));
    const { page } = o;
    await rewindButton(page); await page.waitForSelector('#checkpoint-restore');
    ok(/changed since Claude last wrote it/.test(await page.textContent('#rewind-content')), `${vp} #774: the window warns about a change by hand`);
    await page.check('#checkpoint-restore'); await page.click('#rewind .allow'); await page.waitForTimeout(500);
    ok(!posts(o, /\/rewind$/).some((c) => !JSON.parse(c[2]).test), `${vp} #710: a file that was not put back stops the rewind`);
    ok(/Not put back: \/tmp\/a\.txt \(EACCES\)/.test(await page.textContent('body')), `${vp} #710: and it is reported`);
    await goChat(page, 'c2');
    ok(!(await page.isVisible('#rewind')), `${vp} #705: the rewind window closes when another chat opens`);
    await goChat(page, 'c1'); await rewindButton(page); await page.waitForSelector('#checkpoint-restore');
    await page.getByText('Net diff since here').click(); await page.waitForTimeout(200);
    await goChat(page, 'c2');
    ok(!(await page.isVisible('#net-diff')) && !(await page.isVisible('#rewind')), `${vp} #705: the net diff of the other chat closes too`);
    skip = false;
    await done(o, `${vp} rewind`);
  }
  { // #706: several files, another chat opens while the first one is read
    const slowReader = 'const read = FileReader.prototype.readAsDataURL; FileReader.prototype.readAsDataURL = function (b) { setTimeout(() => read.call(this, b), 500); };';
    const o = await open(viewport, '/#g=c1', chatApi(), { init: slowReader });
    const { page } = o;
    await page.setInputFiles('#attachment-input', ['one', 'two', 'three'].map((n) => ({ name: `${n}.txt`, mimeType: 'text/plain', buffer: Buffer.from(n) })));
    await page.waitForTimeout(100);
    await goChat(page, 'c2'); await page.waitForTimeout(1800);
    ok(await page.locator('#attachments .attachment').count() === 0, `${vp} #706: the other chat gets none of the files`);
    await goChat(page, 'c1');
    const names = await page.locator('#attachments .attachment:not(.busy) .name').allTextContents();
    ok(names.join() === 'one.txt,two.txt,three.txt', `${vp} #706: all three wait in their own chat`, names.join());
    await done(o, `${vp} attachments`);
  }
  { // #707: /plan text while the level change takes a while
    const o = await open(viewport, '/#g=c1', chatApi(async (method) => {
      if (method === 'PATCH') { await later(700); return {}; }
      return undefined;
    }));
    const { page } = o;
    const enter = () => page.press('#text', 'Control+Enter');
    const sent = () => posts(o, /\/message$/).map((c) => JSON.parse(c[2]).text);
    await page.fill('#text', '/plan first'); await enter(); await enter(); await page.waitForTimeout(100);
    await page.fill('#text', '/plan first and more'); await page.waitForTimeout(1300);
    ok(sent().join('|') === 'first', `${vp} #707: a second Enter sends nothing twice`, sent().join('|'));
    ok(await page.inputValue('#text') === 'and more', `${vp} #707: what was typed meanwhile stays`, await page.inputValue('#text'));
    await page.fill('#text', '/plan second'); await enter(); await page.waitForTimeout(100);
    await goChat(page, 'c2'); await page.fill('#text', 'draft of c2'); await page.waitForTimeout(1500);
    ok(await page.inputValue('#text') === 'draft of c2' && await stored(page, 'c2') === 'draft of c2', `${vp} #707: the box of the other chat is left alone`);
    ok(!o.calls.some((c) => c[0] === 'PUT' && c[1].endsWith('/c2/draft') && JSON.parse(c[2]).text === ''), `${vp} #707: and its draft on the server too`);
    ok(sent().join('|') === 'first|second' && posts(o, /c1\/message$/).length === 2, `${vp} #707: the message went to its own chat`);
    await done(o, `${vp} plan command`);
  }
  { // #708: handoff and fork finish while the user is in another chat; #844: a command from the menu leaves no draft
    const o = await open(viewport, '/#g=c1', chatApi(async (_method, p) => {
      if (p.endsWith('/handoff')) { await later(700); return { id: 'n1', text: 'handoff note' }; }
      if (p.endsWith('/fork')) { await later(700); return { id: 'n2', text: 'fork text' }; }
      return undefined;
    }));
    const { page } = o;
    for (const [button, id, text] of [['#action-handoff', 'n1', 'handoff note'], ['#action-fork', 'n2', 'fork text']]) {
      await goChat(page, 'c1');
      await page.click('#actions-button'); await page.click(button); await page.waitForTimeout(100);
      await goChat(page, 'c2'); await page.fill('#text', 'typing here'); await page.waitForTimeout(1200);
      ok(/g=c2/.test(page.url()) && await page.inputValue('#text') === 'typing here', `${vp} #708: ${button} does not pull the user away`, page.url());
      ok(await stored(page, id) === text && await page.locator(`a[href="/#g=${id}"]`).count() > 0, `${vp} #708: ${button} keeps the text as draft and offers the chat`);
    }
    await goChat(page, 'c1');
    await page.fill('#text', ''); await page.type('#text', '/comp'); await page.press('#text', 'Enter'); await page.waitForTimeout(100);
    await page.press('#text', 'Control+Enter'); await page.waitForTimeout(1300);
    ok(!(await stored(page, 'c1')), `${vp} #844: a sent slash command is no draft any more`, await stored(page, 'c1'));
    await goChat(page, 'c1'); await goChat(page, 'c2');
    await page.click('#actions-button'); await page.evaluate(() => history.back()); await page.waitForTimeout(400);
    ok(/g=c2/.test(page.url()) && !(await page.isVisible('#actions-list')), `${vp} the back button still closes the menu and stays in the chat`, page.url());
    await done(o, `${vp} handoff`);
  }
  { // #845: twice quickly in a new chat; #850: two messages under way
    let made = 0, fail = true;
    const o = await open(viewport, '/', chatApi(async (method, p, body) => {
      if (p === '/api/conversations' && method === 'POST') { await later(500); made++; return { id: `n${made}` }; }
      if (p.endsWith('/message')) {
        const { text } = JSON.parse(body);
        await later(text === 'bad' ? 600 : 100);
        if (text === 'bad' && fail) { fail = false; return [502, { error: 'bad gateway' }]; }
        return {};
      }
      return undefined;
    }));
    const { page } = o;
    await page.fill('#text', 'first'); await page.press('#text', 'Control+Enter');
    await page.fill('#text', 'second'); await page.press('#text', 'Control+Enter'); await page.waitForTimeout(1500);
    const to = posts(o, /\/message$/).map((c) => c[1]);
    ok(posts(o, /^\/api\/conversations$/).length === 1 && to.length === 2 && new Set(to).size === 1, `${vp} #845: one new chat for both messages`, to.join());
    o.calls.length = 0;
    await page.fill('#text', 'bad'); await page.press('#text', 'Control+Enter');
    await page.fill('#text', 'good'); await page.press('#text', 'Control+Enter'); await page.waitForTimeout(1200);
    await page.fill('#text', 'bad'); await page.press('#text', 'Control+Enter'); await page.waitForTimeout(1200);
    const bad = posts(o, /\/message$/).map((c) => JSON.parse(c[2])).filter((b) => b.text === 'bad').map((b) => b.clientId);
    ok(bad.length === 2 && bad[0] === bad[1], `${vp} #850: the retry keeps the id of the failed message`, bad.join());
    await done(o, `${vp} new chat`);
  }
  { // #844: the other places that fill the box; #845: two taps on a profile
    let applied = 0;
    const alertLink = Buffer.from(JSON.stringify({ host: 'host1', state: 'DOWN' })).toString('base64url');
    const o = await open(viewport, `/#m=${alertLink}`, chatApi(async (method, p) => {
      if (p === '/api/conversations' && method === 'POST') return { id: 'n1' };
      if (p === '/api/memory') return { map: '/notes', notes: [{ name: 'net.md' }] };
      if (p === '/api/chat-profiles') return [200, [{ id: 1, name: 'prof', level: 'ask', rules: {} }]];
      if (p.endsWith('/apply')) { await later(400); applied++; return { id: 'n2' }; }
      return undefined;
    }));
    const { page } = o;
    await page.waitForTimeout(400);
    ok(/host1/.test(await stored(page, 'n1') || ''), `${vp} #844: the text of an alert link is saved as a draft`, await stored(page, 'n1'));
    await goChat(page, 'c1'); await page.fill('#text', ''); await page.type('#text', '@net'); await page.waitForTimeout(500);
    await page.press('#text', 'Enter'); await page.waitForTimeout(100);
    ok(/\/notes\/net\.md/.test(await stored(page, 'c1') || ''), `${vp} #844: a picked mention is part of the draft`, await stored(page, 'c1'));
    await page.evaluate(() => { const b = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('button')]).find((x) => /profile/i.test(`${x.id} ${x.title} ${x.textContent}`) && !x.closest('#profiles')); b?.click(); });
    const start = page.locator('#profiles-content button.choice').first();
    await start.waitFor({ timeout: 3000 }).catch(() => {});
    await start.evaluate((b) => { /** @type {HTMLElement} */ (b).click(); /** @type {HTMLElement} */ (b).click(); });
    await page.waitForTimeout(900);
    ok(applied === 1, `${vp} #845: two taps on "Start chat" make one chat`, String(applied));
    await done(o, `${vp} other fills`);
  }
  { // #700: a failed reload while an answer is written; #701: a live message after a failed open
    let failing = false;
    const o = await open(viewport, '/#g=c1', chatApi((_method, p) => (failing && p === '/api/conversations/c1' ? [502, { error: 'bad gateway' }] : undefined)));
    const { page } = o;
    const reopen = () => page.evaluate(async () => { const m = await import(`${'/static/js/'}chat-open.js`); await m.open('c1').catch(() => {}); });
    await page.evaluate(async () => { (await import(`${'/static/js/'}live-answer.js`)).delta('Hello '); });
    failing = true; await reopen();
    await page.evaluate(async () => { (await import(`${'/static/js/'}live-answer.js`)).delta('world'); });
    await page.waitForTimeout(300);
    ok(await page.locator('#messages .live').count() === 1 && /Hello world/.test(await page.textContent('#messages .live')), `${vp} #700: one live element with the whole text`);
    failing = false; await reopen(); await page.waitForTimeout(200);
    ok(await page.locator('#messages .live').count() === 0, `${vp} #700: the reload replaces it`);
    await done(o, `${vp} reload`);

    /** @type {(events: string) => void} */
    let release = () => {};
    let broken = true;
    const p2 = await open(viewport, '/', chatApi((_method, p) => (broken && p === '/api/conversations/c1' ? [502, { error: 'bad gateway' }] : undefined)));
    p2.state.stream = new Promise((r) => { release = r; });
    await p2.page.reload(); await hideConnection(p2.page); await p2.page.waitForTimeout(500);
    await goChat(p2.page, 'c1');
    ok(await p2.page.locator('#messages .open-failed').count() === 1, `${vp} #701: the failed open is reported`);
    broken = false;
    release(`id: 9\nevent: message\ndata: ${JSON.stringify({ conversation: 'c1', message: message(50, 'assistant', 'live one') })}\n\n`);
    await p2.page.waitForTimeout(1200);
    ok(await p2.page.locator('#messages [data-id="5"]').count() === 1, `${vp} #701: a live message fetches the history instead of standing alone`, await p2.page.textContent('#messages'));
    await done(p2, `${vp} failed open`);
  }
}));
await finish();
