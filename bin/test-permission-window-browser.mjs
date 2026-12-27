#!/usr/bin/env node
// What a permission question shows before it can be allowed, on a desktop and a phone. Stub API, no running Steward.
// - the waiting list of the main chat offers "Allow" only when the whole action is on the card (#703);
// - the dialog writes hidden characters out in every file change and in a plan (#704);
// - "Later" puts the dialog away so the waiting list under it can be used, and answers nothing (#732);
// - the start button of a work plan popup is in sight without scrolling (#896), and a diff does not run off a phone (#897).
// requires: playwright
// timeout: 240
import './fixtures/env.mjs';
import { listingReporter, loadChromium, stubbedContext, stubConversation, hideConnection, json, VIEWPORTS } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const browser = await chromium.launch();
const { ok, finish } = listingReporter();
const now = Date.now(), PLAN = 'long-plan';
const RLO = '\u202e', ZWSP = '\u200b';

const request = (id, extra = {}) => ({ id, conversation: 's1', tool: 'Bash', input: { command: `rm /tmp/${id}` }, machine: 'example.lan', caption: `Remove ${id}`, uncertain: false, ...extra });
const GO = (id) => ({ id, sub: 's1', point: 2, tool: 'Bash', machine: 'example.lan', caption: `Remove ${id}`, digest: `d-${id}`, since: now });
const WP = (go) => ({ name: 'plan-x', current: '2', total: 4, sub: 's1', active: [{ point: 2, sub: 's1' }], stopped: false, status: 'waiting_permission', go, ready: 1, done: [1], failed: [] });
const chatOf = (id, permissions, workplan = null) => ({ conversation: { ...stubConversation, id }, workplan, tasks: [], todos: [], status: 'waiting', activity: '', queue: [], permissions, messages: [{ id: `m-${id}`, role: 'user', text: 'go', time: now - 2000 }] });

async function open(viewport, { permissions, go = null, waiting = null, chat = 'c1' }) {
  const posts = [];
  const answers = {
    '/api/conversations': { conversations: ['c1', 's1'].map((id) => ({ id, title: id, status: 'waiting', created: now, updated: now, fixed: 0, archived: 0 })), archived: 0, more: false },
    '/api/conversations/c1': chatOf('c1', permissions, go && WP(go)),
    '/api/conversations/s1': chatOf('s1', permissions),
    '/api/conversations/c1/workplan/waiting': { ok: true, waiting: waiting ?? [] },
    '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['example.lan'], models: [] } },
    '/api/usage': { limits: null }, '/api/commands': [], '/api/me': { role: 'admin', name: 'boss' }, '/api/pending': { items: [] },
    [`/api/workplans/${PLAN}`]: { hash: 'h1', points: Array.from({ length: 14 }, (_, i) => ({ ready: false, text: `${i + 1}. a long description of one more item of this plan` })),
      machines: { estimated: true, machines: Array.from({ length: 6 }, (_, i) => ({ name: `host${i}`, known: true, needed: 'write', points: [i + 1] })) }, limit: null, level: null },
  };
  const touch = viewport.width < 600;
  const ctx = await stubbedContext(browser, answers, posts, viewport, { hasTouch: touch, isMobile: touch });
  if (waiting === 'fails') await ctx.route('**/api/conversations/c1/workplan/waiting', (r) => r.fulfill({ ...json({ error: 'gone' }), status: 502 }));
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://stub.test/#g=${chat}`);
  await page.waitForSelector('#messages .message.user', { timeout: 6000 });
  await hideConnection(page);
  const answered = () => posts.filter(([m, p]) => m === 'POST' && /(workplan\/sub\/[^/]+\/answer|\/api\/permission\/)/.test(p));
  return { ctx, page, posts, errors, answered, done: async (label) => { ok(!errors.length, `${label}: no script errors`, errors.join(' | ').slice(0, 200)); await ctx.close(); } };
}
const hidden = (page, sel) => page.evaluate((s) => /** @type {HTMLElement} */ (document.querySelector(s)).classList.contains('hidden'), sel);
const tap = async (page, sel) => { const b = await page.locator(sel).first().boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };

