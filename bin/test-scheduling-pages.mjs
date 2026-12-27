#!/usr/bin/env node
// Browser test for feat-11 (#117, #119, #121), desktop and phone: the proposal card of schedule_task shows what will
// be saved and only POSTs on Save; a non-admin sees that only an admin can save it; the Scheduling tab offers the
// one-time kind, the quiet and reminder switches and the memory tidy-up template (fills the form inactive, saves
// nothing by itself); the API key section shows a new key once and never posts a level above Reading free.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const later = Date.now() + 86400e3;
const proposal = {
  id: 'p1', conversation: 'c1', state: 'pending', planning: null, error: null,
  data: { name: '<img src=x onerror=alert(1)>', assignment: 'Cancel the contract', kind: 'once', at: later, notify_only: true },
  checked: { name: '<img src=x onerror=alert(1)>', assignment: 'Cancel the contract', kind: 'once', at: later, days: [], hours: 24, level: 'read', model: 'opus', effort: 'high', notify_only: 1, quiet: 0 },
};
const base = {
  '/api/me': { role: 'admin', name: 'boss', id: 1 },
  '/api/settings': { language: 'en', site: { targets: [] } },
  '/api/plannings': [],
  '/api/api-keys': { enabled: true, levels: ['ask', 'read'], keys: [], tasks: [{ id: 't1', name: 'Check HA' }] },
  '/api/users': { users: [{ id: 1, name: 'boss', disabled: 0 }, { id: 2, name: 'alice', disabled: 0 }] },
  '/api/task-proposals/p1': proposal,
};
// A bare page that loads only the card module, as chat-messages.js does for a system message with details.taskProposal.
const CARD_PAGE = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/static/style.css"></head><body><div id="m" class="message system"><div class="bar" id="bar"></div></div>'
  + '<script type="module">import { proposalCard } from "/static/js/task-proposal.js"; proposalCard("p1", document.getElementById("bar")); window.__ready = true;</script></body></html>';

// Fixed answers for the POSTs the pages make; everything else comes from `all`.
const POSTED = {
  '/api/task-proposals/p1/accept': { state: 'accepted', planning: 'new' },
  '/api/api-keys': { id: 'abc', key: `stw_abcabcabcabc_${'k'.repeat(43)}` },
};
function respond(r, all, status, sent) {
  const p = new URL(r.request().url()).pathname;
  const method = r.request().method();
  const json = (code, body) => r.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(body) });
  if (p === '/api/stream') return r.abort();
  if (p === '/card-test') return r.fulfill({ status: 200, contentType: 'text/html', body: CARD_PAGE });
  if (!p.startsWith('/api/')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  // The window ticket for the live stream is not a change; everything else that is not a GET is.
  if (method !== 'GET' && p !== '/api/window-ticket') sent.push({ method, p, body: r.request().postData() });
  if (status[p]) return json(status[p], { error: 'This needs the admin role.' });
  if (method === 'POST' && POSTED[p]) return json(200, POSTED[p]);
  return json(200, all[p] ?? {});
}

