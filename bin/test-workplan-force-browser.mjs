#!/usr/bin/env node
// Browser test for the model choice per work plan item (#307) in the 🔐 start popup and in the work plan panel: the
// lists default to the plan's Model/Effort line (else auto), an invalid line shows its warning, and the choice goes
// along with the start (POST …/workplan, field models), but only a choice that differs from the plan, together with the hash
// of the plan shown (#433): a plan that changed is shown again instead of started. The texts of a run in Dutch (#479), on
// phone width too. Stub API, no running Steward needed.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed).
import './fixtures/env.mjs';
import { listingReporter, loadChromium, shotPath, staticResponse } from './fixtures/browser.mjs';
import { catalogForBrowser } from '../lib/model-catalog.js';

const chromium = await loadChromium();
const { ok, finish } = listingReporter();
const now = Date.now();
const WARN = 'unknown model "gpt5" in the "Model:" line (use haiku, sonnet, opus, fable or a model id); this item stays on auto';
const points = [
  { ready: true, text: '1. done already', force: null, forceWarnings: [] },
  { ready: false, text: '2. audit\nModel: fable xhigh - security audit', force: { model: 'claude-fable-5-2', effort: 'xhigh', why: 'security audit' }, forceWarnings: [] },
  { ready: false, text: '3. plain', force: null, forceWarnings: [] },
  { ready: false, text: '4. typo\nModel: gpt5', force: null, forceWarnings: [WARN] },
  { ready: false, text: '5. wish\nModel: opus high', force: null, proposal: { model: 'claude-opus-5-6', effort: 'high', why: 'rewrite' }, forceWarnings: [] },
];
const plan = {
  name: 'p.md', title: 'Plan P', text: '# Work plan: P\n\n- [x] 1. done already\n- [ ] 2. audit\n- [ ] 3. plain\n- [ ] 4. typo\n', masked: false, changed: now,
  points: [
    { number: 1, ready: true, title: '1. done already', state: 'done', outcome: null, rule: '', sub: null, force: '', forceWhy: '', forceWarnings: [] },
    { number: 2, ready: false, title: '2. audit', state: 'open', outcome: null, rule: '', sub: null, force: 'Fable 5.2 · xhigh', forceWhy: 'security audit', forceWarnings: [] },
    { number: 3, ready: false, title: '3. plain', state: 'open', outcome: null, rule: '', sub: null, force: '', forceWhy: '', forceWarnings: [] },
    { number: 4, ready: false, title: '4. typo', state: 'open', outcome: null, rule: '', sub: null, force: '', forceWhy: '', forceWarnings: [WARN] },
  ],
  status: 'not-started', runStatus: null, parent: null, started: null, versions: [], lint: [],
};
// What the server computes (#1034); the stub answers a preview from the body, like lib/workplan/routes.js would.
const K = (model, label, effort, why) => ({ model, label, effort, why });
const AUTO = { 2: K('claude-opus-5-6', 'Opus 5.6', 'high', 'security signal'), 3: K('claude-sonnet-5-6', 'Sonnet 5.6', 'medium', 'load line: medium'), 4: K('claude-sonnet-5-6', 'Sonnet 5.6', 'low', 'load line: small (bounded diff)'), 5: K('claude-sonnet-5-6', 'Sonnet 5.6', 'medium', 'no load line or signal (week ahead of schedule: Sonnet instead of Opus)') };
points.forEach((p, i) => { if (!p.ready) Object.assign(p, { auto: AUTO[i + 1] }, p.force ? { planned: K('claude-fable-5-2', 'Fable 5.2', 'xhigh', 'item forces') } : {}); });
const runsFor = (b) => ({ runs: K(b.model || (b.effort === 'max' ? 'claude-opus-5-6' : AUTO[b.item].model), b.model === 'claude-opus-5-6' || (!b.model && b.effort === 'max') ? 'Opus 5.6' : AUTO[b.item].label, b.effort || AUTO[b.item].effort, 'x') });
const answers = {
  '/api/me': { role: 'admin', name: 'admin' },
  '/api/settings': { language: 'en', site: { targets: [], models: catalogForBrowser() } },
  '/api/workplans/p.md': { hash: 'hash-1', points, machines: { estimated: true, machines: [{ name: 'ct1', known: true, needed: 'write', points: [2] }] } },
  '/api/workplan-panel': { map: '/plans', plans: [{ name: 'p.md', title: 'Plan P', changed: now, points: 4, ready: 1, status: 'not-started', runStatus: null, started: null }] },
  '/api/workplan-panel/p.md': plan,
  '/api/issues/config': { enabled: false, repos: [], defaultRepo: '' },
  '/api/conversations': { conversations: [] }, '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [] },
};

