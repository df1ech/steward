#!/usr/bin/env node
// Browser test of the admin pages (audit 1.95, part 12): code review follows the address and keeps its results apart
// (#853), a double click makes one thing (#855), the status page keeps its parts and its messages (#856) and asks
// nothing while hidden (#857), site language, date format and model names on every page (#858), a failed start of the
// settings (#859) and the small ones (#861). Against a stub API. Skipped (exit 77) without playwright.
// requires: playwright
// timeout: 280
import './fixtures/env.mjs';
import { browser, finish, later, now, ok } from './fixtures/stubbed.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { publicRoot, staticResponse, stubConversation, VIEWPORTS } from './fixtures/browser.mjs';

const PAGES = { '/status': '/status.html', '/settings': '/settings.html', '/users': '/users.html', '/code-review': '/code-review.html', '/workplans': '/workplans.html', '/claude-config': '/claude-config.html', '/login': '/login.html' };
const SITE = { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], mfa_on: true, time_zone: 'Europe/Amsterdam', session_hours_lan: 12, session_hours_wg: 1, compact_threshold: 100000,
  archive_after_days: 0, archive_sub_after_days: 0, passkey_per_window: 'off', notifications: 'all', role: 'admin', site: { targets: [], locale: 'en-GB', models: [{ id: 'claude-opus-5-6', family: 'opus', label: 'Opus 5.6', selectable: true }] } };
const ME = { role: 'admin', user: 'ann', passkeys: [], networkName: 'LAN', ip: '::1', expires: now + 1000 };

// answer(method, path, url, body) → object | [status, object] | undefined (the default); may be async.
/** @typedef {(method: string, path: string, url: URL, body: string | null) => any} Answer */
async function open(viewport, address, answer = /** @type {Answer} */ (() => undefined), { context = {}, init = null, clock = false } = {}) {
  const ctx = await browser.newContext({ viewport, ...context });
  const calls = [], asked = [], errors = [];
  if (init) await ctx.addInitScript(init);
  await ctx.route('**/*', async (r) => {
    const req = r.request(), u = new URL(req.url()), p = u.pathname, method = req.method();
    if (p === '/api/stream') return r.abort();
    if (!p.startsWith('/api/')) return r.fulfill(staticResponse(PAGES[p] || p) || { status: 200, contentType: 'text/plain', body: '' });
    asked.push(p);
    if (method !== 'GET') calls.push([method, p, req.postData() || '']);
    let a = await answer(method, p, u, req.postData());
    if (a === undefined) {
      a = { '/api/settings': SITE, '/api/me': ME, '/api/status': { checks: [], time: now, backup: { active: false } }, '/api/usage': { limits: null }, '/api/events': { rows: [], kinds: [] },
        '/api/me/sessions': { sessions: [] }, '/api/sessions': { sessions: [] }, '/api/cli-version': { w: { v: '1' }, history: [], guard: 'on' }, '/api/plannings': [], '/api/mcp': [],
        '/api/api-keys': { enabled: true, keys: [], tasks: [] }, '/api/users': { users: [{ id: 1, name: 'ann', role: 'admin', passkeys: 1, sessions: 1 }] }, '/api/push': { devices: [] },
        '/api/push/channels': { channels: [] }, '/api/issues/config': { enabled: false, repos: [] } }[p] ?? {};
    }
    const [status, body] = Array.isArray(a) && a.length === 2 && typeof a[0] === 'number' ? a : [200, a];
    return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  if (clock) await page.clock.install();
  await page.goto(`http://steward.test${address}`);
  await page.waitForTimeout(700);
  const count = (p, method = null) => (method ? calls.filter((c) => c[0] === method && c[1] === p).length : asked.filter((x) => x === p).length);
  const done = async (name) => { ok(!errors.length, `${name}: no page errors`, errors.join(' | ').slice(0, 200)); await ctx.close(); };
  return { page, ctx, calls, errors, count, done, wait: (ms = 300) => page.waitForTimeout(ms) };
}
const text = (page, sel) => page.locator(sel).innerText();
const BAD = [502, { error: 'Steward is restarting' }];
// Every Dutch translation that differs from its English key.
const NL = {};
for (const f of fs.readdirSync(path.join(publicRoot, 'js')).filter((n) => /^language-nl-\d+\.js$/.test(n))) for (const part of Object.values(await import(path.join(publicRoot, 'js', f)))) Object.assign(NL, part);
const DUTCH = Object.entries(NL).filter(([en, nl]) => nl !== en && !(nl in NL)).map(([, nl]) => nl);
const inView = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1; }, sel);

