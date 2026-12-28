// Shared by the composer browser tests (test-composer-voice-paste-ref-browser, test-paste-resend-browser): one stub
// chat page with a fixed API, so each test only holds its own checks instead of a copy of this setup.
import { staticResponse, hideConnection } from './browser.mjs';

export function composerStub(browser) {
  const now = Date.now();
  // The fields the chat page reads from a conversation (order differs from test-chat-page on purpose: no copied block).
  const conversation = {
    id: 'c1', title: 'Stub chat', model: 'claude-sonnet-5-6', model_choice: 'auto', effort: '', level: 'ask', switches: '{}', rules: '[]',
    context_info: 'null', threshold: 0, tokens: 10, context: 10, cost: 0,
  };
  const row = (id, title) => ({ id, title, status: 'done', created: now, updated: now, fixed: 0, archived: 0 });
  const api = {
    '/api/conversations': { conversations: [row('c1', 'Stub chat'), row('11111111-1111-1111-1111-111111111111', 'Proxmox backup'), row('22222222-2222-2222-2222-222222222222', 'Grafana panel')], archived: 0, more: false },
    '/api/conversations/c1': { conversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [{ id: 'm1', role: 'user', text: 'Hello stub', time: now - 2000 }] },
    '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
    '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] }, '/api/me': {},
    '/api/voice/status': { enabled: true, maxSeconds: 60 }, '/api/voice/transcribe': { text: 'dictated words' },
  };
  // Every non-GET request the page makes: [method, path, body].
  const posts = [];
  // init: optional function run in the page before its scripts (e.g. a fake microphone).
  async function pageAt(width, { voice = true, init = null } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height: 700 } });
    await ctx.route('**/*', (route) => {
      const req = route.request();
      const where = new URL(req.url()).pathname;
      if (req.method() !== 'GET') posts.push([req.method(), where, req.postData() || '']);
      if (where === '/api/stream') return route.abort(); // no live stream: the page then just shows the loaded state
      if (!where.startsWith('/api/')) return route.fulfill(staticResponse(where) || { status: 200, contentType: 'text/plain', body: '' });
      const body = where === '/api/voice/status' ? { enabled: voice, maxSeconds: 60 } : api[where] ?? {};
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    if (init) await ctx.addInitScript(init);
    const errors = [];
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://stub.test/#g=c1');
    await page.waitForSelector('#messages .message', { timeout: 5000 }).catch(() => { /* checked by the tests */ });
    await hideConnection(page);
    return { ctx, page, errors };
  }
  return { pageAt, posts };
}