// The body of an API answer: a preview is computed from the request.
const apiBody = (p, request) => (p.endsWith('/preview') ? runsFor(JSON.parse(request.postData())) : answers[p] ?? {});
const browser = await chromium.launch();
let startStatus = 200, onStart = () => {}; // answer to the start of the plan, and what happens then
async function open(url, width = 1000) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  const posts = [];
  await ctx.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api/stream') return r.abort();
    if (p.startsWith('/api/')) {
      if (r.request().method() !== 'GET') posts.push({ method: r.request().method(), path: p, body: r.request().postData() || '' });
      const starts = r.request().method() === 'POST' && p.endsWith('/workplan'), status = starts ? startStatus : 200;
      if (starts) onStart();
      return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 200 ? apiBody(p, r.request()) : { error: 'changed' }) });
    }
    return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /Uncaught|unhandled/i.test(m.text())) errors.push(m.text()); });
  await page.goto(`http://stub.test${url}`);
  await page.waitForFunction(() => document.body.dataset.role, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
  return { ctx, page, posts, errors };
}

// 1. the start popup
const c = await open('/');
await c.page.evaluate(async () => {
  const core = await import(`/static/js/${'chat-core'}.js`);
  core.st.conversation = 'c1';
  const a = await import(`/static/js/${'chat-access'}.js`);
  await a.accessWindow('p.md');
});
await c.page.waitForSelector('#access:not(.hidden)', { timeout: 5000 }).catch(() => {});
const state = await c.page.evaluate(() => {
  const rows = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#access-model-rows .access-model-row'))];
  const val = (n, k) => /** @type {HTMLSelectElement} */ (document.querySelector(`#access-model-rows select[data-item="${n}"][data-kind="${k}"]`))?.value;
  const opts = [.../** @type {NodeListOf<HTMLOptionElement>} */ (document.querySelectorAll('#access-model-rows select[data-item="3"][data-kind="model"] option'))].map((o) => o.value);
  return {
    items: rows.map((r) => r.dataset.item), open: /** @type {HTMLDetailsElement} */ (document.getElementById('access-models')).open,
    m2: val(2, 'model'), e2: val(2, 'effort'), m3: val(3, 'model'), e3: val(3, 'effort'), m4: val(4, 'model'), opts,
    warn4: document.querySelector('#access-model-rows .access-model-row[data-item="4"] small.warning')?.textContent || '',
    why2: document.querySelector('#access-model-rows .access-model-row[data-item="2"] > small:not(.access-runs)')?.textContent || '',
  };
});
const proposal = await c.page.evaluate(() => { const r = document.querySelector('#access-model-rows .access-model-row[data-item="5"]');
  const sel = (k) => /** @type {HTMLSelectElement} */ (r.querySelector(`select[data-kind="${k}"]`)).value;
  return { model: sel('model'), effort: sel('effort'), text: r.querySelector('small.access-proposal')?.textContent || '' }; });
