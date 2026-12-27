#!/usr/bin/env node
// Browser test of the turn structure (#138-#141): one folding work block per turn (failed calls outside the fold, answer
// outside, text in the DOM), the "Collapse turns" preference, the turn footer, the thinking title and the subagent block;
// desktop and phone, reload and live stream.
// requires: playwright
import './fixtures/env.mjs';
import fs from 'node:fs';
import { launch, VIEWPORTS, ok, finish, now, act, res, api, context, open } from './fixtures/turn-view.mjs';
import { shotPath } from './fixtures/browser.mjs';

const done = [
  { id: 'u1', role: 'user', text: 'check things', time: now - 60000 },
  { id: 'th1', role: 'thinking', text: '**Planning the check**\nfirst look at the files', time: now - 55000, details: { durationMs: 14000 } },
  act('a1', 'T1', 'Read', { file_path: '/opt/x/app.js' }, 'Read app.js', 50000), res('r1', 'T1', '     1→const a = 1;', 49900),
  act('a2', 'T2', 'Bash', { command: 'ls /nonexistent' }, 'Failing ls', 40000), res('r2', 'T2', 'ls: cannot access /nonexistent', 39000, true),
  act('a3', 'T3', 'Agent', { description: 'sub' }, 'Ask a helper', 30000), res('r3', 'T3', 'helper finished', 20000),
  { id: 's1', role: 'subagent', text: 'subagent chatter needle', time: now - 25000 },
  { id: 'as1', role: 'assistant', text: 'All done', time: now - 18000, details: { uuid: 'x', turn: { durationMs: 18000, outTokens: 1200, cost: 0.03 } } },
  { id: 'u2', role: 'user', text: 'older question', time: now - 17000 },
  { id: 'as2', role: 'assistant', text: 'old answer without new fields', time: now - 16000, details: { uuid: 'y' } },
];
const running = [
  { id: 'u9', role: 'user', text: 'run', time: now - 31000 },
  act('b1', 'T1', 'Read', { file_path: '/opt/x/app.js' }, 'Read app.js', 30000), res('c1', 'T1', 'x', 29900),
  act('b2', 'T2', 'Agent', { description: 'disk A' }, 'Agent disk A', 20000),
  { id: 'th9', role: 'thinking', text: '**Waiting for helpers**\nhmm', time: now - 5000 },
];
const tasks = [
  { id: 'k1', caption: 'disk A', kind: 'local_agent', agent: 'Explore', status: 'busy', start: now - 19000, lastTool: 'Bash', actions: 2, tokens: 1500 },
  { id: 'k2', caption: 'disk B', kind: 'local_agent', agent: 'Explore', status: 'busy', start: now - 19000, lastTool: 'Read' },
  { id: 'k3', caption: 'disk C', kind: 'local_agent', agent: 'Explore', status: 'done', start: now - 19000, end: now - 5000 },
  { id: 'k4', caption: 'tail', kind: 'local_bash', status: 'busy', start: now - 19000 },
];
const MODULES = 'http://stub.test/static/js/';
const height = (loc) => loc.evaluate((e) => Math.round(e.getBoundingClientRect().height));

