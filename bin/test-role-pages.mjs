#!/usr/bin/env node
// Browser test for the admin controls on the pages a user also reaches: for role user the menu has no Settings,
// Terminal or Local model, /status hides Back up now and the history (and never asks /api/events, which answers 403),
// /workplans hides Edit; an admin sees all of them. No script errors or unhandled rejections for either role.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const plan = {
  name: 'p.md', title: 'Plan P', text: '# Work plan: P\n\n- [ ] 1. first\n', masked: false, changed: now,
  points: [{ number: 1, ready: false, title: '1. first', state: 'open', outcome: null, rule: '', sub: null }],
  status: 'not-started', runStatus: null, parent: null, started: null, versions: [], lint: [],
};
const api = (role, extra = {}) => ({
  '/api/me': { role, name: role },
  '/api/settings': { language: 'en', site: { targets: [] } },
  '/api/status': { checks: [], time: now, backup: { active: false } },
  '/api/local': { configured: true, state: 'stopped', models: [] },
  '/api/events': { rows: [], kinds: [] },
  '/api/workplan-panel': { map: '/plans', plans: [{ name: 'p.md', title: 'Plan P', changed: now, points: 1, ready: 0, status: 'not-started', runStatus: null, started: null }] },
  '/api/workplan-panel/p.md': plan,
  ...extra,
  '/api/issues/config': { enabled: true, repos: ['projecten/steward'], defaultRepo: 'projecten/steward' },
});

const browser = await chromium.launch();
async function open(role, url, extra = {}, init = undefined) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  if (init) await ctx.addInitScript(init);
  const asked = [];
  const sent = [];
  const answers = api(role, extra);
  await ctx.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api/stream') return r.abort();
    if (p.startsWith('/api/')) {
      asked.push(p); sent.push(`${r.request().method()} ${p}`);
      // The server refuses the history to a user; the page must not depend on it.
      if (p === '/api/events' && role === 'user') return r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'This needs the admin role.' }) });
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answers[p] ?? {}) });
    }
    return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /Uncaught|unhandled/i.test(m.text())) errors.push(m.text()); });
  await page.goto(`http://stub.test${url}`);
  await page.waitForFunction(() => document.body.dataset.role, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400); // the history and the plan load after /api/me
  return { ctx, page, asked, sent, errors };
}
const shown = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const inMenu = (page, sel) => page.locator(`#menu-list ${sel}`).count();