const browser = await chromium.launch();
async function open(url, { viewport, answers = {}, status = {}, lang = 'en' }) {
  const ctx = await browser.newContext({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  // The interface defaults to Dutch; the checks below read the English texts unless a test asks for Dutch.
  await ctx.addInitScript(([k, v]) => { localStorage.setItem(k, v); }, ['steward-taal', lang]);
  const sent = [];
  const all = { ...base, ...answers };
  await ctx.route('**/*', (r) => respond(r, all, status, sent));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { errors.push(`dialog: ${d.message()}`); d.dismiss(); });
  await page.goto(`http://stub.test${url}`);
  await page.waitForTimeout(500);
  return { ctx, page, sent, errors };
}

/** @type {[string, { width: number, height: number }][]} */
const VIEWPORTS = [['desktop', { width: 1200, height: 800 }], ['phone', { width: 390, height: 800 }]];
for (const [label, viewport] of VIEWPORTS) {
  // ---- the proposal card ----
  let c = await open('/card-test', { viewport });
  const text = await c.page.locator('#bar').innerText();
  ok(text.includes('<img src=x onerror=alert(1)>') && text.includes('Cancel the contract'), `${label}: the card shows name and task as text (no HTML)`);
  ok(await c.page.locator('#bar img').count() === 0, `${label}: nothing from Claude becomes an element`);
  ok(/reminder only/.test(text) && /once at/.test(text), `${label}: the card says when and how`);
  ok(/Model: opus/.test(text) && /Effort: high/.test(text), `${label}: the card names model and effort`, text);
  ok(c.sent.length === 0, `${label}: showing the card posts nothing`);
  const save = c.page.locator('#bar button', { hasText: 'Save scheduled task' });
  const box = await save.boundingBox();
  ok(box && box.x >= 0 && box.x + box.width <= viewport.width, `${label}: the Save button fits on screen`);
  await save.click();
  await c.page.waitForTimeout(200);
  ok(c.sent.length === 1 && c.sent[0].p === '/api/task-proposals/p1/accept', `${label}: Save posts the accept once`, JSON.stringify(c.sent));
  ok(/Saved as a scheduled task/.test(await c.page.locator('#bar').innerText()) && await c.page.locator('#bar button').count() === 0, `${label}: after Save the buttons are gone`);
  ok(c.errors.length === 0, `${label}: no script errors on the card`, c.errors.join(' | '));
  await c.ctx.close();
  c = await open('/card-test', { viewport, lang: 'nl' });
  ok(/Geplande taak bewaren/.test(await c.page.locator('#bar').innerText()) && /eenmalig op/.test(await c.page.locator('#bar').innerText()), `${label}: the card is translated into Dutch`);
  await c.ctx.close();
  c = await open('/card-test', { viewport, status: { '/api/task-proposals/p1': 403 } });
  ok(/Only an admin can save/.test(await c.page.locator('#bar').innerText()) && await c.page.locator('#bar button').count() === 0, `${label}: a user sees that only an admin can save, without buttons`);
  await c.ctx.close();

  // ---- the Scheduling tab ----
  c = await open('/settings.html#planning', { viewport });
  await c.page.locator('#p-new').click();
  await c.page.selectOption('#p-kind', 'once');
  ok(await c.page.locator('#p-at').isVisible() && !(await c.page.locator('#p-time').isVisible()), `${label}: the one-time kind shows the moment field`);
  ok(await c.page.locator('#p-quiet').isVisible() && await c.page.locator('#p-notify').isVisible(), `${label}: quiet and reminder switches are there`);
  await c.page.selectOption('#p-template', 'geheugen');
  ok(await c.page.locator('#p-level').inputValue() === 'plan' && await c.page.locator('#p-quiet').isChecked() && !(await c.page.locator('#p-active').isChecked()), `${label}: the memory template fills Plan first, quiet and inactive`);
  ok(/memory notes/.test(await c.page.locator('#p-assignment').inputValue()), `${label}: the memory template fills the task`);
  ok(c.sent.length === 0, `${label}: choosing a template saves nothing`, JSON.stringify(c.sent));
  // API keys: create shows the key once; the level select offers nothing above Reading free.
  const levels = await c.page.locator('#k-level option').evaluateAll((os) => os.map((o) => o.value));
  ok(JSON.stringify(levels) === '["read","ask"]', `${label}: a key can only get Reading free or Strict`, levels.join(','));
  await c.page.locator('#k-name').fill('checkmk');
  await c.page.locator('#k-chat').check();
  await c.page.locator('#k-tasks input').first().check();
  await c.page.locator('#api-key-form button[type=submit]').click();
  await c.page.waitForTimeout(300);
  const post = c.sent.find((x) => x.p === '/api/api-keys');
  const body = post ? JSON.parse(post.body) : {};
  ok(body.name === 'checkmk' && body.scope?.chat === true && body.scope.level === 'read' && body.scope.tasks?.[0] === 't1', `${label}: the key form posts name and scope`, post?.body);
  ok((await c.page.locator('#k-shown').inputValue()).startsWith('stw_abc') && await c.page.locator('#k-shown').isVisible(), `${label}: the new key is shown`);
  ok(c.errors.length === 0, `${label}: no script errors in settings`, c.errors.join(' | '));
  await c.ctx.close();
  // Off: the section says how to turn it on and hides the form.
  c = await open('/settings.html#planning', { viewport, answers: { '/api/api-keys': { enabled: false, keys: [], tasks: [] } } });
  ok(/API keys are off/.test(await c.page.locator('#api-key-list').innerText()) && !(await c.page.locator('#api-key-form').isVisible()), `${label}: switched off, the form is hidden`);
  await c.ctx.close();
}

await browser.close();
finish();
