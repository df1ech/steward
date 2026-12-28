#!/usr/bin/env node
// The question about a large skill in the permission dialog, on a desktop and a phone, in both languages: the size, its own
// three answers and none of the wide grants; an ordinary question after it has its own buttons back. Stub API.
// requires: playwright
// timeout: 120
import './fixtures/env.mjs';
import { listingReporter, loadChromium, stubbedContext, stubConversation, hideConnection, shotPath, VIEWPORTS } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const browser = await chromium.launch();
const { ok, finish } = listingReporter();
const now = Date.now();
const base = { conversation: 'c1', machine: 'example.lan', uncertain: false, time: now };
const SKILL = { ...base, id: 'p1', tool: 'Skill', input: { skill: 'claude-api' }, caption: 'load skill claude-api', skill: { name: 'claude-api', tokens: 54000 } };
const ORDINARY = { ...base, id: 'p2', tool: 'Bash', input: { command: 'ls' }, caption: 'ls' };
const TEXTS = {
  en: { title: 'Load this large skill?', size: '54,000', buttons: ['Do not load', 'Load', 'Always load in this chat'], after: ['Deny', 'Allow'] },
  nl: { title: 'Deze grote skill laden?', size: '54.000', buttons: ['Niet laden', 'Laden', 'In dit gesprek altijd laden'], after: ['Weigeren', 'Toestaan'] },
};

async function open(viewport, language) {
  const posts = [];
  const answers = {
    '/api/conversations': { conversations: [{ id: 'c1', title: 'c1', status: 'waiting', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
    '/api/conversations/c1': { conversation: { ...stubConversation, id: 'c1' }, workplan: null, tasks: [], todos: [], status: 'waiting', activity: '', queue: [], permissions: [SKILL, ORDINARY], messages: [{ id: 1, role: 'user', text: 'go', time: now }] },
    '/api/settings': { language, default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: ['example.lan'], models: [] } },
    '/api/usage': { limits: null }, '/api/commands': [], '/api/me': { role: 'admin', name: 'boss' }, '/api/pending': { items: [] },
  };
  const touch = viewport.width < 600;
  const ctx = await stubbedContext(browser, answers, posts, viewport, { hasTouch: touch, isMobile: touch });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#permission:not(.hidden)', { timeout: 6000 });
  await hideConnection(page);
  return { ctx, page, errors, answered: () => posts.filter(([m, p]) => m === 'POST' && p.includes('/api/permission/')) };
}
const buttons = (page) => page.locator('#permission .buttons button:visible').allTextContents();

for (const [w, view] of VIEWPORTS) {
  for (const [language, want] of Object.entries(TEXTS)) {
    const { ctx, page, errors } = await open(view, language);
    await page.waitForFunction((title) => document.querySelector('#permission-title')?.textContent === title, want.title, { timeout: 4000 }).catch(() => {});
    ok(await page.locator('#permission-title').textContent() === want.title, `${w} ${language}: the title asks about the skill`);
    const text = await page.locator('#permission-description').textContent();
    ok(text.includes('claude-api') && text.includes(want.size), `${w} ${language}: the text names the skill and its size`, text);
    ok(JSON.stringify(await buttons(page)) === JSON.stringify(want.buttons), `${w} ${language}: three answers and no wide grant`, JSON.stringify(await buttons(page)));
    ok(!await page.locator('#permission-machine').isVisible(), `${w} ${language}: no machine, the skill runs nowhere`);
    const card = await page.locator('#permission .window-card').boundingBox();
    ok(card.x >= 0 && card.x + card.width <= view.width, `${w} ${language}: the window fits the screen`);
    ok(!errors.length, `${w} ${language}: no script errors`, errors.join(' | '));
    await page.screenshot({ path: shotPath(`skill-gate-${w}-${language}.png`) });
    await ctx.close();
  }
  for (const [button, body] of [['#deny', { allow: false, rule: null }], ['#allow', { allow: true, rule: null }], ['#allow-skill', { allow: true, rule: 'skill' }]]) {
    const { ctx, page, answered } = await open(view, 'en');
    await page.waitForTimeout(700); // the buttons answer only after a moment on screen
    await page.locator(button).scrollIntoViewIfNeeded();
    const b = await page.locator(button).boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForFunction(() => document.querySelector('#permission-title')?.textContent === 'Permission requested', null, { timeout: 4000 }).catch(() => {});
    const [post] = answered();
    ok(answered().length === 1 && post[1].endsWith('/p1') && JSON.stringify(JSON.parse(post[2])) === JSON.stringify(body), `${w} ${button} answers the question`, JSON.stringify(answered()));
    const after = await buttons(page);
    ok(TEXTS.en.after.every((x, i) => after[i] === x) && !after.includes('Always load in this chat') && after.some((x) => /full auto/.test(x)), `${w} ${button}: the ordinary question after it has its own buttons`, JSON.stringify(after));
    await ctx.close();
  }
}
await browser.close();
finish();
