#!/usr/bin/env node
// Browser test of the usage and work plan views at 360 and 1000 px: limit meters with the pace tick (chat usage block, phone
// short line, status page), the to-do ring on the tasks button, the step bar of a work plan and the live board, which moves
// a card from Busy to Done when the event stream reports a change, without a reload.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import fs from 'node:fs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';
import { parallelPlan } from './fixtures/plan-parallel.mjs';

const chromium = await loadChromium();
const { ok: report, finish } = reporter();
const failed = [];
const ok = (c, name, extra = '') => { if (!c) failed.push(`${name} — ${extra}`); report(c, name, extra); };
const now = Date.now();
const H = 3_600_000;
const WORKPLAN = '/static/js/chat-workplan.js'; // the page's module URL: it exists in the page, not on this disk
const listRow = { id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 };
const todos = [['a', 'completed'], ['b', 'completed'], ['c', 'in_progress'], ['d', 'pending'], ['e', 'pending']].map(([content, status]) => ({ content, status }));
const wp = { name: 'plan-par', current: '2, 3', total: 4, sub: 'sub-2', active: [{ point: 2, sub: 'sub-2' }, { point: 3, sub: 'sub-3' }], status: 'running', ready: 1, done: [1], failed: [] };
const chatApi = {
  '/api/conversations': { conversations: [listRow], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, workplan: wp, tasks: [], todos, status: 'done', activity: '', queue: [], permissions: [], messages: [{ id: 'm1', role: 'user', text: 'Hello stub', time: now - 1000 }] },
  '/api/settings': { language: 'en', fixed_rules: [], site: { targets: [] } },
  // 70% used with half of the 5 hours passed = ahead of pace; the week at 10% with 1 of 7 days passed = fine
  '/api/usage': { limits: { unifiedWindows: { five_hour: { utilization: 0.7, resetsAt: Math.round((now + 2.5 * H) / 1000) }, seven_day: { utilization: 0.1, resetsAt: Math.round((now + 6 * 24 * H) / 1000) } } } },
  '/api/commands': [], '/api/search': { conversations: [], messages: [] },
};
fs.mkdirSync('shots', { recursive: true });
const browser = await chromium.launch();
const quiet = (page, problems) => {
  page.on('pageerror', (e) => problems.push(`script: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|violates|Refused/i.test(m.text())) problems.push(m.text()); });
};
// 'en' for the texts below; the stub /api/settings says so too
const english = (ctx) => ctx.addInitScript(() => { try { localStorage.setItem('steward-taal', 'en'); } catch { /* no storage */ } });

for (const width of [360, 1000]) {
  const w = `w${width}`;
  // ---- chat page: meters, ring, step bar
  const ctx = await stubbedContext(browser, chatApi, [], { width, height: 800 });
  await english(ctx);
  const page = await ctx.newPage(); const problems = []; quiet(page, problems);
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#usage .limit-meter', { state: 'attached', timeout: 5000 }).catch(() => {});
  const meters = await page.evaluate(() => [...document.querySelectorAll('#usage .limit-meter')].map((m) => ({ ahead: m.classList.contains('ahead'), fill: parseFloat(/width: ([\d.]+)%/.exec(m.querySelector('.limit-fill')?.getAttribute('style') || '')?.[1]), tick: parseFloat(/left: ([\d.]+)%/.exec(m.querySelector('.limit-tick')?.getAttribute('style') || '')?.[1]), label: m.getAttribute('aria-label') })));
  ok(meters.length === 2, `${w}: two meters in the usage block`, JSON.stringify(meters).slice(0, 200));
  ok(meters[0] && Math.abs(meters[0].tick - 50) < 2 && meters[0].fill === 70, `${w}: 5-hour tick at the elapsed share (50%), fill at the usage (70%)`, JSON.stringify(meters[0]));
  ok(meters[0]?.ahead === true && meters[1]?.ahead === false, `${w}: usage above the tick is flagged ahead, below is not`);
  ok(/70% used, 5\d% of the window/.test(meters[0]?.label || ''), `${w}: meter label names the numbers`, meters[0]?.label);
  const fillColours = await page.evaluate(() => [...document.querySelectorAll('#usage .limit-fill')].map((f) => getComputedStyle(f).backgroundColor));
  ok(fillColours[0] !== fillColours[1], `${w}: an ahead bar has another colour than an on-pace bar`, fillColours.join(' / '));
  if (width <= 800) ok(await page.evaluate(() => !!document.querySelector('#status-short .limit-meter.compact') && getComputedStyle(document.querySelector('#status-short')).display !== 'none'), `${w}: phone status line has the compact 5-hour bar`);

  await page.waitForSelector('#tasks-button svg.todo-ring', { timeout: 5000 }).catch(() => {});
  const ringLabel = await page.evaluate(() => document.querySelector('#tasks-button svg.todo-ring')?.getAttribute('aria-label'));
  ok(ringLabel === '2 of 5 done', `${w}: ring on the tasks button says 2 of 5 done`, String(ringLabel));
  const dash = await page.evaluate(() => { const c = document.querySelector('#tasks-button .ring-fill'); const [a, b] = c.getAttribute('stroke-dasharray').split(' ').map(Number); return a / b; });
  ok(Math.abs(dash - 0.4) < 0.01, `${w}: the ring is filled for 40%`, String(dash));
  await page.evaluate(() => document.getElementById('tasks-button')?.click()); // on the phone the button sits in the ⋯ menu, a real click would miss it
  ok(await page.locator('#task-panel').isVisible(), `${w}: clicking the ring button opens the tasks panel`);

  const steps = () => page.evaluate(() => [...document.querySelectorAll('#workplan-steps .wp-step')].map((s) => s.className.replace('wp-step ', '')));
  await page.waitForSelector('#workplan-steps .wp-step', { timeout: 5000 }).catch(() => {});
  ok((await steps()).join() === 'done,current,current,open', `${w}: step bar of 4: done, two current in parallel, open`, (await steps()).join());
  ok(await page.evaluate(() => document.querySelector('#workplan-steps .wp-step.done .wp-step-dot').textContent === '✓' && !!document.querySelector('#workplan-steps [aria-current=step]')), `${w}: done shows ✓, current is marked`);
  await page.evaluate(async (url) => (await import(url)).showWorkplan({ name: 'plan-par', current: '4', total: 4, status: 'running', active: [{ point: 4 }], done: [1, 2], failed: [3] }), WORKPLAN);
  ok((await steps()).join() === 'done,done,error,current' && await page.evaluate(() => document.querySelectorAll('#workplan-steps .wp-step.error .wp-step-dot')[0].textContent === '✗'), `${w}: a failed item shows ✗`, (await steps()).join());
  await page.evaluate(async (url) => (await import(url)).showWorkplan({ name: 'plan-retry', current: '4', total: 4, status: 'running', active: [{ point: 4 }], done: [1, 2], failed: [1, 3] }), WORKPLAN); // item 1 failed once, then passed on the retry (#166)
  ok((await steps()).join() === 'done,done,error,current', `${w}: a retried item that passed shows ✓, not ✗`, (await steps()).join());
  await page.evaluate(async (url) => (await import(url)).showWorkplan({ name: 'plan-old', current: '1', total: 3, status: 'running' }), WORKPLAN); // old state without the new lists
  ok((await steps()).join() === 'open,open,open', `${w}: an old state without done/failed still renders`, (await steps()).join());
  if (width <= 800) {
    await page.evaluate(() => document.getElementById('tasks-closed')?.click());
    await page.click('#options-button'); // on the phone the plan line lives in the options panel
    const size = await page.evaluate(() => { const r = document.querySelector('#workplan-steps .wp-step').getBoundingClientRect(); return [r.width, r.height]; });
    ok(size[0] >= 44 && size[1] >= 44, `${w}: step circles are at least 44x44 on the phone`, size.join('x'));
  }
  ok(problems.length === 0, `${w}: no script or CSP errors (chat)`, problems.join(' | ').slice(0, 200));
  await page.screenshot({ path: `shots/usage-chat-${width}.png` }).catch(() => {});
  await ctx.close();

  // ---- status page meters
  const sctx = await stubbedContext(browser, { '/api/status': { checks: [], backup: { active: false }, time: now }, '/api/usage': chatApi['/api/usage'], '/api/settings': chatApi['/api/settings'] }, [], { width, height: 800 });
  await english(sctx);
  const sp = await sctx.newPage(); const sproblems = []; quiet(sp, sproblems);
  await sp.goto('http://stub.test/status.html');
  await sp.waitForSelector('#limits .limit-meter', { timeout: 5000 }).catch(() => {});
  ok(await sp.locator('#limits .limit-meter').count() === 2 && await sp.locator('#limits').isVisible(), `${w}: the status page shows both meters`);
  ok(sproblems.length === 0, `${w}: no script or CSP errors (status)`, sproblems.join(' | ').slice(0, 200));
  await sctx.close();

  // ---- work plan page: step bar in the list, live board
  let stage = 1, release = () => {};
  const gate = new Promise((r) => { release = () => r(undefined); });
  const answers = { '/api/settings': chatApi['/api/settings'], '/api/pending': { items: [] }, '/api/window-ticket': { ticket: 'x' } };
  const bctx = await stubbedContext(browser, answers, [], { width, height: 900 });
  await english(bctx);
  await bctx.route('**/api/workplan-panel**', (r) => {
    const p = new URL(r.request().url()).pathname;
    const body = p === '/api/workplan-panel' ? { plans: [{ name: 'plan-par.md', title: 'Parallel fixture', changed: now, points: 4, ready: 1, readyNumbers: [1], status: 'busy', runStatus: 'running', started: now }] } : parallelPlan(stage);
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  // The event stream: held back until the test says the plan moved on, then one 'workplan' event (the connection ends; the bell reopens it)
  await bctx.route('**/api/stream**', async (r) => { await gate; return r.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: 'event: workplan\ndata: {}\n\n' }).catch(() => {}); });
  const bp = await bctx.newPage(); const bproblems = []; quiet(bp, bproblems);
  await bp.goto('http://stub.test/workplans.html');
  await bp.waitForSelector('#list .wp-steps', { timeout: 5000 }).catch(() => {});
  ok(await bp.locator('#list .wp-steps .wp-step').count() === 4 && await bp.locator('#list .wp-step.done').count() === 1, `${w}: the plan list row has a step bar (4 circles, 1 done)`);
  await bp.goto('http://stub.test/workplans.html#plan-par.md');
  await bp.waitForSelector('#board-toggle', { timeout: 5000 });
  await bp.click('#board-toggle');
  await bp.waitForSelector('#board .wp-card', { timeout: 5000 });
  const col = (name) => bp.evaluate((n) => [...document.querySelectorAll(`#board .wp-col.${n} .wp-card`)].map((c) => c.querySelector('b').textContent), name);
  ok((await col('busy')).join() === 'Item 2,Item 3' && (await col('done')).join() === 'Item 1', `${w}: board stage 1: two parallel items busy, one done`, (await col('busy')).join());
  const cardText = await bp.locator('#board .wp-col.busy .wp-card').first().innerText();
  ok(/claude-sonnet-5-6/.test(cardText) && /2m/.test(cardText) && /tokens/.test(cardText), `${w}: a card shows model, elapsed time and tokens`, cardText.replace(/\n/g, ' | '));
  ok(await bp.evaluate(() => document.querySelector('#board .wp-col.done .wp-card').getAttribute('href') === '/#g=sub-1'), `${w}: a card links to its sub-chat`);
  if (width <= 800) {
    const cols = await bp.evaluate(() => getComputedStyle(document.querySelector('#board')).gridTemplateColumns.split(' ').length);
    ok(cols === 1, `${w}: one column with headers on the phone`, String(cols));
    const h = await bp.evaluate(() => document.querySelector('#board .wp-card').getBoundingClientRect().height);
    ok(h >= 44, `${w}: cards are at least 44 px high on the phone`, String(h));
    ok(await bp.evaluate(() => { const r = document.querySelector('#board-toggle').getBoundingClientRect(); return r.width >= 44 && r.height >= 44; }), `${w}: the board toggle is at least 44x44`);
  }
  await bp.screenshot({ path: `shots/usage-board-${width}.png` }).catch(() => {});
  // the plan moves on: item 2 done. The event arrives; the board reads the plan again, with no reload.
  stage = 2; release();
  await bp.waitForFunction(() => document.querySelectorAll('#board .wp-col.done .wp-card').length === 2, null, { timeout: 8000 }).catch(() => {});
  ok((await col('done')).join() === 'Item 1,Item 2' && (await col('busy')).join() === 'Item 3', `${w}: after the event the card moved from Busy to Done without a reload`, `busy=${await col('busy')} done=${await col('done')}`);
  ok(bproblems.length === 0, `${w}: no script or CSP errors (plans)`, bproblems.join(' | ').slice(0, 200));
  await bctx.close();
}
await browser.close();
for (const f of failed) console.log(`FAILED: ${f}`); // the runner shows only the last lines of the output
finish();
