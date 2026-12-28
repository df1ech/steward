#!/usr/bin/env node
// Browser test: the pages follow the policy values of the server (#1036, #1041, #1043): number and size of attachments, the
// password length on the users page, the models of auto on the settings page and the names of the local models. On a phone and
// on a desktop, against a stub API. Skipped (exit 77) without playwright. Usage: node bin/test-policy-browser.mjs
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, staticResponse, stubConversation } from './fixtures/browser.mjs';
import { counter } from './fixtures/harness.mjs';
import { catalogForBrowser, currentOf } from '../lib/model-catalog.js';

const chromium = await loadChromium();
const { ok, done } = counter();
const auto = (family, effort) => ({ model: currentOf(family), effort });
const site = { targets: [], locale: 'en-GB', models: catalogForBrowser(), autoTiers: [auto('haiku', 'low'), auto('sonnet', 'high'), auto('fable', 'max')],
  limits: { attachments: 2, attachmentMb: 1, messageMb: 1, checkpointDays: 12 }, localModels: { 'my-model': 'My Model 7B' } };
const PAGES = { '/': '/app.html', '/settings': '/settings.html', '/users': '/users.html' };
const settings = (language) => ({ language, role: 'admin', default_level: 'ask', default_model: 'auto', fixed_rules: [], mfa_on: true, session_hours_lan: 12, session_hours_wg: 1, compact_threshold: 100_000,
  archive_after_days: 0, archive_sub_after_days: 0, passkey_per_window: 'off', notifications: 'always', site });
const freedoms = { everything_free: true, unattended_plans: true }, patched = [];
const API = { '/api/me': { role: 'admin', user: 'ann', passkeys: [], networkName: 'LAN', ip: '127.0.0.1', expires: Date.now() + 1e6 },
  '/api/users': { users: [{ id: 1, name: 'ann', role: 'admin', disabled: false, passkeys: 1, sessions: 1 }], passwordMin: 14 },
  '/api/conversations': { conversations: [stubConversation], permissions: [] }, '/api/conversations/c1': { conversation: stubConversation, messages: [], permissions: [], usage: null },
  '/api/me/sessions': { sessions: [] }, '/api/sessions': { sessions: [] }, '/api/plannings': [], '/api/mcp': [], '/api/api-keys': { enabled: false, keys: [], tasks: [] },
  '/api/push': { devices: [] }, '/api/push/channels': { channels: [] }, '/api/issues/config': { enabled: false, repos: [] }, '/api/cli-version': { w: { v: '1' }, history: [], guard: 'on' } };

const browser = await chromium.launch();
async function open(width, address, language = 'en') {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  await ctx.addInitScript((l) => localStorage.setItem('steward-taal', l), language);
  const errors = [], dialogs = [];
  await ctx.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api/stream') return r.abort();
    if (!p.startsWith('/api/')) return r.fulfill(staticResponse(PAGES[p] || p) || { status: 200, contentType: 'text/plain', body: '' });
    if (p === '/api/settings' && r.request().method() === 'PATCH') {
      patched.push(r.request().postDataJSON()); Object.assign(freedoms, patched.at(-1));
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, changed: Object.keys(patched.at(-1)), settings: { ...settings(language), ...freedoms } }) });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(p === '/api/settings' ? { ...settings(language), ...freedoms } : API[p] ?? {}) });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { dialogs.push(d.message()); d.accept().catch(() => {}); });
  await page.goto(`http://steward.test${address}`);
  await page.waitForTimeout(700);
  return { page, dialogs, close: async (name) => { ok(!errors.length, `${name}: no page errors`, errors.join(' | ').slice(0, 200)); await ctx.close(); } };
}
const file = (name, kb) => ({ name, mimeType: 'text/plain', buffer: Buffer.alloc(kb * 1024, 'a') });

