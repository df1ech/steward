#!/usr/bin/env node
// Browser test for the Gemini review part of the work plan panel (public/js/gemini-review.js) against a stub API:
// button disabled with the reason, confirmation, progress, result card with findings/diff/restore, READY, "discussion
// needed", cumulative diff, no horizontal overflow on a phone. Skipped (exit 77) without playwright.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, staticResponse, reporter } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const PLAN = '# Plan\n\nMachines: local\n\n## Task\n\n- [ ] 1. Do the thing\n  - Load: small\n';
const NEW = `${PLAN}  - Check the result afterwards\n`;
const base = { name: 'p.md', title: 'Plan', text: NEW, masked: false, changed: 1, points: [{ title: '1. Do the thing', state: 'open', ready: false }], status: 'not-started', versions: ['2026-12-23T10-00-00-000Z.md'], lint: [] };
const round = { n: 1, series: 's1', seriesRound: 1, at: Date.now(), verdict: 'CHANGES-NEEDED', hashBefore: 'a', hashAfter: 'b', outcome: 'applied', tokens: 4200,
  timing: { prepare_ms: 3, gemini_ms: 107000, claude_ms: 41000, apply_ms: 5, round_ms: 148100 },
  decisions: [{ finding: 'Add a check', decision: 'accepted', reason: 'sensible' }, { finding: 'Rename', decision: 'rejected', reason: 'style only' }] };
const series = (extra) => ({ id: 's1', state: 'ended', result: 'consult', reason: 'rounds-max', started: Date.now() - 300000, round: 5, roundsMax: 5, tokens: 21000, tokenCap: 400000, ...extra });
let mode = 'off', posts = [], restores = [];
const sets = {
  off: { available: false },
  idle: { available: true, busy: false, running: false, series: null, rounds: [], roundsMax: 5, before: false },
  running: { available: true, busy: true, running: true, series: series({ state: 'running', round: 1, result: null, reason: null, ended: null, started: Date.now() - 65000 }), rounds: [], roundsMax: 5, before: true },
  consult: { available: true, busy: false, running: false, series: series({ round: 1 }), rounds: [round], roundsMax: 5, before: true, latest: { ...round, text: 'x' } },
  ready: { available: true, busy: false, running: false, series: series({ result: 'ready', reason: 'verdict', round: 2 }), rounds: [round, { ...round, n: 2, verdict: 'READY', hashAfter: null, decisions: [], outcome: 'ready', timing: { prepare_ms: 2, gemini_ms: 30000, claude_ms: null, apply_ms: null, round_ms: 30010 } }], roundsMax: 5, before: true },
  forbidden: null,
};

const browser = await chromium.launch();
async function open(width, m) {
  mode = m;
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a flat route table for the stub API
  await ctx.route('**/*', (r) => {
    const req = r.request(), u = new URL(req.url()), p = u.pathname;
    const json = (o, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o) });
    if (p === '/api/settings') return json({ language: 'en' });
    if (p === '/api/workplan-panel/p.md') return json(base);
    if (p.endsWith('/versions/2026-12-23T10-00-00-000Z.md')) return json({ text: PLAN });
    if (p.endsWith('/gemini-review/before')) return json({ text: PLAN });
    if (p.includes('/gemini-review/rounds/1/plan/')) return json({ text: p.endsWith('before') ? PLAN : NEW });
    if (p.includes('/gemini-review/rounds/')) return json({ text: '## Review\n\n**Finding 1**: x <script>window.__xss=1</script>' });
    if (p.endsWith('/gemini-review/restore')) { restores.push(req.postData()); return json({ ok: true }); }
    if (p.endsWith('/gemini-review') && req.method() === 'POST') { posts.push(1); mode = 'running'; return json({ id: 's1' }, 202); }
    if (p.endsWith('/gemini-review')) return mode === 'forbidden' ? json({ error: 'Admin only' }, 403) : json(sets[mode]);
    if (p.startsWith('/api/')) return json({});
    const s = staticResponse(p === '/workplans' ? '/workplans.html' : p);
    if (s) return r.fulfill(s);
    r.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('http://steward.test/workplans#p.md');
  await page.waitForSelector('#plan-box:not(.hidden)');
  await page.waitForTimeout(400);
  return { page, ctx };
}

