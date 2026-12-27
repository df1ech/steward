// Stub page for the browser tests of "text, files and actions stay where they belong": a stub API, dialogs and script errors.
import { loadChromium, listingReporter, staticResponse, hideConnection } from './browser.mjs';

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const later = (ms) => new Promise((r) => { setTimeout(r, ms); });

// One request of the page: the static files of public/, else the stub API.
// answer(method, path, body, url) → body | [status, body] | undefined; may be async.
async function serve(r, answer, calls, state) {
  const req = r.request(), u = new URL(req.url()), p = u.pathname, method = req.method();
  if (p === '/api/stream') {
    if (!state.stream) return r.abort();
    const s = state.stream; state.stream = null;
    return r.fulfill({ status: 200, contentType: 'text/event-stream', body: await s });
  }
  if (!p.startsWith('/api/')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  if (method !== 'GET') calls.push([method, p, req.postData() || '']);
  const given = await answer(method, p, req.postData(), u);
  const a = given === undefined ? DEFAULTS[p] || {} : given;
  const [status, body] = Array.isArray(a) && a.length === 2 && typeof a[0] === 'number' ? a : [200, a]; // a list is a body
  return r.fulfill(json(status, body)).catch(() => {});
}
const DEFAULTS = { '/api/settings': { language: 'en' }, '/api/me': { role: 'admin', user: 'ann', passkeys: [] } };

/** @param {any} browser @param {any} viewport @param {string} address @param {Function} answer @param {{ init?: string }} [options] */
async function open(browser, viewport, address, answer, { init } = {}) {
  const ctx = await browser.newContext({ viewport });
  if (init) await ctx.addInitScript(init);
  const calls = [], errors = [], dialogs = [], state = { accept: true, stream: /** @type {Promise<string> | null} */ (null) };
  await ctx.route('**/*', (r) => serve(r, answer, calls, state));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { dialogs.push(d.message()); state.accept ? d.accept() : d.dismiss(); });
  await page.goto(`http://stub.test${address}`);
  await hideConnection(page);
  await page.waitForTimeout(600);
  return { page, ctx, calls, errors, dialogs, state };
}
const done = (ok) => async (o, name) => { ok(!o.errors.length, `${name}: no page errors`, o.errors.join('; ')); await o.ctx.close(); };

const posts = (o, re) => o.calls.filter((c) => c[0] === 'POST' && re.test(c[1]));

// What both test files start with. Exits 77 without playwright.
export async function setup() {
  const chromium = await loadChromium();
  const { ok, finish } = listingReporter(300);
  const browser = await chromium.launch();
  return { ok, later, posts, finish: async () => { await browser.close(); finish(); }, done: done(ok),
    /** @param {any} viewport @param {string} address @param {Function} answer @param {{ init?: string }} [options] */
    open: (viewport, address, answer, options) => open(browser, viewport, address, answer, options) };
}
