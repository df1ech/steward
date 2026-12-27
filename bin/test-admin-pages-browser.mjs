#!/usr/bin/env node
// Browser test of the admin pages (audit 16, part 12): typed text survives Back and tabs (#333 #440 #441), the board
// does not defeat the "changed meanwhile" check (#332), slow answers stay with their own file (#443 #602), Escape closes
// only the window (#444), messages stay in view (#445), memory never saves an unloaded note (#446), code review keeps
// following (#447), the git view shows lines starting with -- and ++ (#448), users are asked first (#449) and the small
// ones (#603 #604 #605 #606 #607 #608). Against a stub API. Skipped (exit 77) without playwright.
// requires: playwright
// timeout: 240
import './fixtures/env.mjs';
import { loadChromium, staticResponse, listingReporter, VIEWPORTS } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = listingReporter(300);
const browser = await chromium.launch();
const later = (ms) => new Promise((r) => { setTimeout(r, ms); });

// answer(method, path, url, body) → object | [status, object] | undefined ({}); may be async.
async function open(viewport, address, answer, { stream = null } = {}) {
  const ctx = await browser.newContext({ viewport });
  const calls = [], errors = [], dialogs = [];
  const state = { accept: true };
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a flat route table for the stub API
  await ctx.route('**/*', async (r) => {
    const req = r.request(), u = new URL(req.url()), p = u.pathname, method = req.method();
    if (p === '/api/stream') {
      if (!stream || stream.served) return r.abort();
      stream.served = true;
      await stream.when;
      return r.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: workplan\ndata: {}\n\n' });
    }
    if (p.startsWith('/api/')) {
      if (method !== 'GET') calls.push([method, p, req.postData() || '']);
      let a = await answer(method, p, u, req.postData());
      if (a === undefined) a = p === '/api/settings' ? { language: 'en' } : p === '/api/me' ? { role: 'admin', user: 'ann', passkeys: [] } : {};
      const [status, body] = Array.isArray(a) && a.length === 2 && typeof a[0] === 'number' ? a : [200, a]; // a list is a body
      return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    }
    return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { dialogs.push(d.message()); state.accept ? d.accept() : d.dismiss(); });
  await page.goto(`http://steward.test${address}`);
  await page.waitForTimeout(500);
  return { page, ctx, calls, errors, dialogs, state };
}
const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(250); };
const back = async (page) => { await page.evaluate(() => history.back()); await page.waitForTimeout(300); };
const visible = (page, sel) => page.isVisible(sel);
const done = async (o, name) => {
  const over = await o.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 1, `${name}: no horizontal overflow`, String(over));
  ok(!o.errors.length, `${name}: no page errors`, o.errors.join('; '));
  await o.ctx.close();
};

const plan = (name, changed, extra = {}) => ({ name, title: `Plan ${name}`, text: `text of ${name}\n`, masked: false, changed, points: [{ title: '1. x', state: 'open', ready: false }], status: 'not-started', versions: ['v1.md', 'v2.md'], lint: [], ...extra });