// ---------- #858, the whole class: no number or date is written without the site's locale ----------
for (const f of fs.readdirSync(path.join(publicRoot, 'js')).filter((n) => n.endsWith('.js'))) {
  const bad = fs.readFileSync(path.join(publicRoot, 'js', f), 'utf8').match(/toLocale(?:Date|Time)?String\(\s*(?:\)|undefined)/g);
  if (bad) ok(false, `#858: ${f} writes a date or number without the locale`, bad.join());
}
for (const f of ['status', 'users', 'claude-config', 'code-review', 'memory', 'workplans', 'help', 'split', 'settings']) {
  const source = fs.readFileSync(path.join(publicRoot, 'js', `${f}.js`), 'utf8');
  ok(f === 'settings' ? /setSite\(cfg\.site\)/.test(source) : /siteReady/.test(source), `#858: the ${f} page starts with the site's names, date format and language`);
}

for (const [vp, viewport] of VIEWPORTS) {
  const dutch = { context: { locale: 'nl-NL', timezoneId: 'America/New_York' } };
  // ---------- #858 language on a first visit ----------
  {
    const o = await open(viewport, '/status', () => undefined, dutch);
    await o.wait(500);
    const body = await text(o.page, 'main');
    ok(/Login sessions of all users/.test(body) && /Usage/.test(body) && /Claude CLI version/.test(body) && !/Gebruik|Loginsessies/.test(body), `${vp} #858: the status page of an English site is English in a Dutch browser`, body.slice(0, 200));
    await o.done(`${vp} #858 status`);
    const s = await open(viewport, '/settings#meldingen', (_m, p) => (p === '/api/push' ? { devices: [{ name: 'phone', end: 'x', last: now }] } : undefined), dutch);
    await s.wait(500);
    ok(/Last delivered/.test(await text(s.page, '#push-devices')), `${vp} #858: the devices on the settings page as well`, await text(s.page, '#push-devices'));
    await s.done(`${vp} #858 settings`);
  }
  {
    const plan = { name: 'p', title: 'Plan p', text: 'x\n', masked: false, changed: 1, points: [{ number: 1, title: 'one', state: 'busy', model: 'claude-opus-5-6', tokens: 1234567 }], status: 'busy', versions: [], lint: [] };
    const o = await open(viewport, '/workplans#p', (_m, p) => (p === '/api/workplan-panel' ? [{ name: 'p', title: 'Plan p', changed: 1 }] : p === '/api/workplan-panel/p' ? plan : p === '/api/pending' ? { items: [] } : undefined), dutch);
    const board = await o.page.locator('.wp-col .wp-card').first().innerText().catch(() => '');
    ok(/Opus 5\.6/.test(board) && /1,234,567/.test(board), `${vp} #858: the board names the model and writes numbers as the site does`, board);
    const when = await o.page.evaluate(async () => (await import(`/static/js/${'task-proposal'}.js`)).whenText({ kind: 'once', at: Date.parse('2027-01-02T08:00:00Z'), at_local: '2027-01-02T09:00' }));
    ok(/02\/01\/2027,? 09:00/.test(when), `${vp} #858: a proposed task shows the time of the site, not of the browser`, when);
    await o.done(`${vp} #858 workplans`);
  }

  // ---------- #858, the whole class: nothing on any page stays in the browser's language ----------
  for (const address of ['/', '/status', '/settings', '/users', '/workplans', '/code-review', '/claude-config']) {
    const conversation = { conversation: stubConversation, workplan: null, status: 'done', activity: '', queue: [], permissions: [], tasks: [], todos: [], messages: [] };
    const o = await open(viewport, address === '/' ? '/#g=c1' : address, (_m, p) => (p === '/api/conversations/c1' ? conversation : p === '/api/conversations' ? { conversations: [], archived: 0, more: false } : p === '/api/commands' || p === '/api/workplan-panel' ? [] : undefined), dutch);
    await o.wait(700);
    const left = await o.page.evaluate((words) => {
      const dutch = new Set(words), found = new Set();
      for (const e of document.querySelectorAll('body *')) {
        if (e.closest('[data-language-select]')) continue;
        for (const s of [...[...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent), e.getAttribute('title'), e.getAttribute('placeholder'), e.getAttribute('aria-label')]) if (s && dutch.has(s.trim())) found.add(s.trim());
      }
      return [...found];
    }, DUTCH);
    ok(!left.length, `${vp} #858: no Dutch on ${address} of an English site`, left.slice(0, 6).join(' | '));
    await o.ctx.close();
  }

  // ---------- #856 status: the parts come back, the message is in view ----------
  {
    let me = 0, sessions = 0, cli = 0;
    const o = await open(viewport, '/status', (_m, p) => {
      if (p === '/api/me') { me++; return me <= 3 ? BAD : undefined; }
      if (p === '/api/sessions') { sessions++; return sessions === 1 ? BAD : undefined; }
      if (p === '/api/cli-version') { cli++; return cli === 1 ? { w: { v: '1' }, history: [], guard: 'on', smoke_running: true } : cli === 2 ? BAD : undefined; }
      if (p === '/api/back-up') return [500, { error: 'no space' }];
      return undefined;
    }, { clock: true });
    const step = async (ms) => { for (let t = 0; t < ms; t += 1000) { await o.page.clock.fastForward(1000); await o.wait(60); } };
    await step(36_000);
    ok(await o.page.isVisible('#history-part') && await o.page.isVisible('#login-sessions') && await o.page.isVisible('#cli-version'), `${vp} #856: after a 502 history, login sessions and CLI block appear`);
    await step(12_000);
    ok(sessions >= 2 && !await o.page.locator('#cli-version button').isDisabled(), `${vp} #856: the CLI button comes back after a failed question during a run`, `${cli}`);
    await o.page.locator('#button-backup').scrollIntoViewIfNeeded();
    await o.page.locator('#button-backup').click();
    await o.wait(400);
    ok(await inView(o.page, '#notification'), `${vp} #856: the message of a button further down is in view`);
    await o.page.evaluate(() => scrollTo(0, 0));
    ok(await o.page.evaluate(() => document.getElementById('notification').classList.contains('fixed')), `${vp} #856: and stays at the bottom edge`);
    await o.done(`${vp} #856`);
    const u = await open(viewport, '/users');
    ok(await u.page.evaluate(() => document.querySelector('.card').lastElementChild.id === 'notification' && document.getElementById('notification').classList.contains('fixed')), `${vp} #856: the users page too`);
    await u.done(`${vp} #856 users`);
  }

  // ---------- #857 a hidden tab asks nothing ----------
  {
    const o = await open(viewport, '/status', () => undefined, { clock: true, init: () => { Object.defineProperty(document, 'hidden', { get: () => /** @type {any} */ (window).__hidden === true }); } });
    const seen = () => ['/api/status', '/api/usage', '/api/local'].map((p) => o.count(p)).join();
    const tick = async () => { for (let i = 0; i < 10; i++) { await o.page.clock.fastForward(30_000); await o.wait(50); } };
    await o.page.evaluate(() => { /** @type {any} */ (window).__hidden = true; });
    const before = seen();
    await tick();
    ok(seen() === before, `${vp} #857: ten timer rounds in a hidden tab ask nothing`, `${before} → ${seen()}`);
    await o.page.evaluate(() => { /** @type {any} */ (window).__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
    await o.wait(500);
    ok(o.count('/api/status') === Number(before.split(',')[0]) + 1, `${vp} #857: shown again it asks at once`, seen());
    const local = () => o.count('/api/local');
    await o.page.evaluate(async () => { (await import(`/static/js/${'menu'}.js`)).followLocal('menu', true); });
    await o.wait(300);
    await o.page.evaluate(() => { /** @type {any} */ (window).__hidden = true; });
    const had = local();
    await o.page.clock.fastForward(30_000); await o.wait(200);
    ok(local() === had, `${vp} #857: the local model is not followed from a hidden tab either`, `${had} → ${local()}`);
    await o.done(`${vp} #857`);
  }

  // ---------- #859 a failed start of the settings ----------
  {
    let settings = 0, keys = 0;
    const o = await open(viewport, '/settings#algemeen', (m, p) => {
      if (p === '/api/settings' && m === 'GET') { settings++; return settings === 1 ? BAD : undefined; }
      if (p === '/api/api-keys') { keys++; return keys === 1 ? [500, { error: 'broken' }] : undefined; }
      if (p === '/api/settings') return { settings: SITE, changed: ['language'] };
      return undefined;
    });
    await o.page.evaluate(() => { for (const s of ['#mfa-button', '#mfa-confirm']) document.querySelector(s).dispatchEvent(new MouseEvent('click')); for (const f of ['#form-session', '#form-chat']) /** @type {HTMLFormElement} */ (document.querySelector(f)).requestSubmit(); });
    await o.wait(400);
    ok(o.count('/api/settings', 'PATCH') === 0 && o.count('/api/settings/mfa', 'POST') === 0, `${vp} #859: before the settings are there nothing is sent`);
    await o.page.selectOption('#language', 'nl');
    await o.wait(400);
    ok(o.count('/api/settings', 'PATCH') === 1, `${vp} #859: a language choice is still saved`);
    ok(/broken/.test(await o.page.locator('#api-key-list').textContent()), `${vp} #859: the API keys say why they are not there`, await o.page.locator('#api-key-list').textContent());
    await o.wait(5200);
    ok(await o.page.locator('#mfa-button').textContent() !== '' && !await o.page.locator('#api-key-form').evaluate((f) => f.classList.contains('hidden')), `${vp} #859: after a moment settings and keys load by themselves`);
    await o.done(`${vp} #859`);
  }

  // ---------- #855 a double click makes one thing ----------
  {
    const slow = async (m) => { if (m === 'POST') await later(700); };
    const twice = async (o, sel, p, name) => {
      await o.page.locator(sel).first().scrollIntoViewIfNeeded();
      await o.page.locator(sel).first().dblclick();
      await o.page.locator(sel).first().click({ force: true, timeout: 500 }).catch(() => {});
      await o.wait(1100);
      ok(o.count(p, 'POST') === 1, `${vp} #855: a double click on ${name} makes one`, String(o.count(p, 'POST')));
    };
    const u = await open(viewport, '/users', async (m, p) => { await slow(m); return p === '/api/users' && m === 'POST' ? { users: [] } : undefined; });
    await u.page.fill('#new-name', 'bob'); await u.page.fill('#new-password', 'a long password 123');
    await twice(u, '#new-user button[type=submit], #new-user button:not([type])', '/api/users', '"new user"');
    await u.done(`${vp} #855 users`);
    const s = await open(viewport, '/settings#planning', async (m, p) => {
      await slow(m);
      if (p === '/api/plannings' && m === 'GET') return [{ id: 'x', name: 'n', kind: 'interval', hours: 1, level: 'read', active: 1, days: [] }];
      return p === '/api/api-keys' && m === 'POST' ? { key: 'shown-once' } : undefined;
    });
    await twice(s, '.planning button:has-text("Run now")', '/api/plannings/x/now', '"Run now"');
    await s.page.click('#p-new'); await s.page.fill('#p-name', 'n'); await s.page.fill('#p-assignment', 'a');
    await twice(s, '#planning-form button[type=submit]', '/api/plannings', 'a new scheduled task');
    await s.page.fill('#k-name', 'key');
    await twice(s, '#api-key-form button[type=submit]', '/api/api-keys', '"Create key"');
    // ---------- #861 a hidden invalid field does not block Save ----------
    await s.page.click('#p-new'); await s.page.fill('#p-name', 'n'); await s.page.fill('#p-assignment', 'a');
    await s.page.selectOption('#p-kind', 'interval'); await s.page.fill('#p-hours', '0');
    await s.page.selectOption('#p-kind', 'daily');
    const n = s.count('/api/plannings', 'POST');
    await s.page.click('#planning-form button[type=submit]');
    await s.wait(1100);
    ok(s.count('/api/plannings', 'POST') === n + 1, `${vp} #861: wrong hours, then "fixed days": Save works`);
    await s.done(`${vp} #855 settings`);
  }

  // ---------- #853 code review ----------
  {
    const project = (id) => ({ id, label: id, source: 'git', repo: 'r', consent: null, present: true, tickets: null });
    const review = (p, id) => ({ id, project: p, state: 'done', result: 'done', verdict: 'bug', started: now, range: `range of ${id}`, files: [], skipped: [], parts: [], tokens: {}, tickets: {}, findings: [{ n: 1, file: 'a.js', line: 1, severity: 'high', title: `finding of ${id}`, triage: { verdict: 'unsure' }, ticket: null }] });
    let slowVersions = 0;
    const o = await open(viewport, '/code-review', async (_m, p) => {
      if (p === '/api/code-review') return { available: true, busy: null, projects: [project('A'), project('B')], perDay: 3, usedToday: 0 };
      const at = /projects\/(A|B)(\/.*)?$/.exec(p);
      if (p === '/api/code-review/preview') return { digest: 'd', range: 'x', files: [{ path: 'a', status: 'changed' }], estimate: {}, perDay: 3, usedToday: 3, consent: { by: 'ann' } };
      if (!at) return undefined;
      const [, id, rest = ''] = at;
      if (rest === '/versions') { if (id === 'A') await later(slowVersions); return { commits: [{ id: `${id}${id}111111`, subject: `commit of ${id}` }, { id: `${id}222222`, subject: `older of ${id}` }] }; }
      if (rest === '/consent') return { consent: { by: 'ann' } };
      if (rest.endsWith('/ticket')) { await later(600); return { ticket: { action: 'created', number: 3 } }; }
      if (rest === '/reviews') return { reviews: [1, 2].map((n) => ({ id: `${id}-r${n}`, started: now, range: `r${n}`, state: 'done', findings: 1 })) };
      if (rest.startsWith('/reviews/')) return review(id, rest.split('/')[2]);
      return undefined;
    });
    const { page } = o;
    const shows = () => page.locator('#result-body').innerText().catch(() => '');
    const openReview = async (n) => { await page.locator('#history button').nth(n - 1).click(); await o.wait(); };
    await openReview(1); await openReview(2);
    await page.goBack(); await o.wait(500);
    ok((await shows()).includes('finding of A-r1'), `${vp} #853: Back shows the earlier review`, (await shows()).slice(0, 80));
    await page.goForward(); await o.wait(500);
    ok((await shows()).includes('finding of A-r2'), `${vp} #853: Forward the later one`);
    await page.evaluate(() => history.back()); await o.wait(300);
    await page.locator('#result-body button:has-text("Make a ticket anyway")').click();
    await openReview(2);
    await o.wait(700);
    ok((await shows()).includes('finding of A-r2') && !(await shows()).includes('finding of A-r1'), `${vp} #853: a late ticket answer does not bring the old result back`, (await shows()).slice(0, 80));
    slowVersions = 800;
    await page.selectOption('#scope-kind', 'range');
    await page.selectOption('#project', 'B');
    await o.wait(1200);
    ok(/of B/.test(await text(page, '#scope-detail')) && !/of A/.test(await text(page, '#scope-detail')), `${vp} #853: the commits of one project do not land under another`, await text(page, '#scope-detail'));
    await page.selectOption('#scope-kind', 'path');
    await page.fill('#scope-path', 'lib/');
    await page.click('#consent-allow');
    await o.wait();
    ok(await page.inputValue('#scope-path') === 'lib/', `${vp} #853: allowing the project keeps the typed path`);
    await page.click('#preview');
    await o.wait(400);
    ok(await page.locator('#start').isDisabled() && /daily limit/.test(await text(page, '#confirm-box')), `${vp} #861: at the daily limit sending is off and says why`);
    await o.done(`${vp} #853`);
  }

  // ---------- #861 small points ----------
  {
    let skills = 0;
    const o = await open(viewport, '/claude-config', async (_m, p) => {
      if (p === '/api/claude-config') return { servers: [], stewardLoads: false };
      if (p === '/api/claude-config/files/skill') { skills++; await later(800); return { entries: [{ name: 'the-skill', changed: now }] }; }
      if (p === '/api/claude-config/files/command') return { entries: [{ name: 'the-command', changed: now }] };
      return undefined;
    });
    await o.page.click('[data-cc-tab="files"]');
    await o.wait();
    await o.page.selectOption('#cc-kind', 'skill'); await o.page.selectOption('#cc-kind', 'command');
    await o.wait(1200);
    const list = await o.page.locator('#cc-file-list').textContent();
    ok(skills > 0 && /the-command/.test(list) && !/the-skill/.test(list), `${vp} #861: the list of the kind chosen last`, list);
    await o.done(`${vp} #861 claude-config`);
  }
  {
    const plan = { name: 'p', title: 'Plan p', text: 'x\n', masked: false, changed: 1, points: [], status: 'not-started', versions: ['v1.md'], lint: [] };
    const o = await open(viewport, '/workplans#p/difference', async (_m, p) => {
      if (p === '/api/workplan-panel') return [{ name: 'p', title: 'Plan p', changed: 1 }];
      if (p === '/api/workplan-panel/p') return plan;
      if (p.includes('/versions/')) { await later(1500); return { text: 'y\n' }; }
      return undefined;
    });
    await o.page.click('#to-list');
    await o.wait(1600);
    await o.done(`${vp} #861 back to the list while a difference loads`);
  }
  {
    let configs = 0, older = 0, closed = false;
    const issue = (n) => ({ number: n, title: `Issue ${n}`, state: 'open', labels: [] });
    const o = await open(viewport, '/status', async (_m, p, u) => {
      if (p === '/api/issues/config') { configs++; await later(300); return { enabled: true, repos: ['a/b'], defaultRepo: 'a/b' }; }
      if (p === '/api/forgejo-issues') { if (u.searchParams.get('page') === '2') { older++; return BAD; } return { issues: closed ? [issue(1)] : [issue(1), issue(2)], more: true }; }
      if (p === '/api/forgejo-issues/2') return { issue: { ...issue(2), state: closed ? 'closed' : 'open', body: 'b', comments: [], url: 'http://x' } };
      if (p === '/api/forgejo-issues/2/close') { closed = true; return {}; }
      if (p === '/api/issues/context') { await later(900); return { text: '## Context\nthe context' }; }
      return undefined;
    });
    const { page } = o;
    const asked = configs;
    await page.evaluate(async () => { const m = await import(`/static/js/${'issue'}.js`); await Promise.all(Array.from({ length: 50 }, () => m.settings())); });
    ok(configs === asked && asked === 1, `${vp} #861: the issue settings are asked for once`, String(configs));
    await page.click('#menu-button'); await page.click('.menu-forgejo-issues'); await o.wait(400);
    await page.click('#fi-more'); await o.wait(400);
    ok(older === 1 && !await page.locator('#fi-more').isDisabled(), `${vp} #861: a failed "Show older" can be tried again`);
    await page.click('.fi-item:has-text("Issue 2")'); await o.wait();
    await page.click('#fi-shut'); await o.wait(500);
    await page.click('#fi-back');
    ok(await page.locator('.fi-item:has-text("Issue 2")').count() === 0 && await page.locator('.fi-item:has-text("Issue 1")').count() === 1, `${vp} #861: a closed issue is gone from the open list`);
    await page.click('#fi-close');
    await page.evaluate(async () => { (await import(`/static/js/${'issue'}.js`)).openIssue({ type: 'bug' }); });
    await o.wait(300);
    await page.click('#issue-preview-button');
    await o.wait(1200);
    ok(/the context/.test(await page.locator('#issue-preview').textContent()), `${vp} #861: context that arrives late shows in the open preview`, await page.locator('#issue-preview').textContent());
    await o.done(`${vp} #861 issues`);
  }
    // A return address with % (a note with a space in its name) survives logging in; an address elsewhere does not.
    for (const [back, want] of [['/memory#my%20note.md', '/memory#my%20note.md'], ['//evil.test/x', '/'], ['/\\evil.test', '/']]) {
      const o = await open(viewport, `/login?back=${encodeURIComponent(back)}`, (_m, p) => (p === '/api/login' ? { next: 'done' } : p === '/api/login-state' ? { users: 1 } : undefined));
      await o.page.fill('#user', 'ann'); await o.page.fill('#password', 'x');
      await o.page.click('#button-password');
      await o.wait(600);
      const at = o.page.url().replace('http://steward.test', '');
      ok(at === want, `${vp} #861: return address ${back} → ${want}`, at);
      await o.ctx.close();
    }
  {
    // A slow fork tree of one chat must not land in the window of another.
    const node = (id, title) => ({ id, title, parent: null, firstPrompt: title, cost: 0, created: now, rewinds: [] });
    const conversation = { conversation: stubConversation, workplan: null, status: 'done', activity: '', queue: [], permissions: [], tasks: [], todos: [], messages: [] };
    const o = await open(viewport, '/#g=c1', async (_m, p) => {
      if (p === '/api/conversations/c1' || p === '/api/conversations/c2') return { ...conversation, conversation: { ...stubConversation, id: p.slice(-2) } };
      if (p === '/api/conversations/c1/fork-tree') { await later(900); return { nodes: [node('c1', 'tree of one')] }; }
      if (p === '/api/conversations/c2/fork-tree') return { nodes: [node('c2', 'tree of two')] };
      if (p === '/api/conversations') return { conversations: [], archived: 0, more: false };
      if (p === '/api/commands') return [];
      return undefined;
    });
    await o.page.evaluate(async () => {
      const [{ openForkTree }, { st }] = await Promise.all([import(`/static/js/${'fork-tree'}.js`), import(`/static/js/${'chat-core'}.js`)]);
      openForkTree(); st.conversation = 'c2'; openForkTree();
    });
    await o.wait(1300);
    const tree = await o.page.locator('#fork-tree-content').textContent();
    ok(/tree of two/.test(tree) && !/tree of one/.test(tree), `${vp} #861: the fork tree of the chat asked last`, tree);
    await o.ctx.close();
  }
}

await browser.close();
finish();
