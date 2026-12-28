// A finished stub chat for browser tests that only need the page: the API answers and one page per width.
import { loadChromium, reporter, stubbedContext, stubConversation, watchProblems } from './browser.mjs';

// `rows` = the chat list as [id, title]; c1 is the open chat and shows `messages`.
export function plainChatApi({ messages = [], rows = [['c1', 'Stub chat']], answers = {} } = {}) {
  const now = Date.now();
  return {
    '/api/conversations': { conversations: rows.map(([id, title]) => ({ id, title, status: 'done', created: now, updated: now, fixed: 0, archived: 0 })), archived: 0, more: false },
    '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
    '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
    '/api/usage': { limits: null }, '/api/commands': [], '/api/me': {}, ...answers,
  };
}

// Runs `check` on desktop and phone width against that API, reports script errors and ends the test.
export async function onBothWidths(api, check) {
  const chromium = await loadChromium();
  const { ok, finish } = reporter();
  const browser = await chromium.launch();
  for (const [name, viewport] of [['desktop', { width: 1000, height: 700 }], ['phone', { width: 360, height: 640 }]]) {
    const ctx = await stubbedContext(browser, api, [], viewport);
    const page = await ctx.newPage();
    const problems = watchProblems(page);
    await page.goto('http://stub.test/#g=c1');
    await check({ page, name, ok });
    ok(problems.length === 0, `${name}: no script errors`, problems.join(' | ').slice(0, 200));
    await ctx.close();
  }
  await browser.close();
  finish();
}
