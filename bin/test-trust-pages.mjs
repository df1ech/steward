#!/usr/bin/env node
// Browser test for the trust features on the pages (#83, #132, #78), at a desktop and a phone width:
// - /status as user: own login sessions, "sign out" per other device and "sign out all other devices" send the right
//   calls; the current device has no button; no CLI section, no admin session list; nothing wider than the screen.
// - /status as admin: the session list of all users (with the user column) and the CLI section with the smoke test.
// - chat: the permission dialog shows "Always allow …" only when the server proposed a prefix, and posts rule
//   'prefix' with the (edited) prefix; without a proposal the button stays hidden.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
/** @type {[number, number][]} */
const WIDTHS = [[1000, 700], [390, 844]];
const session = (id, current, user = 'alice', browser = `Browser ${id}`) => ({ id, user, created: now - 86400e3, expires: now + 86400e3, last_seen: now - 60e3, ip: '192.0.2.10', network: 'lan', full: true, browser, current });
const stub = (role) => ({
  '/api/me': { role, name: role === 'admin' ? 'boss' : 'alice' },
  '/api/settings': { language: 'en', site: { targets: [] } },
  '/api/status': { checks: [], time: now, backup: { active: false } },
  '/api/local': { configured: false },
  '/api/events': { rows: [], kinds: [] },
  '/api/me/sessions': { sessions: [session('s1', true), session('s2', false, 'alice', 'Phone with a rather long browser name that must not push the page wider')] },
  '/api/sessions': { sessions: [session('s1', true, 'boss'), session('s3', false, 'alice')] },
  '/api/cli-version': { state: 'warn', w: { v: '2.2.0' }, known_good: '2.1.0', pinned: null, guard: 'warn', history: [{ version: '2.2.0', first_seen: now, smoke_ok: null }] },
  '/api/cli-version/smoke-test': { version: '2.2.0', good: true, reason: null },
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Chat', status: 'waiting', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/usage': { limits: null },
  '/api/commands': [],
});

const browser = await chromium.launch();
// A page with the stub API; calls = "METHOD path body" of every API request.
async function page(role, url, [width, height], extra = {}) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const calls = [];
  const answers = { ...stub(role), ...extra };
  await ctx.route('**/*', (r) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/stream') return r.abort();
    if (!p.startsWith('/api/')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
    calls.push(`${req.method()} ${p} ${req.postData() || ''}`);
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answers[p] ?? { ok: true }) });
  });
  const pg = await ctx.newPage();
  const errors = [];
  const prompt = { answer: null }; // what the user types into a prompt(); null = keep the proposal
  pg.on('pageerror', (e) => errors.push(e.message));
  pg.on('dialog', (d) => d.accept(d.type() === 'prompt' ? prompt.answer ?? d.defaultValue() : undefined));
  await pg.goto(`http://stub.test${url}`);
  return { ctx, pg, calls, errors, prompt };
}
const fits = (pg) => pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
// Diagnosis for a page that is too wide: page width, the widest elements, and the width without the new sections.
const wideInfo = (pg) => pg.evaluate(() => {
  const wide = [...document.querySelectorAll('body *')].map((e) => [e.getBoundingClientRect().right, `${e.tagName.toLowerCase()}#${e.id}.${e.className}`]).sort((x, y) => Number(y[0]) - Number(x[0])).slice(0, 4);
  const page = document.documentElement.scrollWidth;
  for (const id of ['login-sessions', 'cli-version']) document.getElementById(id)?.remove();
  return JSON.stringify({ inner: window.innerWidth, page, without: document.documentElement.scrollWidth, wide });
});
const settle = (pg) => pg.waitForTimeout(400);
const clickErrors = []; // why a click did not happen (shown with the check that then fails)