// ---------- the card of the waiting list ----------
const CARDS = [
  ['the whole action', { whole: true, input: '{"command":"ls"}' }, true],
  ['a cut-off action', { whole: false, input: 'x'.repeat(8000) }, false],
  ['hidden characters', { whole: false, input: `{"command":"ls ${RLO}gpj"}` }, false],
  ['no word from the server', { input: '{"command":"ls"}' }, false],
  ['the full texts cannot be fetched', 'fails', false],
];
for (const [w, view] of VIEWPORTS) {
  for (const [name, card, allow] of /** @type {[string, any, boolean][]} */ (CARDS)) {
    const waiting = card === 'fails' ? 'fails' : [{ ...GO('p1'), caption: `Remove ${RLO}p1`, ...card }];
    const c = await open(view, { permissions: [], go: [{ ...GO('p1'), caption: `Remove ${RLO}p1` }], waiting });
    await c.page.waitForSelector('#workplan-go:not(.hidden) .go-card', { timeout: 5000 });
    const found = await c.page.locator('#workplan-go .go-allow').count(), note = await c.page.locator('#workplan-go .go-cut').count();
    ok(found === (allow ? 1 : 0) && note === (allow ? 0 : 1), `${w} card, ${name}: ${allow ? 'Allow' : 'no Allow, the reason instead'}`, `${found}/${note}`);
    ok(await c.page.locator('#workplan-go .go-deny').count() === 1, `${w} card, ${name}: Deny stays`);
    const text = await c.page.locator('#workplan-go').textContent();
    ok(!text.includes(RLO) && text.includes('⟨U+202E⟩'), `${w} card, ${name}: no raw hidden character on the card`, text.slice(0, 120));
    await c.done(`${w} card ${name}`);
  }
}

// ---------- hidden characters in the dialog ----------
const file = `/etc/x${RLO}y`, evil = `a${RLO}b`, mark = '⟨U+202E⟩';
/** @type {[string, Record<string, any>, number, string?][]} */
const CHANGES = [
  ['Write, new file', { tool: 'Write', input: { file_path: file, content: evil }, formerly: '' }, 2],
  ['Write over a file', { tool: 'Write', input: { file_path: '/etc/x', content: 'new' }, formerly: evil }, 1],
  ['Edit, old text', { tool: 'Edit', input: { file_path: '/etc/x', old_string: evil, new_string: 'b' } }, 1],
  ['Edit, new text', { tool: 'Edit', input: { file_path: '/etc/x', old_string: 'b', new_string: evil } }, 1],
  ['Edit, context lines', { tool: 'Edit', input: { file_path: '/etc/x', old_string: 'a', new_string: 'b' }, context: { start: 2, before: [evil], after: [evil] } }, 2],
  ['MultiEdit, second change', { tool: 'MultiEdit', input: { file_path: '/etc/x', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: evil }] } }, 1],
  ['NotebookEdit', { tool: 'NotebookEdit', input: { notebook_path: file, new_source: evil } }, 2],
  ['a plan', { tool: 'ExitPlanMode', input: { plan: `Step ${evil}` }, plan: `Step ${evil}` }, 1],
  ['the description of the action', { tool: 'Edit', input: { file_path: '/etc/x', old_string: 'a', new_string: 'b' }, caption: `Edit ${evil}` }, 1],
  ['a zero-width space', { tool: 'Write', input: { file_path: '/etc/x', content: `pass${ZWSP}wd` }, formerly: '' }, 1, '⟨U+200B⟩'],
  ['mixed line ends', { tool: 'Edit', input: { file_path: '/etc/x', old_string: 'a\r\nb\n', new_string: 'a\nb\n' } }, 1, '⟨U+000D⟩'],
];
const dialog = (c) => c.page.locator('#permission .window-card').textContent();
for (const [name, extra, times, want = mark] of CHANGES) {
  const c = await open(VIEWPORTS[0][1], { permissions: [request('p1', { conversation: 'c1', ...extra })] });
  await c.page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 });
  const text = await dialog(c);
  ok(!text.includes(RLO) && !text.includes(ZWSP) && text.split(want).length - 1 >= times, `dialog, ${name}: written out`, text.slice(0, 160));
  await c.done(`dialog ${name}`);
}
{
  const c = await open(VIEWPORTS[0][1], { permissions: [request('p1', { conversation: 'c1', tool: 'Edit', input: { file_path: '/etc/x', old_string: 'a\r\nb\r\nc', new_string: 'a\r\nB\r\nc' }, context: { start: 2, before: ['z\r'], after: ['d\r'] } })] });
  await c.page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 });
  const text = await dialog(c);
  ok(!text.includes('⟨U+') && text.includes('(CRLF)'), 'dialog, a file with only CRLF line ends: said once, no mark on every line', text.slice(0, 160));
  await c.done('dialog CRLF');
}