{ // not available
  const { page, ctx } = await open(1000, 'off');
  ok(await page.$eval('#gemini', (b) => b.disabled), 'tool missing: button disabled');
  ok(/not set up/.test(await page.textContent('#gemini-note')), 'tool missing: reason visible as text', await page.textContent('#gemini-note'));
  await ctx.close();
}
{ // not admin
  const { page, ctx } = await open(1000, 'forbidden');
  ok(await page.$eval('#gemini', (b) => b.disabled) && /admin/i.test(await page.textContent('#gemini-note')), 'not admin: disabled with reason');
  await ctx.close();
}
{ // idle → confirm → running
  const { page, ctx } = await open(1000, 'idle');
  ok(!(await page.$eval('#gemini', (b) => b.disabled)), 'idle: button enabled');
  await page.click('#gemini');
  ok(await page.isVisible('#gemini-confirm'), 'first click opens the confirmation');
  await page.click('#gemini-confirm-cancel');
  ok(!(await page.isVisible('#gemini-confirm')) && posts.length === 0, 'cancel: nothing started');
  await page.click('#gemini'); await page.click('#gemini-confirm-ok'); await page.waitForTimeout(600);
  ok(posts.length === 1, 'confirm: series started (POST)');
  const prog = await page.textContent('.gr-progress');
  ok(/Round 1 of 5/.test(prog) && /Gemini is reviewing/.test(prog) && /1:0\d/.test(prog), 'progress line with elapsed time', prog);
  ok(await page.$eval('#gemini', (b) => b.disabled), 'running: button disabled');
  await page.$eval('#gemini', (b) => b.click()); // disabled: no second start
  ok(posts.length === 1, 'running: no second start');
  // same browser (localStorage), series over: the second start asks nothing
  mode = 'idle'; await page.reload(); await page.waitForSelector('#plan-box:not(.hidden)'); await page.waitForTimeout(500);
  await page.click('#gemini'); await page.waitForTimeout(400);
  ok(!(await page.isVisible('#gemini-confirm')) && posts.length === 2, 'confirmation only the first time per plan');
  await ctx.close();
}
for (const w of [1000, 390]) { // result cards, desktop and phone
  const { page, ctx } = await open(w, 'consult');
  const t = await page.textContent('#gemini-box');
  ok(/Discussion needed/.test(t) && /Open findings/.test(t), `${w}: discussion needed with open findings`);
  ok(/rejected: Rename/.test(t) && /style only/.test(t), `${w}: finding with decision and reason`);
  ok(await page.$('details.gr-round[open] .wp-d-at'), `${w}: round diff shows added lines`);
  ok(/4\.2k tokens/.test(t), `${w}: tokens per round`);
  ok(/⏱ 2:28/.test(t) && /Time: 2:28 \(Gemini 1:47, Claude 0:41\)/.test(t), `${w}: time per round in the summary and the split in the body (#214)`, t.match(/Time:[^)]*\)/)?.[0]);
  await page.click('details.gr-review > summary'); await page.waitForTimeout(300);
  ok(await page.isVisible('.gr-md strong') && !(await page.evaluate(() => /** @type {Window & { __xss?: unknown }} */ (window).__xss)), `${w}: review rendered as sanitized markdown`);
  await page.click('.gr-round[open] .gr-body button'); await page.waitForTimeout(400);
  ok(restores.at(-1) === '{"round":1}', `${w}: restore of one round posts the round`, String(restores.at(-1)));
  await page.click('.gr-card details.gr-round > summary'); await page.waitForTimeout(400);
  ok(await page.isVisible('.gr-card .wp-d-at'), `${w}: cumulative diff`);
  await page.click('.gr-card .gr-body button'); await page.waitForTimeout(400);
  ok(restores.at(-1) === '{}', `${w}: restore before the series`);
  ok(await page.$eval('#gemini', (b) => !b.disabled && /again/.test(b.textContent)), `${w}: button again for a new series`);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(over <= 1, `${w}: no horizontal overflow`, String(over));
  await page.screenshot({ path: `/tmp/gemini-${w}.png`, fullPage: true });
  await ctx.close();
}
{ // READY
  const { page, ctx } = await open(390, 'ready');
  ok(await page.isVisible('.gr-note.ok') && /without errors/.test(await page.textContent('.gr-note.ok')), 'READY: green message');
  ok(await page.isVisible('.gr-badge.ok'), 'READY: green badge in the round list');
  ok(/no Claude step/.test(await page.textContent('#gemini-box')), 'READY round: time shown without a Claude step (#214)');
  await ctx.close();
}
await browser.close();
finish();
