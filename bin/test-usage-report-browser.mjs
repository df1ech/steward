#!/usr/bin/env node
// Browser test for #122: the usage section on the status page (public/js/usage-report.js) with a stub API:
// daily bars, a top table per model, no horizontal overflow. Desktop and phone viewport.
// requires: playwright
// Usage: node bin/test-usage-report-browser.mjs
import './fixtures/env.mjs';
import { json, loadChromium, onEachViewport, reporter } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const row = (key, cost, input, output, turns) => ({ key, cost, input, output, cache_read: 0, cache_write: 0, turns });
const DAY = { group: 'day', since: Date.now() - 86400000, total: { cost: 3.25, tokens: 123456, turns: 7 }, rows: [row('2026-12-21', 3, 100000, 3456, 5), row('2026-12-22', 0.25, 20000, 0, 2)] };
const MODEL = { group: 'model', since: null, total: DAY.total, rows: [row('claude-opus-with-a-rather-long-model-name-20261201', 3, 1, 1, 5), row('claude-sonnet', 0.25, 1, 0, 2)] };
const API = { '/api/status': { checks: [], time: Date.now(), backup: { active: false } }, '/api/local': { configured: false }, '/api/me': { role: 'user' }, '/api/settings': {} };
const asked = [];
const answer = (req, p) => {
  if (p === '/api/usage/stats') { const g = new URL(req.url()).searchParams.get('group'); asked.push(g); return json(g === 'model' ? MODEL : DAY); }
  if (p === '/status') return null; // served below as status.html
  return p.startsWith('/api/') ? json(API[p] || {}) : null;
};
await onEachViewport(chromium, ok, { answer }, async (page, name) => {
  await page.goto('http://steward.test/static/status.html');
  await page.locator('.usage-bar-row').first().waitFor({ timeout: 5000 });
  ok(await page.locator('.usage-bar-row').count() === 2, `${name}: one bar per day`);
  const widths = await page.locator('.usage-bar').evaluateAll((l) => l.map((b) => /** @type {HTMLElement} */ (b).style.width));
  ok(widths[0] === '100%' && widths[1] === '8%', `${name}: bar width is the share of the most expensive day`, widths.join(','));
  const sum = await page.locator('#usage-part .sub').textContent();
  ok(sum.includes('3.25') || sum.includes('3,25'), `${name}: the total cost is shown`, sum);
  await page.selectOption('#usage-group', 'model');
  await page.locator('.usage-table tbody tr').first().waitFor({ timeout: 3000 });
  ok(await page.locator('.usage-table tbody tr').count() === 2 && asked.at(-1) === 'model', `${name}: per model gives a top table`, asked.join(','));
});
finish();