ok(!proposal.model && !proposal.effort && /^💡 proposal: Opus 5\.6 · high – rewrite \(Not approved: this item runs on auto\)$/.test(proposal.text), 'popup: a proposal that is not approved stays on auto and is shown as text (#923)', JSON.stringify(proposal));
ok(JSON.stringify(state.items) === '["2","3","4","5"]', 'popup: one row per open item (ticked item 1 left out)', JSON.stringify(state.items));
ok(state.open, 'popup: the model section is open when the plan forces something');
ok(state.m2 === 'claude-fable-5-2' && state.e2 === 'xhigh', 'popup: item 2 defaults to the plan line (Fable 5.2 · xhigh)', `${state.m2} ${state.e2}`);
ok(state.m3 === '' && state.e3 === '', 'popup: an item without a line defaults to auto', `${state.m3}|${state.e3}`);
ok(state.m4 === '' && state.warn4.includes('gpt5'), 'popup: an invalid line shows its warning and stays on auto', state.warn4);
ok(/security audit/.test(state.why2), 'popup: the plan reason is shown', state.why2);
ok(state.opts[0] === '' && state.opts.includes('claude-opus-5-6') && !state.opts.includes('claude-opus-5-5'), 'popup: model list = auto + selectable catalog models', state.opts.join(','));
// the block looks like something that folds out, and does so with mouse and keyboard (#1033)
const fold = () => c.page.evaluate(() => { const box = /** @type {HTMLDetailsElement} */ (document.getElementById('access-models')), sum = box.querySelector('summary'), css = getComputedStyle(sum), mark = sum.querySelector('.fold-mark');
  // biome-ignore lint/performance/useDomNodeTextContent: the test reads what is visible on screen
  return { open: box.open, mark: mark ? getComputedStyle(mark).transform : '', hint: /** @type {HTMLElement} */ (sum.querySelector('.fold-hint'))?.innerText || '', border: css.borderTopStyle, cursor: css.cursor, height: sum.getBoundingClientRect().height }; });
const unfolded = await fold();
await c.page.locator('#access-models summary').click();
await c.page.waitForTimeout(300);
const folded = await fold();
ok(unfolded.open && unfolded.hint === 'hide choices per item' && !folded.open && folded.hint === 'show choices per item', 'fold: the hint says what a click does', `${unfolded.hint} | ${folded.hint}`);
ok(folded.mark !== unfolded.mark && folded.border === 'solid' && folded.cursor === 'pointer' && folded.height >= 44, 'fold: turning triangle and the frame of a button', JSON.stringify({ unfolded, folded }));
await c.page.locator('#access-models summary').focus();
await c.page.keyboard.press('Enter');
const byEnter = (await fold()).open;
await c.page.keyboard.press(' ');
const bySpace = (await fold()).open;
await c.page.keyboard.press('Enter');
ok(byEnter && !bySpace, 'fold: opens and closes with the keyboard (Enter and space)', `${byEnter} ${bySpace}`);
await c.page.selectOption('#access-model-rows select[data-item="3"][data-kind="model"]', 'claude-opus-5-6');
await c.page.selectOption('#access-model-rows select[data-item="3"][data-kind="effort"]', 'high');
await c.page.selectOption('#access-model-rows select[data-item="2"][data-kind="model"]', '');
await c.page.selectOption('#access-model-rows select[data-item="2"][data-kind="effort"]', '');
await c.page.locator('#access-start').click();
await c.page.waitForTimeout(400);
const startPost = c.posts.find((p) => p.method === 'POST' && p.path === '/api/conversations/c1/workplan');
let models = null;
try { models = JSON.parse(startPost?.body || '{}').models; } catch { /* checked below */ }
ok(models?.['3']?.model === 'claude-opus-5-6' && models?.['3']?.effort === 'high', 'start: the changed choice of item 3 goes along', JSON.stringify(models));
ok(models?.['2']?.model === '' && models?.['2']?.effort === '', 'start: item 2 set back to auto goes along as auto', JSON.stringify(models?.['2']));
ok(!('4' in (models || {})) && !('5' in (models || {})) && !('1' in (models || {})), 'start: the untouched item 4 and the ticked item 1 are not sent', JSON.stringify(models));
ok(JSON.parse(startPost?.body || '{}').expect === 'hash-1', 'start: the hash of the plan shown goes along', startPost?.body);
ok(c.errors.length === 0, 'popup: no script errors', c.errors.join(' | ').slice(0, 200));
await c.ctx.close();

