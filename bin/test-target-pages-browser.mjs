#!/usr/bin/env node
// Browser test: typed text and actions stay with the plan, task or repository they belong to on the other pages
// (#709 #711 #712 #713 #854).
// Against a stub API, desktop and phone. Skipped (exit 77) without playwright.
// requires: playwright
import './fixtures/env.mjs';
import { VIEWPORTS } from './fixtures/browser.mjs';
import { setup } from './fixtures/place-stub.mjs';

const { ok, open, done, later, posts, finish } = await setup();

for (const [vp, viewport] of VIEWPORTS) {
  // ---------- the other pages ----------
  { // #709: the editor of the Claude configuration and the board
    let restored = 0;
    const o = await open(viewport, '/claude-config', (_m, p) => {
      if (p === '/api/claude-config') return { servers: [], mcpFile: 'x' };
      if (p === '/api/claude-config/files/command') return { entries: [{ name: 'a', changed: 1 }] };
      if (p === '/api/claude-config/files/command/a') return { text: 'AAA', version: 'va', exists: true, versions: [{ id: 'v1', time: 1 }] };
      if (p.endsWith('/restore')) restored++;
      return undefined;
    });
    const { page } = o;
    await page.click('[data-cc-tab="files"]'); await page.click('#cc-file-list button:text-is("a")'); await page.fill('#cc-edit-text', 'typed');
    o.state.accept = false; await page.click('#cc-edit-restore'); await page.waitForTimeout(200);
    ok(o.dialogs.length === 1 && !restored && await page.inputValue('#cc-edit-text') === 'typed', `${vp} #709: restore asks before dropping typed text`, o.dialogs.join(' | '));
    await done(o, `${vp} claude-config`);
  }
  { // #709: a scheduled task
    const task = (id) => ({ id, name: `task ${id}`, assignment: `do ${id}`, kind: 'daily', time: '07:00', hours: 24, days: [1], level: 'read', active: 1 });
    const lists = ['/api/mcp', '/api/api-keys', '/api/sessions', '/api/passkeys'];
    const o = await open(viewport, '/settings#planning', (_m, p) => (p === '/api/plannings' ? [200, [task(1), task(2)]] : lists.includes(p) ? [200, []] : undefined));
    const { page } = o;
    const edit = (n) => page.locator('button:text-is("Edit")').nth(n).click();
    await edit(0); await page.fill('#p-assignment', 'typed');
    o.state.accept = false; await edit(1); await page.waitForTimeout(100);
    await page.selectOption('#p-template', 'health'); await page.waitForTimeout(100);
    ok(o.dialogs.length === 2 && await page.inputValue('#p-assignment') === 'typed', `${vp} #709: another task and a template ask first`, String(o.dialogs.length));
    o.state.accept = true; await edit(1);
    ok(await page.inputValue('#p-assignment') === 'do 2', `${vp} #709: after yes the other task is shown`);
    await done(o, `${vp} scheduled task`);
  }
  { // #709 #713 #854: work plans
    let ready = false, hold = 0;
    const plan = (name) => ({ name, title: `Plan ${name}`, text: `text of ${name}\n`, masked: false, changed: 1, status: 'not-started', versions: [],
      points: [{ title: '1. x', state: ready && name === 'a.md' ? 'done' : 'open', ready: ready && name === 'a.md' }] });
    const o = await open(viewport, '/workplans#a.md', async (method, p) => {
      if (p === '/api/workplan-panel') return { plans: [] };
      if (method === 'PUT') { await later(600); return { name: 'a.md', changed: 2 }; }
      if (p === '/api/workplan-panel/a.md') { await later(hold); return plan('a.md'); }
      if (p === '/api/workplan-panel/b.md') return plan('b.md');
      if (p.endsWith('/gemini-review')) return { available: true, busy: false, running: false, series: null, rounds: [], roundsMax: 5 };
      return undefined;
    });
    const { page } = o;
    const go = async (h) => { await page.evaluate((x) => { location.hash = x; }, h); await page.waitForTimeout(300); };
    await page.click('#gemini'); await page.waitForTimeout(200);
    ok(/a\.md/.test(await page.textContent('#gemini-confirm-text')), `${vp} #854: the question names its plan`);
    await go('b.md');
    ok(!(await page.isVisible('#gemini-confirm')), `${vp} #854: and closes with another plan`);
    await go('a.md'); ready = true; await page.click('#board-toggle'); await page.waitForTimeout(400);
    ok(/1 of 1/.test(await page.textContent('#info')) && await page.isDisabled('#start'), `${vp} #713: a board refresh updates head and Start`, await page.textContent('#info'));
    ready = false; await page.click('#board-toggle'); await page.click('#board-toggle'); await page.waitForTimeout(300);
    hold = 900; await page.click('#board-toggle'); await page.click('#board-toggle'); await go('b.md'); await page.waitForTimeout(1200);
    ok((await page.textContent('#title')) === 'Plan b.md' && /b\.md/.test(await page.textContent('#info')), `${vp} #713: a late board of A does not land under B`);
    hold = 0; await go('a.md'); await go('a.md/edit');
    await page.fill('#text', 'one'); await page.click('#save'); await page.type('#text', ' two'); await page.waitForTimeout(1000);
    ok(await page.inputValue('#text') === 'one two' && /a\.md\/edit/.test(page.url()), `${vp} #709: typing on while saving keeps the text and the editor`, await page.inputValue('#text'));
    await done(o, `${vp} work plans`);
  }
  { // #711 #712: the issue dialog and the Forgejo panel
    const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body data-role="admin"><div id="menu"><span class="menu-language"></span></div></body></html>`;
    const o = await open(viewport, '/memory', async (_method, p, _body, u) => {
      if (p === '/api/issues/config') return { enabled: true, repos: ['p/one', 'p/two'], defaultRepo: 'p/one' };
      if (p === '/api/memory') return { notes: [] };
      if (p === '/api/forgejo-issues') return { issues: [{ number: 5, title: 't', state: 'open', labels: [] }] };
      if (p === '/api/forgejo-issues/5') { if (u.searchParams.get('repo') === 'p/one') await later(700); return { issue: { number: 5, title: `of ${u.searchParams.get('repo')}`, state: 'open', labels: [], body: 'b', comments: [], url: 'http://x.test/' } }; }
      return undefined;
    });
    const { page } = o;
    await page.evaluate(async (html) => {
      document.body.innerHTML = html;
      const m = await import(`${'/static/js/'}issue.js`); /** @type {any} */ (window).__issue = m;
      await m.addMenuButtons(document.getElementById('menu'));
    }, PAGE.replace(/^.*<body[^>]*>|<\/body>.*$/g, ''));
    await page.evaluate(() => { document.body.dataset.role = 'admin'; return /** @type {any} */ (window).__issue.openIssue({ type: 'bug' }); });
    const repo = page.locator('.issue-dialog:not(.hidden) select').nth(1);
    await repo.selectOption('p/two'); await page.locator('.issue-dialog:not(.hidden) input[type="text"], .issue-dialog:not(.hidden) input:not([type])').first().fill('my title');
    await page.keyboard.press('Escape');
    await page.evaluate(() => /** @type {any} */ (window).__issue.openIssue({ type: 'bug' }));
    ok(await repo.inputValue() === 'p/two', `${vp} #711: the chosen repository is still there after reopening`, await repo.inputValue());
    await page.keyboard.press('Escape');
    await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.menu-forgejo-issues')).click()); await page.waitForTimeout(300);
    await page.click('.fi-item'); await page.selectOption('#fi-repo', 'p/two'); await page.waitForTimeout(1100);
    ok(!(await page.isVisible('#fi-detail')), `${vp} #712: a late issue of the other repository is not shown`);
    await page.click('.fi-item'); await page.waitForTimeout(400);
    await page.evaluate(() => { /** @type {HTMLSelectElement} */ (document.getElementById('fi-repo')).value = 'p/one'; }); // the list of choices moved on
    await page.click('#fi-shut'); await page.waitForTimeout(300);
    const shut = posts(o, /\/close$/)[0];
    ok(shut && JSON.parse(shut[2]).repo === 'p/two', `${vp} #712: close goes to the repository of the shown issue`, shut?.[2]);
    await done(o, `${vp} issues`);
  }
}
await finish();
