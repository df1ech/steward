#!/usr/bin/env node
// Browser test of the Edit diff repair (#137, issue 169): the real line number of the change and expandable context from
// the recorded details.context; an old row without it keeps the numbering from 1; the Write diff stays as it was.
// requires: playwright
import './fixtures/env.mjs';
import fs from 'node:fs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const line = (n) => `line ${n}: alpha beta gamma delta`;
const act = (id, tid, tool, input, text, dt, extra = {}) => ({ id, role: 'action', text, time: now - dt, details: { tool, input, machine: 'local', tool_use_id: tid, ...extra } });
const res = (id, tid, text, dt) => ({ id, role: 'result', text, time: now - dt, details: { tool_use_id: tid, error: false } });
const edit = { file_path: '/opt/x/big.txt', old_string: line(50), new_string: line(50).replace('beta', 'BETA') };
const context = { start: 50, before: Array.from({ length: 10 }, (_, i) => line(40 + i)), after: Array.from({ length: 10 }, (_, i) => line(51 + i)) };
const messages = [
  { id: 'u0', role: 'user', text: 'go', time: now - 20000 },
  act('a1', 'T1', 'Edit', edit, 'Edit big.txt', 19000, { context }),
  res('r1', 'T1', 'ok', 18900),
  act('a2', 'T2', 'Edit', edit, 'Edit old row', 18000), // recorded before the field existed
  res('r2', 'T2', 'ok', 17900),
  act('a3', 'T3', 'Write', { file_path: '/opt/x/new.txt', content: 'a\nb\nc' }, 'Write new.txt', 17000, { formerly: '' }),
  res('r3', 'T3', 'ok', 16900),
];
const chat = { conversation: { ...stubConversation }, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages };
const list = { conversations: [{ ...stubConversation, status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false };
const api = { '/api/conversations': list, '/api/conversations/c1': chat, '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } }, '/api/usage': { limits: null } };
const browser = await chromium.launch();
fs.mkdirSync('shots', { recursive: true });
for (const [name, viewport] of [['desktop', { width: 1000, height: 800 }], ['phone', { width: 360, height: 700 }]]) {
  const ctx = await stubbedContext(browser, api, [], viewport);
  const errors = [];
  const page = await ctx.newPage().then((pg) => pg.on('pageerror', (e) => errors.push(e.message)) || pg);
  await page.goto('http://stub.test/#g=c1', { waitUntil: 'load' });
  await page.locator('#messages .message').first().waitFor({ timeout: 5000 }).catch(() => {});
  await page.evaluate(() => document.getElementById('messages').classList.add('view-extended'));
  const row = (id) => page.locator(`#messages .message.action[data-id="${id}"]`);
  ok(errors.length === 0, `${name}: no script errors`, errors.join(' | ').slice(0, 200));
  // Since #138 the tool rows of a finished turn sit in a folded work block; open it first (no-op without one).
  await page.evaluate(() => { for (const d of document.querySelectorAll('#messages details.work-fold')) /** @type {HTMLDetailsElement} */ (d).open = true; });
  for (const id of ['a1', 'a2', 'a3']) await row(id).locator('summary').click();
  const numbers = async (id, cls) => row(id).locator(`.diff .r.${cls} .n`).allTextContents();
  ok((await numbers('a1', 'min')).join() === '50,' && (await numbers('a1', 'plus')).join() === ',50', `${name}: Edit diff shows line number 50`, JSON.stringify([await numbers('a1', 'min'), await numbers('a1', 'plus')]));
  ok((await numbers('a1', 'same')).slice(0, 6).join() === '47,47,48,48,49,49', `${name}: three context lines before the change are numbered 47-49`, JSON.stringify((await numbers('a1', 'same')).slice(0, 6)));
  const fold = row('a1').locator('.diff button.skipped').first();
  ok(/7 unchanged lines/.test(await fold.textContent()), `${name}: earlier context is a fold`, await fold.textContent());
  await fold.click();
  ok((await row('a1').locator('.diff .r.same .n').first().textContent()) === '40', `${name}: unfolding shows lines from 40`);
  ok(await row('a1').locator('.diff .r.same .x').last().textContent() === `  ${line(53)}` && await row('a1').locator('.diff button.skipped').count() === 1, `${name}: context after the change is there too, folded after three lines`);
  ok((await numbers('a2', 'min')).join() === '1,' && await row('a2').locator('.diff .r.same').count() === 0, `${name}: an old row without context keeps numbering from 1`);
  ok((await row('a3').locator('.diff .r.plus .n:nth-child(2)').allTextContents()).join('|') === '1|2|3', `${name}: Write diff unchanged (1-3)`, JSON.stringify(await row('a3').locator('.diff .r.plus .n').allTextContents()));
  await page.screenshot({ path: `shots/tool-view-repair-${name}.png` });
  await ctx.close();
}
await browser.close();
finish();