// 2. the work plan panel
const w = await open('/workplans.html#p.md');
await w.page.waitForSelector('#plan-box:not(.hidden)', { timeout: 5000 }).catch(() => {});
await w.page.waitForTimeout(300);
const panel = await w.page.evaluate(() => [...document.querySelectorAll('.wp-force')].map((e) => `${e.classList.contains('warning') ? 'W:' : ''}${e.textContent}`));
ok(panel.some((x) => /^🧠 Model: Fable 5\.2 · xhigh – security audit$/.test(x)), 'panel: item 2 shows the forced model and reason', JSON.stringify(panel));
ok(panel.some((x) => x.startsWith('W:⚠ ') && x.includes('gpt5')), 'panel: item 4 shows the warning', JSON.stringify(panel));
ok(panel.length === 2, 'panel: nothing for items without a line', String(panel.length));
ok(w.errors.length === 0, 'panel: no script errors', w.errors.join(' | ').slice(0, 200));
await w.ctx.close();

// 3. the plan changed while the popup was open; Dutch, desktop and phone width
const original = answers['/api/workplans/p.md'];
answers['/api/settings'].language = 'nl';
const WARN_V = { s: 'unknown model "{t}" in the "Model:" line (use {l} or a model id); this item stays on auto', w: { t: 'gpt5', l: 'haiku, opus' } };
for (const [width, conflict] of /** @type {[number, boolean][]} */ ([[1000, false], [360, true]])) {
  answers['/api/workplans/p.md'] = original;
  const d = await open('/', width);
  await d.page.evaluate(async () => {
    localStorage.setItem('steward-taal', 'nl');
    (await import(`/static/js/${'language'}.js`)).setLanguage('nl');
    (await import(`/static/js/${'chat-core'}.js`)).st.conversation = 'c1';
    await (await import(`/static/js/${'chat-access'}.js`)).accessWindow('p.md');
  });
  const changed = { ...original, hash: 'hash-2', points: [points[0], { ...points[1], force: null }, { ...points[2], force: { model: 'claude-opus-5-6', effort: 'xhigh', why: 'later' } }, { ...points[3], forceWarnings: [WARN_V] }] };
  const swap = () => { answers['/api/workplans/p.md'] = changed; };
  if (conflict) { startStatus = 409; onStart = swap; } else swap(); // seen by the check before the start, or only by the server
  await d.page.locator('#access-start').click();
  await d.page.waitForTimeout(500);
  const now2 = await d.page.evaluate(() => {
    const note = document.getElementById('access-notification'), box = note.getBoundingClientRect(), start = document.getElementById('access-start');
    return { note: note.textContent, shown: !document.getElementById('access').classList.contains('hidden'), fits: box.left >= 0 && box.right <= innerWidth, enabled: !(/** @type {HTMLButtonElement} */ (start).disabled),
      m3: /** @type {HTMLSelectElement} */ (document.querySelector('#access-model-rows select[data-item="3"][data-kind="model"]')).value, warn: document.querySelector('#access-model-rows small.warning')?.textContent || '' };
  });
  const started = d.posts.filter((p) => p.path.endsWith('/workplan')).length, patched = d.posts.filter((p) => p.method === 'PATCH' && /workplanAccess/.test(p.body)).length;
  ok(now2.shown && now2.enabled && /^⚠ Het werkplan is gewijzigd sinds dit venster openging/.test(now2.note) && now2.fits, `${width}px: a changed plan is shown again with a Dutch notice, not started`, JSON.stringify(now2));
  ok(now2.m3 === 'claude-opus-5-6', `${width}px: with the new Model line`, now2.m3);
  ok(conflict ? started === 1 : started === 0 && patched === 0, `${width}px: ${conflict ? 'also when only the server saw it (409)' : 'nothing was sent, the access of the chat neither'}`, `${started} ${patched}`);
  ok(/onbekend model "gpt5" in de regel "Model:" \(gebruik haiku, opus of een model-id\)/.test(now2.warn), `${width}px: the warning of a wrong Model line in Dutch`, now2.warn);
  // the lines and the summary of a run
  const sum = { s: '## Summary of work plan "{w}"\n\n**{h}** {k} of {n} item(s) succeeded in this run.\n\n### Overview\n\n{o}{t}\n\n{a}', w: { w: 'p', h: { s: 'Work plan "{w}" done.', w: { w: 'p' } }, k: 1, n: 1, o: { l: [{ s: '- ⬜ **Item {n}**: not started – {t}', w: { n: 1, t: 'een {n}' } }], j: '\n' }, t: '', a: { s: '_No results from sub-chats yet._' } } };
  const shown = await d.page.evaluate(async (v) => {
    const { messageEl } = await import(`/static/js/${'chat-messages'}.js`);
    const el = messageEl({ id: 9, role: 'system', time: Date.now(), text: '## Summary', details: { summary: true, translate: v } });
    document.body.append(el);
    const out = { h2: el.querySelector('h2')?.textContent, li: el.querySelector('li')?.textContent, text: el.textContent };
    el.remove();
    return out;
  }, sum);
  ok(shown.h2 === 'Samenvatting van werkplan "p"' && /Punt 1: niet gestart – een \{n\}/.test(shown.li || '') && !/succeeded|Overview/.test(shown.text), `${width}px: the summary of a run in Dutch, as markdown`, JSON.stringify(shown).slice(0, 300));
  ok(d.errors.length === 0, `${width}px: no script errors`, d.errors.join(' | ').slice(0, 200));
  startStatus = 200; onStart = () => {};
  await d.ctx.close();
}

