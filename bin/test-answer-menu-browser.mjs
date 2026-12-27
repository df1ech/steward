#!/usr/bin/env node
// The buttons under an answer: in the bar on a wide screen, behind one "⋯" button on a phone, so that bar is one line.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, openStubChat } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const chat = { id: 'c1', title: 'Answer menu', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', model: 'm', model_choice: '', effort: '', tokens: 0, context: 0, cost: 0, threshold: 0 };
const routes = {
  '/api/conversations': { conversations: [{ id: 'c1', title: chat.title, status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: chat, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [
    { id: 1, role: 'assistant', text: 'A short answer.', time: now - 1000, model: 'claude-sonnet-5-6', effort: 'medium', details: { uuid: 'a1' } }] },
  '/api/conversations/c1/later': { items: [] },
  '/api/issues/config': { enabled: true, repos: [] },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/chat-profiles': { profiles: [] },
};
const browser = await chromium.launch();
for (const [name, viewport] of [['desktop', { width: 1100, height: 800 }], ['phone', { width: 360, height: 700 }]]) {
  const ctx = await stubbedContext(browser, routes, [], viewport);
  const page = await ctx.newPage();
  const errors = await openStubChat(page);
  const bar = page.locator('[data-id="1"] > .bar');
  await bar.getByText('Copy the whole answer').waitFor({ state: 'attached' });
  const more = bar.locator('.answer-more');
  const labels = [/Fork/, /Check/, /Report bug/, /Copy the whole answer/];
  const visible = async () => (await Promise.all(labels.map((l) => bar.getByRole('button', { name: l }).or(bar.locator('button', { hasText: l })).first().isVisible()))).filter(Boolean).length;
  if (name === 'desktop') {
    ok(!(await more.isVisible()) && await visible() === 4, 'desktop: the four buttons stay in the bar');
  } else {
    ok(await more.isVisible() && await visible() === 0, 'phone: the buttons are behind the menu button');
    const height = (await bar.boundingBox()).height;
    ok(height < 40, 'phone: the bar is one line', `${Math.round(height)}px`);
    await more.click();
    ok(await visible() === 4, 'phone: the menu shows all four buttons');
    const onTop = await bar.locator('.answer-menu button').evaluateAll((all) => all.every((b) => {
      const r = b.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b;
    }));
    ok(onTop, 'phone: no menu item is clipped or covered');
    if (process.env.ANSWER_MENU_SHOT) await page.screenshot({ path: process.env.ANSWER_MENU_SHOT });
    await page.keyboard.press('Escape');
    ok(await visible() === 0, 'phone: Escape closes the menu');
    await more.click();
    await page.mouse.click(5, 300);
    ok(await visible() === 0, 'phone: a click outside closes the menu');
  }
  ok(errors.length === 0, `${name}: no script errors`, errors.join(' | '));
  await ctx.close();
}
await browser.close();
finish();
