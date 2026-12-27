// Shared by the browser tests of the turn structure (test-turn-view-browser, test-turn-repair-browser): a stubbed chat
// with given messages, optionally streamed over SSE, and helpers to open it and collect page errors.
import fs from 'node:fs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './browser.mjs';

export const chromium = await loadChromium();
const { ok: report, finish: end } = reporter();
const failed = [];
export const ok = (c, name, extra = '') => { if (!c) failed.push(`${name} — ${extra}`.slice(0, 200)); report(c, name, extra); };
export const finish = () => { for (const f of failed) console.log(`FAILED: ${f}`); end(); }; // the runner only shows the last lines
export const now = Date.now();
export const act = (id, tid, tool, input, text, dt) => ({ id, role: 'action', text, time: now - dt, details: { tool, input, machine: 'local', tool_use_id: tid } });
export const res = (id, tid, text, dt, error = false) => ({ id, role: 'result', text, time: now - dt, details: { tool_use_id: tid, error } });
export const api = (msgs, status = 'done', taskList = []) => ({
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: taskList, todos: [], status, activity: status === 'busy' ? 'working' : '', queue: [], permissions: [], messages: msgs },
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status, created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  ...Object.fromEntries(['/api/me', '/api/usage', '/api/window-ticket'].map((p) => [p, p === '/api/usage' ? { limits: null } : p === '/api/me' ? {} : { ticket: 'x' }])),
  '/api/commands': [], '/api/search': { conversations: [], messages: [] },
});
// `events` = [[name, data]] delivered once over /api/stream (the messages twice, like a reconnect replay).
export async function context(browser, answers, viewport, { events = null, collapse = null } = {}) {
  const sse = (name, id, data) => `event: ${name}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;
  const all = events ? [...events, ...events.filter(([n]) => n === 'message')] : [];
  const stream = events ? sse('hello', 1, {}) + all.map(([n, d], i) => sse(n, i + 2, { conversation: 'c1', ...d })).join('') : '';
  const ctx = await stubbedContext(browser, answers, [], viewport, stream);
  if (collapse !== null) await ctx.addInitScript((v) => localStorage.setItem('steward-collapse-turns', v), collapse);
  return ctx;
}
// Script and console errors of a page, collected in the returned array (the failed-resource noise of the stub is ignored).
export const watch = (page) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  return errors;
};
export const open = async (ctx, view = 'view-extended') => {
  const page = await ctx.newPage();
  const errors = watch(page);
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('#messages .message, #messages .work', { timeout: 5000 }).catch(() => {});
  await page.evaluate((v) => { document.getElementById('messages').className = `messages ${v}`; }, view);
  return { page, errors };
};

// Desktop and phone, and a launched browser with the folder for the screenshots.
export const VIEWPORTS = [['desktop', { width: 1000, height: 800 }], ['phone', { width: 360, height: 700 }]];
export async function launch() { fs.mkdirSync('shots', { recursive: true }); return chromium.launch(); }