for (const role of ['user', 'admin']) {
  const admin = role === 'admin';
  const s = await open(role, '/status.html');
  ok(s.errors.length === 0, `${role} /status: no script errors or unhandled rejections`, s.errors.join(' | ').slice(0, 200));
  ok(s.asked.includes('/api/events') === admin, `${role} /status: ${admin ? 'loads' : 'never asks'} the history`);
  ok(s.asked.includes('/api/local') === admin && (await s.page.locator('#checks tr').count() > 0) === admin, `${role} /status: ${admin ? 'shows' : 'never asks'} the state of the local model (#575)`);
  ok(await shown(s.page, '#button-backup') === admin, `${role} /status: Back up now ${admin ? 'shown' : 'hidden'}`);
  ok(await shown(s.page, '#history-part') === admin, `${role} /status: history ${admin ? 'shown' : 'hidden'}`);
  for (const sel of ['a[href="/settings"]', 'a[href="/terminal"]', '.menu-local-open']) {
    ok((await inMenu(s.page, sel) > 0) === admin, `${role} menu: ${sel} ${admin ? 'present' : 'absent'}`);
  }
  ok(await inMenu(s.page, 'a[href="/status"]') === 1, `${role} menu: Status stays`);
  await s.ctx.close();

  const w = await open(role, '/workplans.html#p.md');
  await w.page.waitForSelector('#plan-box:not(.hidden)', { timeout: 5000 }).catch(() => {});
  ok(w.errors.length === 0, `${role} /workplans: no script errors`, w.errors.join(' | ').slice(0, 200));
  ok(await shown(w.page, '#plan-box'), `${role} /workplans: the plan opens`);
  ok(await shown(w.page, '#edit') === admin, `${role} /workplans: Edit ${admin ? 'shown' : 'hidden'}`);
  await w.ctx.close();
}
// Report bug / Request feature land before Log out on every page, not after it.
for (const url of ['/', '/status.html', '/memory.html']) {
  const s = await open('admin', url);
  await s.page.waitForSelector('#menu-list .menu-issue', { state: 'attached', timeout: 5000 }).catch(() => {});
  const order = await s.page.locator('#menu-list > *').evaluateAll((l) => l.map((e) => (e.classList.contains('menu-forgejo-issues') ? 'forgejo' : e.classList.contains('menu-issue') ? 'issue' : e.id === 'menu-sign-out' ? 'out' : '')).filter(Boolean));
  ok(JSON.stringify(order) === '["issue","issue","forgejo","out"]', `${url}: the issue buttons and Forgejo issues come before Log out`, JSON.stringify(order));
  await s.ctx.close();
}
// b-client: role user in the chat and memory pages (#52, #53, #54, #63, #64)
const shownCss = (page, sel) => page.evaluate((q) => { const e = document.querySelector(q); return !!e && getComputedStyle(e).display !== 'none'; }, sel);
const chatApi = { '/api/workplans/p.md': { machines: { estimated: true, machines: [{ name: 'ct1', known: true, needed: 'write', points: [1] }] } } };
for (const role of ['user', 'admin']) {
  const admin = role === 'admin';
  const m = await open(role, '/memory.html', { '/api/memory': { notes: [] } });
  for (const sel of ['#new', '#save', '#remove']) ok(await shownCss(m.page, sel) === admin, `${role} /memory: ${sel} ${admin ? 'shown' : 'hidden'}`);
  ok(m.errors.length === 0, `${role} /memory: no script errors`, m.errors.join(' | ').slice(0, 200));
  await m.ctx.close();

  const c = await open(role, '/', chatApi);
  for (const sel of ['#allow-machine', '#allow-fixed', '#plan-execute-all']) ok(await shownCss(c.page, sel) === admin, `${role} chat: ${sel} ${admin ? 'shown' : 'hidden'}`);
  ok(await c.page.locator('#model option[value="lokaal-qwen4"]').count() === (admin ? 1 : 0), `${role} chat: the local model ${admin ? 'can' : 'cannot'} be chosen (#521)`);
  // the language is local for a user: no PATCH /api/settings leaves the browser
  c.sent.length = 0;
  await c.page.evaluate(() => { const l = /** @type {HTMLSelectElement} */ (document.getElementById('language-choice')); l.value = l.value === 'nl' ? 'en' : 'nl'; l.dispatchEvent(new Event('change', { bubbles: true })); });
  await c.page.waitForTimeout(300);
  ok(c.sent.includes('PATCH /api/settings') === admin, `${role} chat: language change ${admin ? 'is saved' : 'stays local (no PATCH /api/settings)'}`, c.sent.join(','));
  // access popup: no "Everything the plan needs", no level Everything free, sliders max 1, default read, saved free is clamped
  await c.page.evaluate(async () => {
    const a = await import(`/js/${'chat-access'}.js`);
    await a.accessWindow('p.md');
    return true;
  });
  await c.page.locator('#access-choices button').last().click(); // Fine-tune: the sliders become active
  const info = await c.page.evaluate(() => {
    const choices = [...document.querySelectorAll('#access-choices button')].map((b) => b.textContent);
    const r = /** @type {HTMLInputElement} */ (document.querySelector('#access-rows input[type="range"]'));
    return { levels: document.querySelectorAll('#access-levels button').length, n: choices.length, max: r?.max, value: r?.value, shown: !document.getElementById('access').classList.contains('hidden') };
  });
  ok(info.shown && info.n === (admin ? 3 : 2), `${role} access: ${admin ? 'three' : 'two (no Everything the plan needs)'} choices`, JSON.stringify(info));
  ok(info.levels === (admin ? 3 : 2), `${role} access: ${admin ? 'three' : 'two (no Everything free)'} permission levels`, JSON.stringify(info));
  ok(info.max === (admin ? '2' : '1'), `${role} access: slider max ${admin ? 2 : 1}`, JSON.stringify(info));
  ok(info.value === (admin ? '2' : '1'), `${role} access: default ${admin ? 'free' : 'read'}`, JSON.stringify(info));
  // a Restore button (class change-restore) is hidden for a user
  const restore = await c.page.evaluate(() => { const b = Object.assign(document.createElement('button'), { className: 'change-button change-restore' }); b.textContent = 'x'; document.body.append(b); return getComputedStyle(b).display !== 'none'; });
  ok(restore === admin, `${role} chat: Restore ${admin ? 'shown' : 'hidden'}`);
  // #51: the reason of a lighter-model rule is translated whichever language the server stored it in
  const reasons = await c.page.evaluate(async () => { const { setLanguage } = await import(`/js/${'language'}.js`); setLanguage('nl'); const { reasonText } = await import(`/js/${'chat-messages'}.js`); return [reasonText("Sonnet's estimate: low"), reasonText('inschatting van Sonnet: low')]; });
  ok(reasons[0] === reasons[1] && /^inschatting van Sonnet: /.test(reasons[0]), `${role}: reasonText shows an English stored reason in the Dutch interface too`, JSON.stringify(reasons));
  await c.ctx.close();
}
// #860: an ordinary visit of a user asks for nothing the server refuses; each refusal is a line role-denied in the history. The
// role hook itself judges every call the page sends, on every page a user can open, with the menu open; on the chat page also
// an @ mention, the file viewer, the card of a proposed task and a push subscription left by an admin on the same browser.
{
  const { denies } = await import('../lib/roles.js');
  const patternOf = (p) => p.replace(/^(\/api\/workplan-panel\/)[^/]+/, '$1:name').replace(/^(\/api\/conversations\/)[^/]+/, '$1:id');
  const refused = (sent) => [...new Set(sent.filter((x) => { const [method, p] = x.split(' '); return denies({ role: 'user' }, method, patternOf(p), {}) !== null; }))].sort();
  const oldPush = () => { // a browser in which an admin had notifications on
    const sub = { endpoint: 'https://push.example/x' };
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {}, getRegistration: async () => ({ pushManager: { getSubscription: async () => sub }, getNotifications: async () => [] }) } });
  };
  const chatWork = async (page) => {
    const field = page.locator('#text');
    await field.fill('@/ho'); await page.waitForTimeout(400);
    await field.fill('');
    await page.evaluate(async () => {
      const bar = document.createElement('div'); bar.id = 'proposal-bar'; document.body.append(bar);
      const { proposalCard } = await import(`/js/${'task-proposal'}.js`); proposalCard('p1', bar);
      const { openFile } = await import(`/js/${'chat-viewer'}.js`); await openFile('/home/x/a.txt');
    });
  };
  const expected = { '/': ['GET /api/file', 'GET /api/git/repos', 'GET /api/local', 'GET /api/mention/paths', 'GET /api/task-proposals/p1', 'POST /api/push/bind'], '/workplans.html#p.md': ['GET /api/local', 'GET /api/workplan-panel/p.md/gemini-review'], '/status.html': ['GET /api/events', 'GET /api/local'], '/memory.html': ['GET /api/local'], '/split.html': ['GET /api/local'], '/help.html': ['GET /api/local'] };
  for (const role of ['user', 'admin']) for (const [url, wanted] of Object.entries(expected)) {
    const s = await open(role, url, {
      '/api/conversations': { conversations: [], archived: 0, more: false }, '/api/memory': { notes: [] }, '/api/mcp': [], '/api/git/repos': { dirs: [] }, '/api/mention/paths': { items: [] },
      '/api/file': { filePath: '/home/x/a.txt', kind: 'text', text: 'x', size: 1, changed: now, language: 'txt' },
    }, url === '/' ? oldPush : undefined);
    await s.page.locator('#menu-button').click(); await s.page.waitForTimeout(400);
    await s.page.keyboard.press('Escape');
    const roleAsked = s.asked.filter((p) => p === '/api/me').length; // before chatWork(): its imports are a second copy of the modules
    if (url === '/') await chatWork(s.page);
    await s.page.waitForTimeout(300);
    const got = refused(s.sent);
    if (role === 'user') ok(got.length === 0, `#860 user ${url}: no call that is refused`, got.join(', '));
    else ok(wanted.every((x) => got.includes(x)), `#860 control: an admin ${url} does send them`, `missing ${wanted.filter((x) => !got.includes(x)).join(', ')} · got ${got.join(', ')}`);
    ok(s.errors.length === 0, `#860 ${role} ${url}: no script errors`, s.errors.join(' | ').slice(0, 200));
    if (['/', '/workplans.html#p.md', '/memory.html'].includes(url)) ok(roleAsked === 1, `#860 ${role} ${url}: the role is asked once`, String(roleAsked));
    if (url === '/' && role === 'user') {
      ok(/Only an admin can save scheduled tasks|Alleen een admin kan geplande taken/.test(await s.page.locator('#proposal-bar').textContent()), '#860 user: the proposal card says who can save it', await s.page.locator('#proposal-bar').textContent());
      ok(/admin role|rol admin/.test(await s.page.locator('#viewer-info').textContent()), '#860 user: the file viewer says why it stays empty', await s.page.locator('#viewer-info').textContent());
      ok(!(await shownCss(s.page, '#sessions-button')), '#860 user: no button for terminal sessions');
    }
    await s.ctx.close();
  }
}
await browser.close();
finish();