const browser = await launch();
for (const [name, viewport] of VIEWPORTS) {
  // ---- a finished chat after a reload
  {
    const ctx = await context(browser, api(done), viewport);
    const { page, errors } = await open(ctx);
    const q = (s) => page.locator(`#messages ${s}`);
    ok(errors.length === 0, `${name}: no script or console errors`, errors.join(' | ').slice(0, 200));
    ok(await q('.work').count() === 1, `${name}: one work block for the turn (the old turn without work has none)`, String(await q('.work').count()));
    ok(await q('.work-fold').evaluate((e) => !e.hasAttribute('open')), `${name}: a finished turn is folded after reload`);
    const head = await q('.work-head').textContent();
    ok(/^▸Worked for/.test(head) && head.includes('1 read') && head.includes('1 command') && head.includes('1 subagent') && head.includes('1 failed'), `${name}: header counts the calls and the failure`, head);
    ok(await q('.work-fail').isVisible() && (await q('.work-fail').textContent()).includes('Failing ls'), `${name}: the failed call stays visible outside the fold`);
    ok(await q('.message.assistant[data-id="as1"]').isVisible() && await q('.message.assistant[data-id="as1"]').evaluate((e) => !e.closest('.work')), `${name}: the answer is visible and outside the block`);
    ok(!(await q('.message.action[data-id="a1"]').isVisible()), `${name}: the rows are hidden while folded`);
    ok((await q('.work-body').evaluate((e) => e.textContent)).includes('subagent chatter needle'), `${name}: folded text is in the DOM (searchable)`);
    ok((await q('.message.thinking .think-title').textContent()) + (await q('.message.thinking .think-dur').textContent()) === '💭 Planning the check · thought for 14 s', `${name}: thinking row has title and duration`);
    ok((await q('.message.assistant[data-id="as1"] .turn-foot').textContent()) === '18 s · 1.2k out · $0.03', `${name}: turn footer under the answer`);
    ok(await q('.message.assistant[data-id="as2"] .turn-foot').count() === 0, `${name}: an old answer without the new fields shows no footer`);
    if (name === 'phone') {
      ok(await height(q('.work-head')) >= 44 && await height(q('.work-fail')) >= 44, `${name}: block header and failed entry are at least 44 px high`);
      ok((await q('.turn-foot').first().evaluate((e) => getComputedStyle(e).display)) === 'block', `${name}: the footer has its own line`);
    }
    await q('.work-head').click();
    ok(await q('.work-fold').evaluate((e) => e.hasAttribute('open')) && !(await q('.work-fail').isVisible()), `${name}: clicking expands the block and hides the duplicate failed entry`);
    ok(JSON.stringify(await q('.work-body').evaluate((e) => [...e.children].map((c) => c.dataset.id))) === '["th1","a1","a2","a3","s1"]', `${name}: expanded steps are in order, results inside their rows`, await q('.work-body').evaluate((e) => [...e.children].map((c) => c.dataset.id).join()));
    await page.reload();
    await page.waitForSelector('#messages .work', { timeout: 5000 }).catch(() => {});
    ok(await page.locator('#messages .work-fold').evaluate((e) => e.hasAttribute('open')), `${name}: the reader's choice survives a reload`);
    // the command of the registry folds everything, a jump reveals a row inside a fold
    const toggled = await page.evaluate(async (base) => {
      const m = await import(base + 'commands.js');
      const c = m.list('chat').find((x) => x.id === 'chat.turns-toggle');
      c.run();
      const shut = !document.querySelector('#messages .work-fold').hasAttribute('open');
      c.run();
      return { found: !!c, shut, openAgain: document.querySelector('#messages .work-fold').hasAttribute('open') };
    }, MODULES);
    ok(toggled.found && toggled.shut && toggled.openAgain, `${name}: "Collapse/expand all turns" is registered and flips all blocks`, JSON.stringify(toggled));
    const revealed = await page.evaluate(async (base) => {
      const f = document.querySelector('#messages .work-fold'); f.removeAttribute('open');
      const { reveal } = await import(base + 'chat-work.js');
      reveal(document.querySelector('#messages .message.action[data-id="a1"]'));
      return f.hasAttribute('open');
    }, MODULES);
    ok(revealed, `${name}: reveal() (jump to, search) opens the fold around a message`);
    await page.evaluate(() => { document.querySelector('#messages .work-fold').removeAttribute('open'); document.getElementById('messages').className = 'messages view-concise'; });
    ok(!(await page.locator('#messages .work').isVisible()), `${name}: the concise view hides the work block`);
    await page.evaluate(() => { document.getElementById('messages').className = 'messages view-normal'; });
    ok(await page.locator('#messages .work').isVisible(), `${name}: the normal view shows the block`);
    await page.screenshot({ path: shotPath(`turn-view-${name}.png`) });
    await ctx.close();
  }
  // ---- a running chat with subagents
  {
    const ctx = await context(browser, api(running, 'busy', tasks), viewport);
    const { page, errors } = await open(ctx);
    const q = (s) => page.locator(`#messages ${s}`);
    ok(errors.length === 0, `${name}: running: no errors`, errors.join(' | ').slice(0, 200));
    ok(await q('.work[data-live]').count() === 1, `${name}: a running turn has a live block`);
    ok((await q('.work-fold').evaluate((e) => e.hasAttribute('open'))) === (name === 'desktop'), `${name}: live block is ${name === 'desktop' ? 'open' : 'shut'}`);
    const title = await q('.work-title').textContent();
    ok(/^Working…/.test(title) && title.includes('Agent disk A'), `${name}: header says Working… and names the current tool`, title);
    const t1 = await q('.work-time').textContent();
    await page.waitForFunction((old) => document.querySelector('#messages .work-time').textContent !== old, t1, { timeout: 4000 }).catch(() => {});
    ok(/^\d+:\d\d$/.test(t1) && (await q('.work-time').textContent()) !== t1, `${name}: the counter ticks`, t1);
    ok((await q('.team-head').textContent()) === '🤖 2 working · 1 done' && await q('.team-row').count() === 3, `${name}: subagent block counts states, one row per subagent (no background command)`, await q('.team-head').textContent());
    ok(await q('.team-row').first().evaluate((e) => e.textContent.includes('Bash')), `${name}: a subagent row shows its last tool`);
    ok(await q('.work-body > .message.action[data-id="b2"] + .team').count() === 1, `${name}: the block sits right under the Agent action`);
    const anim = await q('.message.thinking .think-title').evaluate((e) => getComputedStyle(e).animationName);
    ok(anim === 'think-shine', `${name}: the newest thinking row of a live block shimmers`, anim);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    ok((await q('.message.thinking .think-title').evaluate((e) => getComputedStyle(e).animationName)) === 'none', `${name}: no shimmer under prefers-reduced-motion`);
    if (name === 'phone') ok(await height(q('.team-head')) >= 44 && await height(q('.team-row').first()) >= 44, `${name}: subagent block buttons are at least 44 px high`);
    else {
      await q('.team-row').first().click();
      ok(await page.locator('#task-panel').evaluate((e) => !e.classList.contains('hidden')) && await page.locator('#tasks-content .task[data-task="k1"].found').count() === 1, `${name}: a row opens the task panel at that task`);
    }
    if (name === 'desktop') {
      const win = await q('.work-body').evaluate(async (body) => {
        const before = body.parentElement.closest('.work').nextElementSibling?.getBoundingClientRect().top ?? null;
        for (let i = 0; i < 60; i++) { const p = document.createElement('p'); p.textContent = `filler line ${i}`; body.append(p); }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const capped = body.clientHeight, lineH = parseFloat(getComputedStyle(body).fontSize) * 1.5;
        const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 2;
        body.scrollTop = 0; body.dispatchEvent(new Event('scroll'));
        const p = document.createElement('p'); p.textContent = 'one more'; body.append(p);
        await new Promise((r) => requestAnimationFrame(r));
        const after = body.parentElement.closest('.work').nextElementSibling?.getBoundingClientRect().top ?? null;
        return { lines: capped / lineH, scrolls: body.scrollHeight > capped, atBottom, staysUp: body.scrollTop === 0, before, after };
      });
      ok(win.lines >= 9 && win.lines <= 16 && win.scrolls, `${name}: an open block is a ~10-15 line window that scrolls inside`, JSON.stringify(win));
      ok(win.atBottom, `${name}: a live block follows the newest text`);
      ok(win.staysUp, `${name}: a reader who scrolled up is not pulled down`);
      await page.locator('#task-panel').evaluate((e) => e.classList.add('hidden')); // the open task panel covers the right edge at this width
      const full = q('.work-head .work-full');
      await full.click();
      const grown = await q('.work-body').evaluate((b) => ({ fits: b.clientHeight >= b.scrollHeight - 1, open: b.closest('details').open }));
      ok(grown.fits && grown.open && (await full.getAttribute('aria-pressed')) === 'true', `${name}: the header button shows the whole block and keeps the fold open`, JSON.stringify(grown));
      await full.click();
      ok(await q('.work-body').evaluate((b) => b.scrollHeight > b.clientHeight && b.closest('details').open), `${name}: a second click goes back to the window`);
      await q('.work-fold').evaluate((f) => { f.open = false; });
      await full.click();
      ok(await q('.work-fold').evaluate((f) => f.open) && await q('.work').evaluate((s) => s.classList.contains('full')), `${name}: on a shut block the button opens it at full length`);
    }
    await page.screenshot({ path: shotPath(`turn-live-${name}.png`) });
    await ctx.close();
  }
  // ---- live over the stream: folds when the answer arrives, the footer comes with its own event
  {
    const turn = done.slice(0, 10).map((m) => (m.id === 'as1' ? { ...m, details: { uuid: 'x' } } : m)); // the answer first comes without stats
    const stream = [...turn.map((m) => ['message', { message: m }]), ['turn-stats', { id: 'as1', turn: { durationMs: 18000, outTokens: 1200, cost: 0.03 } }]];
    const ctx = await context(browser, api([]), viewport, { events: stream });
    const { page, errors } = await open(ctx);
    await page.waitForSelector('#messages .turn-foot', { timeout: 8000 }).catch(() => {});
    const q = (s) => page.locator(`#messages ${s}`);
    ok(errors.length === 0, `${name}: stream: no errors`, errors.join(' | ').slice(0, 200));
    ok(await q('.work').count() === 1 && await q('.message.action').count() === 3 && await q('.message.result').count() === 0, `${name}: stream: one block, three rows, replay adds nothing`);
    ok(await q('.work-fold').evaluate((e) => !e.hasAttribute('open')) && !(await q('.work').evaluate((e) => !!e.dataset.live)), `${name}: stream: the block folded when the answer came`);
    ok((await q('.message.assistant[data-id="as1"] .turn-foot').textContent()) === '18 s · 1.2k out · $0.03', `${name}: stream: the turn-stats event adds the footer`);
    await ctx.close();
  }
  // ---- "Collapse turns" off: the current flat view, with the new tool rows
  {
    const ctx = await context(browser, api(done), viewport, { collapse: '0' });
    const { page, errors } = await open(ctx);
    ok(errors.length === 0 && await page.locator('#messages .work').count() === 0 && await page.locator('#messages > .message.action').count() === 3, `${name}: Collapse turns off: no block, rows directly in the chat`, errors.join(' | ').slice(0, 200));
    ok(await page.locator('#messages > .message.action .tool-sum').first().isVisible(), `${name}: off: the new one-row tool rows still show`);
    await ctx.close();
  }
}
{
  // the setting changes in another document: this one draws the chat again
  const ctx = await context(browser, api(done), { width: 1000, height: 800 });
  const { page } = await open(ctx);
  const other = await ctx.newPage();
  await other.goto('http://stub.test/#g=c1');
  await other.evaluate(async (base) => { const m = await import(base + 'collapse-pref.js'); m.setCollapseTurns(false); }, MODULES);
  await page.waitForFunction(() => !document.querySelector('#messages .work') && document.querySelectorAll('#messages > .message.action').length === 3, null, { timeout: 5000 }).catch(() => {});
  ok(await page.locator('#messages .work').count() === 0 && await page.locator('#messages > .message.action').count() === 3, 'setting: switching "Collapse turns" off elsewhere redraws the open chat');
  ok(/id="collapse-turns"/.test(fs.readFileSync(new URL('../public/settings.html', import.meta.url), 'utf8')), 'setting: the switch is on the settings page');
  await ctx.close();
}
await browser.close();
finish();
