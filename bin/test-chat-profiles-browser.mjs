#!/usr/bin/env node
// Browser test for #125: the chat profiles window on the chat page (public/js/chat-profiles.js) with a stub API:
// the button below "+ New chat", the list, "Start chat" calls apply, saving sends the current level, and the window
// fits the screen. Desktop and phone viewport.
// requires: playwright
// Usage: node bin/test-chat-profiles-browser.mjs
import './fixtures/env.mjs';
import { EMPTY_MISSING, json, loadChromium, onEachViewport, reporter, shellAnswer } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const LIST = [{ id: 4, name: 'Ops checklist', prompt: 'Always answer with a checklist.', model: 'claude-sonnet-5-6', effort: 'low', level: 'read', rules: { 'Proxmox-host': 'read' } }];
const calls = [];
const answer = (req, p) => {
  if (p.startsWith('/api/chat-profiles')) {
    calls.push(`${req.method()} ${p} ${req.postData() || ''}`);
    if (req.method() === 'GET') return json(LIST);
    return json(p.endsWith('/apply') ? { id: 'c-new', clamped: false } : { id: 5, clamped: true });
  }
  // The shape of GET /api/conversations/:id (retrieve in the agent); other chat routes get an empty object.
  if (p === '/api/conversations/c-new') return json({ conversation: { id: 'c-new', title: 'Ops checklist', level: 'read', rules: '{}' }, messages: [], queue: [], permissions: [], tasks: [], todos: [] });
  return shellAnswer(p);
};
await onEachViewport(chromium, ok, { answer, missing: EMPTY_MISSING }, async (page, name, viewport) => {
  await page.goto('http://steward.test/');
  await page.waitForSelector('#profiles-open', { state: 'attached', timeout: 8000 });
  ok(await page.evaluate(() => document.getElementById('new').nextElementSibling?.id === 'profiles-open'), `${name}: the profiles button sits right below "+ New chat"`);
  await page.evaluate(() => document.getElementById('profiles-open').click()); // on the phone the sidebar is folded away
  const entry = page.locator('#profiles [data-profile="4"]');
  await entry.waitFor({ timeout: 3000 });
  const text = await entry.textContent();
  ok(text.includes('Ops checklist') && text.includes('Proxmox-host'), `${name}: the profile is listed with its rules`, text.slice(0, 120));
  const box = await page.locator('#profiles .window-card').boundingBox();
  ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1, `${name}: the window fits the width`, JSON.stringify(box));
  await page.fill('#profile-name', 'Mine');
  await page.locator('#profiles .row button.choice').click();
  await page.waitForFunction(() => document.querySelector('#profiles [role="status"]')?.textContent, null, { timeout: 3000 });
  const post = calls.find((c) => c.startsWith('POST /api/chat-profiles {'));
  ok(post && /"name":"Mine"/.test(post) && /"level":"/.test(post), `${name}: saving sends the name and the current level`, post);
  calls.length = 0;
  await entry.locator('button.choice').click();
  await page.waitForFunction(() => document.getElementById('profiles').classList.contains('hidden'), null, { timeout: 3000 });
  ok(calls.some((c) => c.startsWith('POST /api/chat-profiles/4/apply')), `${name}: "Start chat" applies the profile and closes the window`);
});
finish();
