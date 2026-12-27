#!/usr/bin/env node
// Browser test for the self-check lines on /status: a line with an action gets a button with the translated label,
// a click posts to the action URL and reloads the status, a confirmation can stop it, and a line without an action has
// no button. Desktop and phone viewport; no script errors.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const checks = [
  { id: 'trust', name: 'Trust anchors', state: 'ok', text: '{n} checked, none writable by {u}', w: { n: 31, u: 'steward' } },
  { id: 'claude-cleanup', name: 'Claude transcripts', state: 'warn', text: 'deleted after {d} days; rewind, fork and import need at least {m}', w: { d: 10, m: 90 }, action: { url: '/api/self-check/cleanup-period', label: 'Set to {d} days', w: { d: 365 } } },
  { id: 'claude-json', name: 'Claude state (~/.claude.json)', state: 'error', text: 'not usable ({r}); last good copy {t} UTC', w: { r: 'not-json', t: '2026-12-23 10:00', k: 3 }, action: { url: '/api/self-check/claude-json-restore', label: 'Restore last good copy', confirm: 'Replace ~/.claude.json by the last good copy?' } },
];
const answers = {
  '/api/me': { role: 'admin', name: 'admin' },
  '/api/settings': { site: { targets: [] } },
  '/api/status': { checks, time: now, backup: { active: false } },
  '/api/local': { configured: false },
  '/api/events': { rows: [], kinds: [] },
};

const browser = await chromium.launch();
for (const [label, viewport] of [['desktop', { width: 1000, height: 700 }], ['phone', { width: 390, height: 800 }]]) {
  const ctx = await browser.newContext({ viewport, isMobile: label === 'phone', hasTouch: label === 'phone' });
  const sent = [];
  // Stub server: API answers from the table (any other API call: { ok: true }), the files of public/ for the rest.
  await ctx.route('**/*', (route) => {
    const req = route.request();
    const where = new URL(req.url()).pathname;
    if (!where.startsWith('/api/')) return route.fulfill(staticResponse(where) || { status: 404, body: '' });
    if (where === '/api/stream') return route.abort();
    sent.push(`${req.method()} ${where}`);
    return route.fulfill({ json: answers[where] ?? { ok: true } });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/status.html');
  await page.waitForSelector('#checks tr', { timeout: 5000 }).catch(() => {});
  const rows = page.locator('#checks tr');
  const row = (name) => rows.filter({ hasText: name }).first();
  ok(await row('Vertrouwensankers').count() === 1 && /31 gecontroleerd/.test(await row('Vertrouwensankers').innerText()), `${label}: trust line in Dutch`);
  ok(await row('Vertrouwensankers').locator('button').count() === 0, `${label}: a line without an action has no button`);
  const fix = row('Claude-transcripten').locator('button');
  ok(await fix.count() === 1 && (await fix.innerText()).trim() === 'Op 365 dagen zetten', `${label}: fix button with the translated label`, await fix.innerText().catch(() => ''));
  ok(await fix.isVisible(), `${label}: the fix button is visible`);
  const before = sent.filter((s) => s === 'GET /api/status').length;
  await fix.click();
  await page.waitForTimeout(400);
  ok(sent.includes('POST /api/self-check/cleanup-period'), `${label}: click posts to the action URL`);
  ok(sent.filter((s) => s === 'GET /api/status').length > before, `${label}: the status reloads after the action`);
  // The restore asks first: dismissed → nothing sent; accepted → sent.
  page.once('dialog', (d) => d.dismiss());
  await row('Claude-toestand').locator('button').click();
  await page.waitForTimeout(300);
  ok(!sent.includes('POST /api/self-check/claude-json-restore'), `${label}: dismissed confirmation sends nothing`);
  let question = '';
  page.once('dialog', (d) => { question = d.message(); d.accept(); });
  await row('Claude-toestand').locator('button').click();
  await page.waitForTimeout(400);
  ok(sent.includes('POST /api/self-check/claude-json-restore') && /vervangen door de laatste goede kopie/.test(question), `${label}: accepted confirmation (in Dutch) sends the restore`, question);
  const width = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok(width, `${label}: no horizontal scrolling`);
  ok(errors.length === 0, `${label}: no script errors`, errors.join(' | ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