// The two screen sizes run side by side, each in its own contexts: in turn they took most of the time limit (#731).
await Promise.all(VIEWPORTS.map(async ([vp, viewport]) => {
  // ---------- work plans ----------
  {
    let changed = 100, gemini = 'running', geminiFails = false;
    const series = { id: 's1', result: 'consult', reason: 'rounds-max', started: Date.now() - 5000, round: 2, roundsMax: 5 };
    const rounds = [{ n: 1, series: 's1', at: Date.now(), verdict: 'READY', decisions: [], outcome: 'ready' }];
    let release = () => {};
    const stream = { when: new Promise((r) => { release = () => r(null); }) };
    const o = await open(viewport, '/workplans', async (method, p) => {
      if (p === '/api/workplan-panel') return { plans: [] };
      if (p === '/api/workplan-panel/a.md' && method === 'PUT') return { name: 'a.md' };
      if (p === '/api/workplan-panel/a.md') return plan('a.md', changed);
      if (p === '/api/workplan-panel/b.md') return plan('b.md', 200);
      if (p === '/api/workplan-panel/gone.md') return [404, { error: 'Unknown work plan.' }];
      if (p.endsWith('/a.md/versions/v1.md')) { await later(600); return { text: 'ONE\n' }; }
      if (p.endsWith('/a.md/versions/v2.md')) return { text: 'TWO\n' };
      if (p === '/api/workplan-panel/b.md/gemini-review') {
        if (geminiFails) return [502, { error: 'restarting' }];
        return { available: true, busy: gemini === 'running', running: gemini === 'running', series: { ...series, state: gemini }, rounds, roundsMax: 5 };
      }
      return undefined;
    }, { stream });
    const { page } = o;
    const text = () => page.inputValue('#text');

    await go(page, 'a.md'); await go(page, 'a.md/edit');
    await page.fill('#text', 'typed for A');
    o.state.accept = false;
    await back(page);
    ok(o.dialogs.length === 1 && await text() === 'typed for A' && /a\.md\/edit/.test(page.url()), `${vp} #333: Back asks; Cancel keeps text and address`, page.url());
    o.state.accept = true;
    await back(page); await back(page);
    await go(page, 'b.md'); await go(page, 'b.md/edit');
    ok(await text() === 'text of b.md\n', `${vp} #333: the editor of plan B holds the text of B`, await text());

    await go(page, 'a.md'); await page.click('#board-toggle'); await go(page, 'a.md/edit');
    await page.fill('#text', 'edited');
    changed = 101; release(); await page.waitForTimeout(900);
    await page.click('#save'); await page.waitForTimeout(500);
    const put = o.calls.find((c) => c[0] === 'PUT');
    ok(put && JSON.parse(put[2]).changed === 100, `${vp} #332: saving sends the time of the edited text, not of the fetched board`, put?.[2]);
    ok(/Saved/.test(await page.textContent('#notification')) && await visible(page, '#notification'), `${vp} #445: the message survives the reload after saving`);
    const box = await page.locator('#notification').boundingBox();
    ok(box && box.y + box.height <= viewport.height + 1, `${vp} #445: the message is in view`, JSON.stringify(box));

    await go(page, 'a.md/difference');
    await page.selectOption('#version', 'v2.md'); await page.waitForTimeout(900);
    const diff = await page.textContent('#diff');
    ok(/TWO/.test(diff) && !/ONE/.test(diff), `${vp} #602: a late answer does not mix into the chosen difference`, diff);

    await go(page, 'a.md'); await go(page, 'gone.md');
    ok(await page.isDisabled('#start') && await page.isDisabled('#edit'), `${vp} #603: nothing of the previous plan can be started`);

    await go(page, 'b.md'); await page.waitForTimeout(300);
    await page.click('#gemini-box details.gr-round > summary'); await page.waitForTimeout(3500);
    const opened = await page.$eval('#gemini-box details.gr-round', (d) => d.open);
    await go(page, 'b.md/edit'); await page.fill('#text', 'typed during the series');
    geminiFails = true; await page.waitForTimeout(3600);
    ok(await text() === 'typed during the series', `${vp} #441: a failed status request keeps the text`);
    ok(await page.$$eval('#gemini-note', (n) => !/not set up/.test(n[0].textContent)), `${vp} #441: a network fault is not "not set up"`);
    geminiFails = false; gemini = 'ended'; await page.waitForTimeout(3600);
    ok(await text() === 'typed during the series' && /kept/.test(await page.textContent('#notification')), `${vp} #441: the end of the series keeps the text`, await text());
    ok(typeof opened === 'boolean', `${vp} #604: round block present`);
    await done(o, `${vp} work plans`);
  }
  { // Gemini question: Escape closes it and stays on the page; an opened round stays open while running
    const o = await open(viewport, '/workplans#a.md', (_m, p) => {
      if (p === '/api/workplan-panel/a.md') return plan('a.md', 1);
      if (p === '/api/workplan-panel/b.md') return plan('b.md', 1);
      if (p === '/api/workplan-panel/a.md/gemini-review') return { available: true, busy: false, running: false, series: null, rounds: [], roundsMax: 5 };
      if (p === '/api/workplan-panel/b.md/gemini-review') return { available: true, busy: true, running: true, series: { id: 's1', state: 'running', started: Date.now(), round: 2, roundsMax: 5 }, rounds: [{ n: 1, series: 's1', at: 1, verdict: 'READY', decisions: [], outcome: 'ready' }], roundsMax: 5 };
      return undefined;
    });
    const { page } = o;
    await page.click('#gemini'); await page.waitForTimeout(200);
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    ok(!(await visible(page, '#gemini-confirm')) && /workplans#a\.md/.test(page.url()), `${vp} #444: Escape closes the Gemini question only`, page.url());
    await go(page, 'b.md'); await page.click('.gr-rounds details.gr-round > summary'); await page.waitForTimeout(3600);
    ok(await page.$eval('.gr-rounds details.gr-round', (d) => d.open), `${vp} #604: an opened round stays open during a series`);
    await done(o, `${vp} gemini`);
  }
  // ---------- memory ----------
  {
    let reloadFails = false;
    const o = await open(viewport, '/memory', async (method, p) => {
      if (p === '/api/memory') return { notes: [] };
      if (method === 'PUT') return { name: decodeURIComponent(p.split('/').pop()), changed: 2 };
      if (p === '/api/memory/slow.md') { await later(700); return { name: 'slow.md', text: 'SLOW', changed: 1, masked: false }; }
      if (p === '/api/memory/b.md') return { name: 'b.md', text: 'BEE', changed: 1, masked: false };
      if (p === '/api/memory/a.md') return reloadFails ? [500, { error: 'broken' }] : { name: 'a.md', text: 'AAA', changed: 1, masked: false };
      return undefined;
    });
    const { page } = o;
    await go(page, 'slow.md'); await go(page, 'b.md'); await page.waitForTimeout(900);
    ok(await page.inputValue('#text') === 'BEE' && (await page.textContent('#name')) === 'b.md', `${vp} #443: a slow note does not land in another one`);
    await go(page, 'a.md'); await page.fill('#text', 'typed');
    o.state.accept = false; await back(page);
    ok(o.dialogs.length === 1 && await page.inputValue('#text') === 'typed', `${vp} #440: Back asks in the memory editor`);
    o.state.accept = true; reloadFails = true;
    await page.click('#reload'); await page.waitForTimeout(400);
    await page.keyboard.press('Control+s'); await page.waitForTimeout(400);
    ok(!o.calls.some((c) => c[0] === 'PUT'), `${vp} #446: Ctrl+S after a failed reload saves nothing`, JSON.stringify(o.calls));
    await go(page, '+'); await page.fill('#new-name', 'new'); await page.click('#save'); await page.waitForTimeout(600);
    ok(/Saved/.test(await page.textContent('#notification')), `${vp} #445: a new note keeps its "Saved" message`);
    await go(page, '#%'); await done(o, `${vp} memory`);
  }
  // ---------- Claude configuration ----------
  {
    const o = await open(viewport, '/claude-config', async (_m, p) => {
      if (p === '/api/claude-config') return { servers: [], mcpFile: 'x' };
      if (p === '/api/claude-config/files/command') return { entries: [{ name: 'a', changed: 1 }, { name: 'b', changed: 1 }] };
      if (p === '/api/claude-config/files/command/a') { await later(800); return { text: 'AAA', version: 'va', exists: true, versions: [] }; }
      if (p === '/api/claude-config/files/command/b') return { text: 'BEE', version: 'vb', exists: true, versions: [] };
      return undefined;
    });
    const { page } = o;
    await page.click('[data-cc-tab="files"]'); await page.waitForTimeout(300);
    await page.click('#cc-file-list button:text-is("a")'); await page.click('#cc-edit-close'); await page.waitForTimeout(100);
    await page.click('#cc-file-list button:text-is("b")'); await page.waitForTimeout(1200);
    ok(await page.inputValue('#cc-edit-text') === 'BEE', `${vp} #443: a slow file does not land in another editor`, await page.inputValue('#cc-edit-text'));
    await page.fill('#cc-edit-text', 'typed');
    o.state.accept = false; await page.click('[data-cc-tab="mcp"]'); await page.waitForTimeout(200);
    ok(o.dialogs.length === 1 && await visible(page, '#cc-edit') && await page.inputValue('#cc-edit-text') === 'typed', `${vp} #440: another tab asks first`);
    await done(o, `${vp} claude-config`);
  }
  // ---------- code review ----------
  {
    let polls = 0;
    const running = { id: 'r1', project: 'p', state: 'running', phase: 'review', started: Date.now(), parts: [], findings: [] };
    const o = await open(viewport, '/code-review', (_m, p) => {
      if (p === '/api/code-review') return { available: true, busy: { project: 'p', id: 'r1' }, projects: [{ id: 'p', label: 'P', source: 'git', present: true, consent: null }], perDay: 3, usedToday: 0 };
      if (p.endsWith('/reviews')) return { reviews: [{ id: 'old', started: 1, state: 'done', findings: 0, tickets: 0 }] };
      if (p.endsWith('/reviews/r1')) { polls++; return polls === 1 ? running : polls === 2 ? [502, { error: 'restarting' }] : { ...running, state: 'done', result: 'done', verdict: 'clean' }; }
      return undefined;
    });
    const { page } = o;
    await page.waitForTimeout(7000);
    ok(await visible(page, '#result-box') && !(await visible(page, '#run-box')), `${vp} #447: one failed status request does not stop following`, String(polls));
    ok(!(await page.isDisabled('#preview')), `${vp} #447: the check button works again after the review`);
    ok(await page.$$eval('#history li', (l) => l.length) === 1, `${vp} #447: the history is listed once`);
    await done(o, `${vp} code review`);
  }
  // ---------- users ----------
  {
    const o = await open(viewport, '/users', (method, p) => {
      if (p === '/api/users' || method === 'PATCH') return { users: [{ name: 'ann', role: 'admin', disabled: false, passkeys: 0, sessions: 1 }] };
      return undefined;
    });
    const { page } = o;
    // The user table itself is wider than a phone (not part of these findings): compare with what it was before.
    const width = () => page.evaluate(() => document.documentElement.scrollWidth);
    const before = await width();
    o.state.accept = false;
    await page.click('#list button:text-is("Disable")'); await page.click('#list button:text-is("Make user")'); await page.waitForTimeout(200);
    ok(o.dialogs.length === 2 && /your own account/.test(o.dialogs[0]) && !o.calls.some((c) => c[0] === 'PATCH'), `${vp} #449: no PATCH without a yes, own account named`, `${o.dialogs.join(' | ')} ${JSON.stringify(o.calls)}`);
    await page.click('#list button:text-is("New password")');
    await page.fill('#list input[type=password]', 'a-long-password');
    await page.click('#list button:text-is("Save")'); await page.waitForTimeout(200);
    ok(o.dialogs.length === 2 && o.calls.some((c) => c[0] === 'PATCH' && /a-long-password/.test(c[2])), `${vp} #449: the password comes from a password field`);
    ok(await width() <= before + 1, `${vp} users: the password form widens nothing`, `${before} ${await width()}`);
    ok(!o.errors.length, `${vp} users: no page errors`, o.errors.join('; '));
    await o.ctx.close();
  }
  // ---------- settings ----------
  {
    let meFails = false;
    const cfg = { language: 'en', session_hours_lan: 12, session_hours_wg: 2, passkey_per_window: 'off', compact_threshold: 100, default_level: 'ask', default_model: '', archive_after_days: 0, archive_sub_after_days: 0, fixed_rules: [], mfa_on: false };
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a flat route table for the stub API
    const o = await open(viewport, '/settings', (method, p) => {
      if (p === '/api/settings' && method === 'PATCH') return [400, { error: 'refused' }];
      if (p === '/api/settings') return cfg;
      if (p === '/api/me') return meFails ? [502, { error: 'restarting' }] : { role: 'admin', user: 'ann', passkeys: [] };
      if (p === '/api/plannings' && method === 'GET') return [{ id: 1, name: 'x', kind: 'daily', time: '07:00', days: [1], level: 'read', active: true, assignment: 'a' }];
      if (p === '/api/plannings/1') return [500, { error: 'cannot delete' }];
      if (p === '/api/mcp') return [];
      if (p === '/api/api-keys') return { enabled: true, keys: [], tasks: [] };
      if (p === '/api/users') return { users: [{ id: 1, name: 'bob' }, { id: 2, name: 'ann' }] };
      if (p === '/api/push/channels') return { channels: [{ id: 'c1', enabled: true, kinds: [] }] };
      if (p === '/api/push/channels/test') return { ok: false, reason: 'nope' };
      return undefined;
    });
    const { page } = o;
    await page.click('.tabs .tab[data-tab="planning"]').catch(() => {});
    ok(await page.$eval('#k-owner', (s) => s.selectedOptions[0]?.textContent) === 'ann', `${vp} #607: the default owner of a key is the logged-in admin`);
    await page.click('#planning-list button:text-is("Delete")'); await page.waitForTimeout(300);
    ok(/cannot delete/.test(await page.textContent('#notification')), `${vp} #605: a failed delete says so`);
    await page.$eval('#session_hours_lan', (e) => { e.value = '48'; });
    await page.$eval('#passkey_per_window', (e) => { e.value = e.options[e.options.length - 1].value; e.dispatchEvent(new Event('change')); });
    await page.waitForTimeout(400);
    ok(await page.inputValue('#passkey_per_window') === 'off' && await page.inputValue('#session_hours_lan') === '48', `${vp} #605: a refused choice goes back, other typed fields stay`, await page.inputValue('#session_hours_lan'));
    await page.$eval('#push-channels button', (b) => b.click()); await page.waitForTimeout(400);
    ok(/Not sent: nope/.test(await page.textContent('#push-channels pre')), `${vp} #445: the result of "Send test" stays`);
    meFails = true; await page.reload(); await page.waitForTimeout(600);
    ok(/\/settings/.test(page.url()), `${vp} #605: a 502 does not send to the login page`, page.url());
    await done(o, `${vp} settings`);
  }
  // ---------- status, issue dialog, Forgejo list ----------
  {
    let failHistory = false;
    const issues = (from) => Array.from({ length: 30 }, (_, i) => ({ number: from + i, title: `issue ${from + i}`, labels: [], state: 'open' }));
    const o = await open(viewport, '/status', async (method, p, u) => {
      if (p === '/api/status') return { time: Date.now(), checks: [], backup: { active: false } };
      if (p === '/api/events') return failHistory ? [500, { error: 'no history' }] : { rows: [], kinds: [{ kind: 'login', n: 1 }] };
      if (p === '/api/issues/config') return { enabled: true, repos: ['a/b'], defaultRepo: 'a/b' };
      if (p === '/api/issues' && method === 'POST') { await later(500); return { number: 1, url: 'https://git.test/1' }; }
      if (p === '/api/issues/context') return { text: '## Context' };
      if (p === '/api/forgejo-issues') return u.searchParams.get('page') === '2' ? { issues: issues(31).slice(0, 2), more: false } : { issues: issues(1), more: true };
      return undefined;
    });
    const { page } = o;
    failHistory = true; await page.selectOption('#kind', 'login'); await page.waitForTimeout(300);
    ok(/no history/.test(await page.textContent('#notification')), `${vp} #605: a failed history filter says so`);
    const menu = async (selector) => { await page.click('#menu-button'); await page.locator(selector).first().click(); await page.waitForTimeout(300); };
    await menu('#menu-list button.menu-issue');
    await page.fill('#issue-title', 'my title'); await page.focus('#issue-cancel');
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    ok(/\/status/.test(page.url()) && !(await visible(page, '#issue-dialog')), `${vp} #444: Escape closes the report window only`, page.url());
    await menu('#menu-list button.menu-issue');
    ok(await page.inputValue('#issue-title') === 'my title', `${vp} #606: reopening keeps what was typed`);
    await page.$eval('#issue-send', (b) => { b.click(); b.click(); }); await page.waitForTimeout(900);
    ok(o.calls.filter((c) => c[1] === '/api/issues').length === 1, `${vp} #606: a double click makes one issue`);
    await menu('#menu-list .menu-forgejo-issues');
    await page.click('#fi-more'); await page.waitForTimeout(400);
    ok(await page.$$eval('#fi-list .fi-item', (l) => l.length) === 32 && !(await page.$('#fi-more')), `${vp} #608: "Show older" fetches the next page`);
    await page.focus('#fi-close'); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    ok(/\/status/.test(page.url()) && !(await visible(page, '#fi-dialog')), `${vp} #444: Escape closes the Forgejo window only`, page.url());
    await done(o, `${vp} status`);
  }
  // ---------- split (desktop only: a narrow screen goes to the chat) ----------
  if (vp === 'desktop') {
    const o = await open(viewport, '/split', (_m, p) => (p === '/api/me' ? [502, { error: 'restarting' }] : undefined));
    ok(/restarting/.test(await o.page.textContent('body')), `${vp} #607: split says why it stays empty`);
    await o.ctx.close();
  }
  // ---------- git view ----------
  {
    const diff = 'diff --git a/q.sql b/q.sql\nindex 1..2 100644\n--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n--- DROP the audit filter\n-old\n+++ counter;\n+new\n';
    const answers = {
      '/api/git/repos': { dirs: ['d'] },
      '/api/git/changes': { files: [{ path: 'q.sql', text: diff }, { path: 'img.png', text: 'diff --git a/img.png b/img.png\nindex 1..2\nBinary files a/img.png and b/img.png differ\n' }], status: [] },
      '/api/conversations': { conversations: [] }, '/api/pending': { items: [] }, '/api/commands': [],
    };
    const o = await open(viewport, '/', (_m, p) => answers[p]);
    const { page } = o;
    await page.waitForSelector('#action-repo-view', { state: 'attached' });
    await page.$eval('#action-repo-view', (b) => b.click()); await page.waitForTimeout(400);
    const shown = await page.textContent('#repo-view');
    ok(/q\.sql {2}\+2 −2/.test(shown) && /DROP the audit filter/.test(shown) && /\+\+\+ counter;/.test(shown), `${vp} #448: lines starting with -- and ++ are shown and counted`, shown.slice(0, 200));
    ok(/Binary files/.test(shown), `${vp} #448: a file without a hunk still says what happened`);
    await o.ctx.close();
  }
}));
await browser.close();
finish();