for (const size of WIDTHS) {
  const w = `w${size[0]}`;
  {
    const { ctx, pg, calls, errors } = await page('user', '/status.html', size);
    await pg.waitForSelector('#login-sessions tbody tr', { timeout: 5000 }).catch(() => {});
    const rows = await pg.locator('#login-sessions tbody tr').count();
    ok(await pg.locator('main > section.card #login-sessions').count() === 1, `${w} user: the session list sits inside the status card`);
    ok(rows === 2, `${w} user: two own sessions listed`, rows === 2 ? '' : `${rows} rows; errors: ${errors.join(' | ')}; calls: ${calls.join(' ; ')}; html: ${(await pg.locator('main').innerHTML()).slice(-600)}`);
    ok(await pg.locator('#login-sessions tbody button').count() === 1, `${w} user: only the other device has a sign-out button`);
    ok(!calls.some((c) => c.startsWith('GET /api/sessions ')), `${w} user: the admin list is never asked`);
    ok(await pg.locator('#cli-version').count() === 0, `${w} user: no CLI section`);
    { const fit = await fits(pg); ok(fit, `${w} user: the page is not wider than the screen`, fit ? '' : await wideInfo(pg)); }
    await pg.locator('#login-sessions tbody button').click({ timeout: 3000 }).catch((e) => clickErrors.push(String(e.message).split('\n').slice(0, 4).join(' / ')));
    await settle(pg);
    ok(calls.some((c) => c.startsWith('DELETE /api/me/sessions/s2')), `${w} user: sign out sends DELETE for that device`, clickErrors.join(' | '));
    await pg.locator('#login-sessions button.others').click({ timeout: 3000 }).catch((e) => clickErrors.push(String(e.message).split('\n').slice(0, 4).join(' / ')));
    await settle(pg);
    ok(calls.some((c) => c.startsWith('POST /api/me/sessions/revoke-others')), `${w} user: sign out all other devices`, clickErrors.join(' | '));
    ok(!errors.length, `${w} user: no script errors`, errors.join(' | '));
    await ctx.close();
  }
  {
    const { ctx, pg, calls, errors } = await page('admin', '/status.html', size);
    await pg.waitForSelector('#cli-version li', { timeout: 5000 }).catch(() => {});
    ok(calls.some((c) => c.startsWith('GET /api/sessions ')) && await pg.locator('#login-sessions th').count() === 6, `${w} admin: all sessions with a user column`);
    ok(await pg.locator('#cli-version').isVisible() && (await pg.locator('#cli-version .facts').textContent()).includes('2.1.0'), `${w} admin: CLI section with the known-good version`);
    await pg.locator('#cli-version button').click({ timeout: 3000 }).catch((e) => clickErrors.push(String(e.message).split('\n').slice(0, 4).join(' / ')));
    await settle(pg);
    ok(calls.some((c) => c.startsWith('POST /api/cli-version/smoke-test')), `${w} admin: the smoke test button posts`);
    { const fit = await fits(pg); ok(fit, `${w} admin: the page is not wider than the screen`, fit ? '' : await wideInfo(pg)); }
    ok(!errors.length, `${w} admin: no script errors`, errors.join(' | '));
    await ctx.close();
  }
  for (const proposed of ['git status', null]) {
    const request = { id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'git status -s' }, machine: 'example.lan', caption: 'git status', uncertain: false, ...(proposed ? { prefix: proposed } : {}) };
    const chat = { conversation: { id: 'c1', title: 'Chat', level: 'ask', switches: '{}', model: '', model_choice: '', effort: '', rules: '{}', context_info: 'null', tokens: 0, context: 0, cost: 0, threshold: 0 }, workplan: null, tasks: [], todos: [], status: 'waiting', activity: '', queue: [], permissions: [request], messages: [] };
    const { ctx, pg, calls, errors, prompt } = await page('admin', '/#g=c1', size, { '/api/conversations/c1': chat });
    await pg.waitForSelector('#permission:not(.hidden)', { timeout: 5000 }).catch(() => {});
    const button = pg.locator('#allow-prefix');
    if (proposed) {
      ok(await button.isVisible() && (await button.textContent()).includes('git status'), `${w} chat: the prefix button shows the proposal`);
      prompt.answer = 'git status';
      await button.click({ timeout: 3000 }).catch((e) => clickErrors.push(String(e.message).split('\n').slice(0, 4).join(' / ')));
      await settle(pg);
      const post = calls.find((c) => c.startsWith('POST /api/permission/p1'));
      ok(!!post && post.includes('"rule":"prefix"') && post.includes('"prefix":"git status"') && post.includes('"allow":true'), `${w} chat: allow with rule prefix and the prefix`, post);
    } else ok(await pg.locator('#permission').isVisible() && !(await button.isVisible()), `${w} chat: without a proposal no prefix button`);
    ok(!errors.length, `${w} chat: no script errors`, errors.join(' | '));
    await ctx.close();
  }
}
await browser.close();
finish();