// 4. the plan page names the items without a check
answers['/api/workplans/p.md'] = original;
answers['/api/workplan-panel/p.md'] = { ...plan, checks: [{ point: 2, kind: 'none' }, { point: 3, kind: 'none' }, { point: 4, kind: 'skipped' }] };
const n = await open('/workplans.html#p.md', 360);
await n.page.waitForSelector('.wp-checks', { timeout: 5000 }).catch(() => {});
const checks = await n.page.evaluate(() => [...document.querySelectorAll('.wp-checks')].map((e) => e.textContent));
ok(checks.length === 2 && checks.some((x) => /zonder regel "Check:".*: 2, 3$/.test(x)) && checks.some((x) => /overgeslagen.*: 4$/.test(x)), 'plan page: items without a check, and with one that will be skipped, in Dutch', JSON.stringify(checks));
await n.ctx.close();
// 5. the column with the auto choice (#1034): desktop and phone, overrule model, effort, back to auto
answers['/api/settings'].language = 'en';
answers['/api/workplans/p.md'] = original;
for (const width of [1100, 375]) {
  const d = await open('/', width);
  await d.page.evaluate(async () => {
    localStorage.setItem('steward-taal', 'en');
    (await import(`/static/js/${'chat-core'}.js`)).st.conversation = 'c1';
    await (await import(`/static/js/${'chat-access'}.js`)).accessWindow('p.md');
  });
  await d.page.waitForSelector('#access-model-rows .access-auto', { timeout: 5000 }).catch(() => {});
  const look = (n) => d.page.evaluate((n) => {
    const r = document.querySelector(`#access-model-rows .access-model-row[data-item="${n}"]`), cell = /** @type {HTMLElement} */ (r.querySelector('.access-auto')), runs = r.querySelector('.access-runs');
    const box = (e) => e.getBoundingClientRect(), list = document.getElementById('access-model-rows'), card = list.closest('.window-card');
    // biome-ignore lint/performance/useDomNodeTextContent: the test reads what is visible on screen
    return { auto: cell.innerText.replace(/\s+/g, ' ').trim(), muted: getComputedStyle(cell).opacity !== '1', runs: runs.classList.contains('hidden') ? '' : runs.textContent,
      below: box(cell).top >= box(r.querySelector('.name')).bottom - 1, stacked: box(r.querySelector('select')).top >= box(cell).bottom - 1, beside: box(r.querySelector('select')).left >= box(cell).right - 1,
      head: getComputedStyle(document.querySelector('.access-model-head')).display !== 'none', scroll: card.scrollWidth > card.clientWidth + 1 || list.scrollWidth > list.clientWidth + 1 };
  }, n);
  const pick = async (n, kind, value) => { await d.page.selectOption(`#access-model-rows select[data-item="${n}"][data-kind="${kind}"]`, value); await d.page.waitForTimeout(250); };
  const first = await look(3), planned = await look(2);
  ok(first.auto === `${width === 375 ? 'Auto chooses: ' : ''}Sonnet 5.6 · medium load line: medium` && !first.muted && !first.runs, `${width}px: model, effort and reason of auto`, JSON.stringify(first));
  ok(planned.muted && planned.runs === 'Will run: Fable 5.2 · extra high', `${width}px: an approved line shows as a deviation from auto`, JSON.stringify(planned));
  ok(width === 375 ? first.below && first.stacked && !first.head && !first.scroll : first.below && first.beside && first.head && !first.scroll, `${width}px: ${width === 375 ? 'column below the title' : 'column beside the lists, with headings'}, no sideways scrolling`, JSON.stringify(first));
  await d.page.locator('#access-models').screenshot({ path: shotPath(`popup-models-${width}.png`) }).catch(() => {});
  await pick(3, 'model', 'claude-opus-5-6');
  const byModel = await look(3);
  ok(byModel.muted && byModel.runs === 'Will run: Opus 5.6 · medium', `${width}px: overruled model: auto muted, what will run`, JSON.stringify(byModel));
  await pick(3, 'model', '');
  await pick(3, 'effort', 'max');
  const byEffort = await look(3);
  ok(byEffort.muted && byEffort.runs === 'Will run: Opus 5.6 · maximum', `${width}px: effort alone: the model the server takes then`, JSON.stringify(byEffort));
  await d.page.locator('#access-models').screenshot({ path: shotPath(`popup-models-${width}-overruled.png`) }).catch(() => {});
  await d.page.locator('#access-models summary').click();
  await d.page.mouse.move(0, 0);
  await d.page.waitForTimeout(1000);
  const shut = await d.page.evaluate(() => { const sum = document.querySelector('#access-models summary'), title = sum.querySelector('.fold-title'); return { turn: getComputedStyle(sum.querySelector('.fold-mark')).transform, lines: Math.round(title.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(title).lineHeight)), wide: sum.scrollWidth > sum.clientWidth + 1 }; });
  ok(shut.turn === 'none' && shut.lines === 1 && !shut.wide, `${width}px: closed: triangle back, title on one line`, JSON.stringify(shut));
  await d.page.locator('#access-models').screenshot({ path: shotPath(`popup-models-${width}-closed.png`) }).catch(() => {});
  await d.page.locator('#access-models summary').click();
  await pick(3, 'effort', '');
  const again = await look(3);
  ok(!again.muted && !again.runs && again.auto === first.auto, `${width}px: back to auto restores the auto choice`, JSON.stringify(again));
  ok(d.errors.length === 0, `${width}px: no script errors (column)`, d.errors.join(' | ').slice(0, 200));
  await d.ctx.close();
}
await browser.close();
finish();