for (const [w, view] of VIEWPORTS) {
  // ---------- "Later" ----------
  {
    const c = await open(view, { permissions: [request('p1'), request('p2')], go: [GO('p1'), GO('p2')], waiting: [{ ...GO('p1'), whole: true, input: '{}' }, { ...GO('p2'), whole: true, input: '{}' }] });
    await c.page.waitForSelector('#permission:not(.hidden) #permission-later:not(.hidden)', { timeout: 5000 });
    await c.page.waitForTimeout(600);
    await c.page.locator('#permission-later').scrollIntoViewIfNeeded();
    const b = await c.page.locator('#permission-later').boundingBox();
    await c.page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
    await c.page.waitForTimeout(200);
    ok(await hidden(c.page, '#permission') && !c.answered().length, `${w} Later: the dialog is away and nothing is answered, also after a double tap`, JSON.stringify(c.answered()));
    await c.page.waitForTimeout(600);
    await c.page.locator('#workplan-go .go-allow').first().scrollIntoViewIfNeeded();
    await tap(c.page, '#workplan-go .go-allow');
    await c.page.waitForTimeout(300);
    ok(c.answered().length === 1 && /sub\/s1\/answer/.test(c.answered()[0][1]) && /"p1"/.test(c.answered()[0][2]), `${w} Later: a real tap on Allow in the waiting list answers there`, JSON.stringify(c.answered()).slice(0, 200));
    await c.page.locator('#workplan-go .go-open').first().scrollIntoViewIfNeeded();
    await tap(c.page, '#workplan-go .go-open');
    await c.page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 }).catch(() => {});
    ok(!await hidden(c.page, '#permission') && await hidden(c.page, '#permission-later'), `${w} Later: in the sub-chat itself the dialog is there, without "Later"`);
    await c.done(`${w} Later`);
  }
  for (const [name, setup] of /** @type {[string, any][]} */ ([['a question of this chat itself', { permissions: [request('p1', { conversation: 'c1' })] }], ['a question that is not in the list', { permissions: [request('p9')], go: [GO('p1')], waiting: [{ ...GO('p1'), whole: true, input: '{}' }] }]])) {
    const c = await open(view, setup);
    await c.page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 });
    await c.page.waitForTimeout(300);
    ok(await hidden(c.page, '#permission-later'), `${w} ${name}: no "Later", it has no other place to be answered`);
    await c.done(`${w} ${name}`);
  }

  // ---------- phone layout ----------
  {
    const long = `server_name ${'very-long-host-name '.repeat(20)}END;`;
    const c = await open(view, { permissions: [request('p1', { conversation: 'c1', tool: 'Edit', input: { file_path: '/etc/nginx/site', old_string: 'a', new_string: `${long}\n${'x'.repeat(300)}` } })] });
    await c.page.waitForSelector('#permission:not(.hidden)', { timeout: 5000 });
    const size = await c.page.evaluate(() => { const e = document.getElementById('permission-input'); return [e.scrollWidth, e.clientWidth]; });
    if (w === 'phone') ok(size[0] <= size[1] + 1, `${w} diff: every line is visible without sliding sideways`, size.join('/'));
    else ok(size[0] > size[1], `${w} diff: unchanged, long lines scroll`, size.join('/'));
    await c.done(`${w} diff`);
  }
  {
    const c = await open(view, { permissions: [] });
    await c.page.evaluate(async ([js, plan]) => { await (await import(js)).accessWindow(plan); }, ['/static/js/chat-access.js', PLAN]);
    await c.page.waitForSelector('#access-start', { timeout: 5000 });
    await c.page.waitForTimeout(500);
    const at = await c.page.evaluate(() => {
      const b = document.getElementById('access-start'), r = b.getBoundingClientRect(), card = b.closest('.window-card');
      return { top: r.top, bottom: r.bottom, card: card.getBoundingClientRect().bottom, scrolls: card.scrollHeight > card.clientHeight, hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b };
    });
    ok((w !== 'phone' || at.scrolls) && at.bottom <= Math.min(at.card, view.height) + 1 && at.hit, `${w} start popup: "Start" is in sight without scrolling`, JSON.stringify(at));
    await c.done(`${w} start popup`);
  }
}
await browser.close();
finish();
