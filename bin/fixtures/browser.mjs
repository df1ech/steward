// Shared set-up of the browser tests (playwright is optional: without it a test skips with exit 77, which
// bin/run-tests.mjs reports as skipped).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { SHARED_WITH_BROWSER } from '../../lib/static-cache.js';
import { cspFor } from '../../lib/csp.js';
import { VENDOR } from '../../lib/vendor.js';

export const appRoot = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
export const publicRoot = path.join(appRoot, 'public');
const MIME = { '.mjs': 'text/javascript', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/json' };

// Where a screenshot goes: never into the tree, or the gate stamp of a green run is lost (#726).
export function shotPath(name) {
  const dir = path.resolve(process.env.STEWARD_SHOTS_DIR || path.join(os.tmpdir(), `steward-shots-${process.getuid?.() ?? 0}`));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

const PLAYWRIGHT = 'playwright'; // a variable: the package is optional, the type checker must not look for it
export async function loadChromium() {
  try { return createRequire(`${process.cwd()}/`)('playwright').chromium; } catch { /* try the ESM resolution next */ }
  try { return (await import(PLAYWRIGHT)).chromium; } catch { console.log('SKIP playwright not installed'); process.exit(77); }
}

// Fulfils a static file of public/ (page, /static/... or the vendor libraries from node_modules); null if there is none.
// Like the server, every response carries the Content-Security-Policy of its path (an inline <script> must fail in a
// test too); { csp: false } leaves it out, for screenshot comparisons against code that predates the header.
export function staticResponse(pathname, { csp: withCsp = true } = {}) {
  let p = pathname;
  if (p.startsWith('/static/vendor/')) {
    const v = VENDOR[p.slice('/static/vendor/'.length)];
    if (v) return { status: 200, contentType: v.endsWith('.css') ? 'text/css' : 'application/javascript', body: fs.readFileSync(path.join(appRoot, 'node_modules', v)) };
    // A library vendored under public/vendor/<name>/ (deeper than the single-name route of server.js) is a static file.
    if (p.slice('/static/vendor/'.length).includes('/')) return staticFile(p.slice('/static'.length), pathname, withCsp);
    return { status: 404, body: '' };
  }
  if (Object.hasOwn(SHARED_WITH_BROWSER, p)) return { status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(appRoot, SHARED_WITH_BROWSER[p])) };
  if (p === '/') p = '/app.html'; else if (!path.extname(p) && !p.startsWith('/static/') && fs.existsSync(path.join(publicRoot, `${p}.html`))) p += '.html'; // /terminal, /status: like the server
  else if (p.startsWith('/static/')) p = p.slice('/static'.length);
  return staticFile(p, pathname, withCsp);
}
function staticFile(p, pathname, withCsp) {
  const f = path.join(publicRoot, p);
  if (!f.startsWith(publicRoot + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return null;
  const page = path.extname(f) === '.html'; // the header only matters on documents
  return { status: 200, contentType: MIME[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f), ...(page && withCsp ? { headers: { 'Content-Security-Policy': cspFor(pathname) } } : {}) };
}

// The conversation row of the stub chat API (/api/conversations/c1) in the browser tests that need one.
export const stubConversation = { id: 'c1', title: 'Stub chat', level: 'ask', switches: '{}', model: 'claude-sonnet-5-6', model_choice: 'auto', effort: '', rules: '[]', context_info: 'null', tokens: 10, context: 10, cost: 0, threshold: 0 };

// A browser context whose network is a stub API (path → JSON; /api/stream is refused, writes land in `posts`) plus the
// real files of public/ with their Content-Security-Policy.
// `extra` = optional text of one /api/stream answer (server-sent events), delivered once; later connects are refused.
// Or an object: its `stream` is that text and the other keys go to newContext (e.g. hasTouch/isMobile for touch events).
// Both forms stay accepted because tests from different branches call it either way.
/** @param {any} browser @param {Record<string, any>} answers @param {any[]} posts @param {any} viewport @param {string | Record<string, any>} [extra] */
export async function stubbedContext(browser, answers, posts, viewport, extra = '') {
  const { stream = '', ...options } = typeof extra === 'string' ? { stream: extra } : extra;
  const ctx = await browser.newContext({ viewport, ...options });
  let served = false;
  await ctx.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api/stream') {
      if (!stream || served) return r.abort();
      served = true;
      return r.fulfill({ status: 200, contentType: 'text/event-stream', body: stream });
    }
    if (r.request().method() !== 'GET') posts.push([r.request().method(), p, r.request().postData() || '']);
    if (p.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answers[p] ?? {}) });
    return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  });
  return ctx;
}