for (const width of [360, 1280]) {
  const w = `w${width}`;
  // chat: attachments and the name of the local model
  let o = await open(width, '/#c1');
  const shown = () => o.page.locator('#attachments .attachment').count();
  const say = async () => `${o.dialogs.join(' | ')} ${await o.page.locator('body').innerText()}`;
  await o.page.setInputFiles('#attachment-input', [file('big.txt', 1100)]);
  await o.page.waitForTimeout(300);
  ok(await shown() === 0 && (await say()).includes("'big.txt' is larger than 1 MB."), `${w}: a file above the configured size is refused`, o.dialogs.join(' | '));
  await o.page.setInputFiles('#attachment-input', [file('a.txt', 600)]);
  await o.page.setInputFiles('#attachment-input', [file('b.txt', 600)]);
  await o.page.waitForTimeout(300);
  ok(await shown() === 1 && (await say()).includes('The attachments together are larger than 1 MB.'), `${w}: and so are files that are too large together`, o.dialogs.join(' | '));
  await o.page.setInputFiles('#attachment-input', [file('c.txt', 1), file('d.txt', 1)]);
  await o.page.waitForTimeout(300);
  ok(await shown() === 2 && o.dialogs.includes('At most 2 attachments per message.'), `${w}: no more files than configured`, o.dialogs.join(' | '));
  const names = await o.page.evaluate(async (at) => { const m = await import(at); return ['my-model', 'other', 'lokaal-qwen4'].map((x) => m.modelName(x)); }, '/static/js/chat-model.js');
  ok(names.join() === 'My Model 7B,other,Local model (test)', `${w}: the local model has its configured name`, names.join());
  await o.close(`${w} chat`);
  // settings: what auto takes
  for (const [language, want] of [['en', 'Haiku 5.5 · low for short checks, Sonnet 5.6 · high for questions and explanations, Fable 5.2 · maximum for building'], ['nl', 'Haiku 5.5 · laag voor korte controles, Sonnet 5.6 · hoog voor vragen en uitleg, Fable 5.2 · maximaal voor bouwen']]) {
    o = await open(width, '/settings', language);
    const text = await o.page.locator('#auto-explanation').textContent();
    ok(text.includes(want), `${w} ${language}: the settings page names the configured models`, text);
    await o.close(`${w} settings ${language}`);
  }
  // Everything free and unattended plans: hidden while off, a warning before the first is turned on
  for (const on of [false, true]) {
    Object.assign(freedoms, { everything_free: on, unattended_plans: on });
    o = await open(width, '/#c1');
    const seen = await o.page.evaluate(() => ['#level option[value="all"]', '#allow-all', '#plan-execute-all'].map((q) => getComputedStyle(document.querySelector(q)).display !== 'none').join());
    ok(seen === (on ? 'true,true,true' : 'false,false,false'), `${w}: Everything free ${on ? 'on: can be chosen' : 'off: no level and no buttons'}`, seen);
    await o.close(`${w} chat, freedoms ${on}`);
  }
  Object.assign(freedoms, { everything_free: false, unattended_plans: false });
  o = await open(width, '/settings#freedom');
  await o.page.locator('#everything_free').click();
  await o.page.locator('#unattended_plans').click();
  await o.page.waitForTimeout(200);
  ok(o.dialogs.length === 1 && o.dialogs[0].startsWith('WARNING: with "Everything free"'), `${w}: only Everything free warns`, o.dialogs.join(' | '));
  ok(JSON.stringify(patched.splice(0)) === '[{"everything_free":true},{"unattended_plans":true}]', `${w}: both are saved at once`);
  if (process.env.SHOT) await o.page.screenshot({ path: `${process.env.SHOT}-${width}.png` });
  await o.close(`${w} settings, freedoms`);
  Object.assign(freedoms, { everything_free: true, unattended_plans: true });
  // users: one user or more
  for (const multiUser of [false, true]) {
    API['/api/users'].multiUser = multiUser;
    o = await open(width, '/users');
    const form = await o.page.locator('#new-user').isVisible(), text = await o.page.locator('#one-user').isVisible();
    ok(form === multiUser && text === !multiUser, `${w}: multiUser ${multiUser}: ${multiUser ? 'the form for a new user' : 'the explanation instead of the form'}`, `form ${form}, text ${text}`);
    await o.close(`${w} users ${multiUser}`);
  }
  // users: the password length
  o = await open(width, '/users');
  const field = o.page.locator('#new-password');
  ok(await field.getAttribute('minlength') === '14' && await field.getAttribute('placeholder') === 'password (at least 14 characters)', `${w}: the form for a new user asks for 14 characters`, String(await field.getAttribute('placeholder')));
  await o.page.getByRole('button', { name: 'New password' }).click();
  const reset = o.page.locator('#list form input');
  ok(await reset.getAttribute('minlength') === '14' && await reset.getAttribute('placeholder') === 'At least 14 characters' && await reset.getAttribute('aria-label') === 'New password for ann (at least 14 characters):', `${w}: and so does a new password`);
  await o.close(`${w} users`);
}
await browser.close();
done();