// Collects script errors and Content-Security-Policy violations of a page (the aborted event stream is not one).
export function watchProblems(page) {
  const problems = [];
  page.on('pageerror', (e) => problems.push(`script: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|violates|Refused/i.test(m.text())) problems.push(m.text()); });
  return problems;
}

export function reporter() {
  let good = 0, bad = 0;
  return {
    ok(condition, name, extra = '') { if (condition) good++; else bad++; console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); },
    finish() {
      console.log(`${good} ok, ${bad} failed`);
      if (!good && !bad) console.log('FAIL no check ran');
      process.exit(bad || !good ? 1 : 0);
    },
  };
}
// reporter() that repeats the failed checks at the end: the test runner only shows the last lines of the output.
export function listingReporter(width = 900) {
  const { ok: report, finish: end } = reporter();
  const failed = [];
  return {
    ok(condition, name, extra = '') { if (!condition) failed.push(`${name} — ${extra}`.slice(0, width)); report(condition, name, extra); },
    finish() { for (const f of failed) console.log(`FAILED: ${f}`); end(); },
  };
}

// A JSON answer for a stubbed route.
// Routes a context to a stub API: static files from public/, the event stream aborted, every non-GET API call recorded in
// `calls` as [method, path, body], the rest answered by answer(req, path) → { status, body }.
export async function routeApi(ctx, calls, answer) {
  await ctx.route('**/*', (r) => {
    const req = r.request(), p = new URL(req.url()).pathname;
    if (p === '/api/stream') return r.abort();
    if (req.method() !== 'GET') calls.push([req.method(), p, req.postData() || '']);
    if (!p.startsWith('/api/')) return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
    return r.fulfill({ contentType: 'application/json', ...answer(req, p) });
  });
}
// The stub has no live stream, so the 'connection lost' bar would cover the buttons. CSSOM, not a <style> tag: the CSP
// of the page refuses inline styles.
export const hideConnection = (page) => page.evaluate(() => /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#connection, .connection')).forEach((e) => { e.style.setProperty('display', 'none', 'important'); }));
// Opens the stubbed chat page of conversation `id` and waits for its first user message; returns the array that collects
// the script errors of the page.
export async function openStubChat(page, id = 'c1') {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://stub.test/#g=${id}`);
  await hideConnection(page);
  await page.waitForSelector('#messages .message.user', { timeout: 5000 }).catch(() => { /* the checks of the test report it */ });
  return errors;
}
export const json = (body) => ({ status: 200, contentType: 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body) });
// The routes every app-shell page asks for (sidebar, bell, commands); other /api/ routes get an empty object and
// everything else is served from public/ (null). Tests answer their own routes first and fall back to this.
export function shellAnswer(p) {
  if (p === '/api/conversations') return json({ conversations: [] }); // the sidebar page (?view=active)
  if (p === '/api/pending') return json({ items: [] }); // the bell filters .items
  if (p === '/api/commands') return json([]);
  return p.startsWith('/api/') ? json({}) : null;
}
// An empty 200 for files the stub does not know (fonts, icons), so they cause no console errors.
export const EMPTY_MISSING = { status: 200, contentType: 'text/plain', body: '' };
/** @type {Array<[string, { width: number, height: number }]>} */
export const VIEWPORTS = [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 780 }]];
// Runs check(page, name, viewport) on a desktop and a phone viewport. answer(request, pathname) stubs the API
// (null = serve the file of public/, else `missing`); init is an optional init script. Every run also checks that
// the page has no horizontal overflow and no page errors.
/**
 * @param {any} chromium
 * @param {Function} ok
 * @param {{ answer: Function, init?: string | null, missing?: { status: number, body: string, contentType?: string } }} options
 * @param {Function} check
 */
export async function onEachViewport(chromium, ok, { answer, init = null, missing = { status: 404, body: '' } }, check) {
  const browser = await chromium.launch();
  for (const [name, viewport] of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport });
    if (init) await ctx.addInitScript(init);
    await ctx.route('**/*', (r) => {
      const p = new URL(r.request().url()).pathname;
      return r.fulfill(answer(r.request(), p) ?? staticResponse(p) ?? missing);
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await check(page, name, viewport);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(over <= 1, `${name}: no horizontal overflow`, String(over));
    ok(!errors.length, `${name}: no page errors`, errors.join('; '));
    await ctx.close();
  }
  await browser.close();
}
