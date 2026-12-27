#!/usr/bin/env node
// Browser test of the code review page (public/code-review.html + public/js/code-review.js) against a stub API:
// unavailable / not admin, permission per project, confirmation (files, skipped files, estimate, never-sent list, repo),
// progress per call, result by severity with triage + ticket link, "Make a ticket anyway", untrusted text (no script, no
// javascript: link), history, menu item, no horizontal overflow on a phone. Skipped (exit 77) without playwright.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, staticResponse, reporter } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const proj = (extra) => ({ id: 'steward', label: 'Steward', source: 'copy', repo: 'projecten/steward', consent: null, present: true, tickets: null, ...extra });
const overview = (extra, p) => ({ available: true, busy: null, projects: [proj(p), { id: 'tools', label: 'Tools', source: 'git', repo: null, consent: { by: 'admin', at: '2026-12-01T10:00:00Z' }, present: true, tickets: 'no-repo' }], perDay: 3, usedToday: 1, callsMax: 6, ticketsMax: 15, neverSent: ['.env files, keys, certificates, tokens, credentials'], ...extra });
const PREVIEW = { project: 'steward', range: 'version 1.54 (copy diff)', files: [{ path: 'lib/a.js', status: 'changed', lines: 12 }], skipped: [{ path: 'tests/x/fixtures/t.js', reason: 'opt-out' }], estimate: { calls: 2, bytes: 5000, tokens: 40000, quotaPercent: 0.7 }, callsMax: 6, tooLarge: false, repo: 'projecten/steward', tickets: null, consent: null, neverSent: ['.env files, keys, certificates, tokens, credentials'], perDay: 3, usedToday: 1 };
const finding = (n, sev, verdict, extra) => ({ n, part: 1, file: 'lib/a.js', line: 10 + n, severity: sev, category: 'bug', klass: sev === 'low' ? 'nit' : 'bug', title: `Finding ${n}`, failure_scenario: 'Input **x** fails', suggestion: 'Check it', triage: { verdict, reason: `because ${n}` }, ticket: null, ...extra });
const REVIEW = { id: '20261223T100000000Z-abc123', project: 'steward', state: 'done', phase: null, result: 'done', reason: null, started: Date.now() - 90000, ended: Date.now(), range: 'version 1.54 (copy diff)', verdict: 'bug', files: [{ path: 'lib/a.js', status: 'changed', lines: 12 }], skipped: [], tokens: { gemini: 41000, claude: 9000 }, tickets: { created: 1, error: null },
  parts: [{ n: 1, files: ['lib/a.js'], bytes: 1, status: 'done' }, { n: 2, files: ['lib/b.js'], bytes: 1, status: 'failed', reason: 'quota' }],
  findings: [
    finding(1, 'high', 'confirmed', { title: 'Real <img src=x onerror="window.__xss=1"> bug', failure_scenario: '<script>window.__xss=2</script> crashes', ticket: { action: 'created', number: 7, url: 'https://git.example/projecten/steward/issues/7' } }),
    finding(5, 'critical', 'confirmed'),
    finding(2, 'medium', 'unsure'),
    finding(3, 'low', 'false-positive', { ticket: null }),
    finding(4, 'low', 'confirmed', { ticket: { action: 'created', number: 8, url: 'javascript:window.__xss=3' } }),
  ] };
const running = { ...REVIEW, state: 'running', phase: 'review', result: null, ended: null, started: Date.now() - 65000, verdict: null, findings: [], parts: [{ n: 1, files: [], bytes: 1, status: 'done' }, { n: 2, files: [], bytes: 1, status: 'running' }] };
let mode = 'ok', calls = [], review = structuredClone(REVIEW), runningNow = false, consentGiven = false, slowPreview = 0, refuseStart = false;

const browser = await chromium.launch();
async function open(width, m, hash = '', pagePath = '/code-review') {
  mode = m; calls = []; review = structuredClone(REVIEW); runningNow = false; consentGiven = false;
  if (m === 'closed') review.findings[0].ticket = { action: 'closed-duplicate', number: 7, url: 'https://git.example/projecten/steward/issues/7' };
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a flat route table for the stub API
  await ctx.route('**/*', async (r) => {
    const req = r.request(), u = new URL(req.url()), p = u.pathname, method = req.method();
    const json = (o, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o) });
    if (p === '/api/settings') return json({ language: 'en' });
    if (p === '/api/me') return json({ role: m === 'user' ? 'user' : 'admin' });
    if (p === '/api/code-review/available') { calls.push(['available']); return json({ available: m !== 'off' }); }
    if (p === '/api/code-review' && method === 'GET') {
      if (mode === 'forbidden') return json({ error: 'Admin only' }, 403);
      if (mode === 'off') return json({ available: false });
      return json(overview({ busy: runningNow ? { project: 'steward', id: REVIEW.id } : null }, { consent: consentGiven ? { by: 'admin', at: '2026-12-23T10:00:00Z' } : null }));
    }
    if (p === '/api/code-review/preview') { calls.push(['preview', req.postData()]); await new Promise((ready) => { setTimeout(ready, slowPreview); }); return json({ digest: `digest of ${req.postData()}`, ...PREVIEW, consent: consentGiven ? { by: 'admin' } : null }); }
    if (p === '/api/code-review/start') { calls.push(['start', req.postData()]); if (refuseStart) return json({ error: 'This is not what you checked.' }, 409); runningNow = true; return json({ id: REVIEW.id, state: 'running' }, 202); }
    if (p.endsWith('/consent')) { calls.push(['consent', req.postData()]); consentGiven = JSON.parse(req.postData()).allow; return json({ consent: consentGiven ? { by: 'admin', at: '2026-12-23T10:00:00Z' } : null }); }
    if (p.endsWith('/versions')) return json({ kind: 'copy', live: '1.54', versions: ['1.54', '1.53'] });
    if (p.endsWith('/cancel')) { calls.push(['cancel']); return json({ cancelling: true }); }
    if (/\/findings\/\d+\/ticket$/.test(p)) { calls.push(['ticket', p]); const n = Number(p.match(/findings\/(\d+)/)[1]); review.findings[n - 1].ticket = { action: 'created', number: 9, url: 'https://git.example/projecten/steward/issues/9' }; return json({ finding: n, ticket: review.findings[n - 1].ticket }); }
    if (p.endsWith('/reviews')) return json({ reviews: [{ id: REVIEW.id, project: 'steward', started: REVIEW.started, range: REVIEW.range, state: 'done', verdict: 'bug', result: 'done', findings: 4, tickets: 2 }] });
    if (p.includes('/reviews/')) return json(runningNow ? running : review);
    if (p.startsWith('/api/')) return json({});
    const s = staticResponse(p === '/code-review' ? '/code-review.html' : p === '/workplans' ? '/workplans.html' : p);
    if (s) return r.fulfill(s);
    r.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto(`http://steward.test${pagePath}${hash}`);
  await page.waitForTimeout(700);
  return { page, ctx };
}

{ // unavailable and not admin
  let o = await open(1000, 'off');
  ok(await o.page.isVisible('#unavailable') && !(await o.page.isVisible('#cr-main')), 'not set up: message, no form');
  await o.ctx.close();
  o = await open(1000, 'forbidden');
  ok(/admin/i.test(await o.page.textContent('#unavailable')) && !(await o.page.isVisible('#cr-main')), 'not admin: message, no form');
  await o.ctx.close();
}
{ // permission, confirmation, start
  const { page, ctx } = await open(1000, 'ok');
  ok(await page.isVisible('#cr-main') && (await page.$$eval('#project option', (o) => o.length)) === 2, 'projects listed');
  ok(await page.isVisible('#consent-allow') && !(await page.isVisible('#consent-withdraw')), 'no permission yet: allow button shown');
  ok(/projecten\/steward/.test(await page.textContent('#project-info')), 'ticket repository shown');
  ok((await page.$$eval('#scope-kind option', (o) => o.map((x) => x.value))).join() === 'last,version,path', 'copy project: last / version / path');
  await page.click('#preview'); await page.waitForTimeout(400);
  const t = await page.textContent('#confirm-box');
  ok(/1 file\(s\) would be reviewed in 2 Gemini call\(s\)/.test(t) && /40\.0k tokens/.test(t) && /0\.7%/.test(t), 'confirmation: calls, tokens, quota', t.slice(0, 160));
  ok(/\.env files/.test(t) && /projecten\/steward/.test(t) && /not been allowed/.test(t), 'confirmation: never-sent list, repo, no permission yet');
  ok(await page.$eval('#start', (b) => b.disabled), 'start disabled without permission');
  await page.click('details.cr-details > summary:has-text("not sent")'); await page.waitForTimeout(200);
  ok(/not sent|opted out/.test(await page.textContent('#confirm-box')) && /file opted out/.test(await page.textContent('#confirm-box')), 'skipped files with the reason');
  await page.click('#consent-allow'); await page.waitForTimeout(400);
  ok(calls.some((c) => c[0] === 'consent' && JSON.parse(c[1]).allow === true) && await page.isVisible('#consent-withdraw'), 'permission is stored per project');
  await page.click('#preview'); await page.waitForTimeout(400);
  ok(!(await page.$eval('#start', (b) => b.disabled)), 'start enabled after permission');
  await page.click('#start'); await page.waitForTimeout(900);
  const st = calls.find((c) => c[0] === 'start');
  ok(st && JSON.parse(st[1]).confirm === true && JSON.parse(st[1]).scope.kind === 'last', 'start posts confirm and the range');
  ok(await page.isVisible('#run-box') && /Gemini is reading/.test(await page.textContent('#run-body')) && /Call 2 · busy/.test(await page.textContent('#run-body')), 'progress per call', (await page.textContent('#run-body')).slice(0, 150));
  ok(/1:0\d|1:1\d/.test(await page.textContent('#run-body')), 'elapsed time');
  await page.click('#cancel-run'); await page.waitForTimeout(300);
  ok(calls.some((c) => c[0] === 'cancel'), 'stop posts cancel');
  await ctx.close();
}
for (const w of [1000, 390]) { // #335: what is sent is what the confirmation showed
  const { page, ctx } = await open(w, 'ok');
  const shownBox = () => page.isVisible('#confirm-box');
  consentGiven = true;
  await page.selectOption('#scope-kind', 'path');
  await page.fill('#scope-path', 'docs/');
  await page.click('#preview'); await page.waitForTimeout(300);
  ok(await shownBox(), `${w}: the check of docs/ is shown`);
  await page.fill('#scope-path', ''); await page.waitForTimeout(100);
  ok(!(await shownBox()), `${w}: changing the path closes the confirmation`);
  await page.fill('#scope-path', 'docs/');
  slowPreview = 500;
  await page.click('#preview'); await page.fill('#scope-path', 'lib/'); await page.waitForTimeout(900);
  ok(!(await shownBox()), `${w}: a late answer about another path is not shown`);
  await page.click('#preview');
  await page.selectOption('#project', { index: 1 }); await page.waitForTimeout(900);
  ok(!(await shownBox()), `${w}: a late answer about another project is not shown`);
  await page.selectOption('#project', { index: 0 });
  slowPreview = 0;
  await page.selectOption('#scope-kind', 'path'); await page.fill('#scope-path', 'docs/');
  await page.click('#preview'); await page.waitForTimeout(300);
  await page.evaluate(() => { /** @type {HTMLInputElement} */ (document.getElementById('scope-path')).value = ''; }); // without an event
  refuseStart = true;
  await page.click('#start'); await page.waitForTimeout(400);
  const sent = JSON.parse(calls.filter((c) => c[0] === 'start').at(-1)[1]);
  ok(sent.scope.path === 'docs/' && sent.project === 'steward' && sent.digest?.includes('docs/'), `${w}: start sends the checked range and its digest, not the form`, JSON.stringify(sent));
  ok(!(await shownBox()) && !(await page.isVisible('#run-box')) && /not what you checked/.test(await page.textContent('#notification')), `${w}: refused by the server: message, and check again`);
  refuseStart = false;
  await ctx.close();
}
for (const w of [1000, 390]) { // result
  const { page, ctx } = await open(w, 'ok', `#steward/${REVIEW.id}`);
  const t = await page.textContent('#result-body');
  ok(/Bug found/.test(t) && /Not everything was reviewed/.test(t) && /quota used up/.test(t), `${w}: verdict and the unreviewed part`);
  ok(await page.$('.cr-sev.sev-high') && await page.$('.cr-sev.sev-medium') && await page.$('.cr-sev.sev-low'), `${w}: grouped by severity`);
  const order = await page.$$eval('.cr-sev', (e) => e.map((x) => x.textContent.split(' ')[0]));
  ok(order.join() === 'Critical,High,Medium,Low', `${w}: critical first, in a labelled group`, order.join());
  ok(/because 2/.test(t) && /unsure/.test(t) && /false positive/.test(t), `${w}: triage result and reason`);
  const link = await page.$('a[href="https://git.example/projecten/steward/issues/7"]');
  ok(!!link && /#7/.test(await link.textContent()), `${w}: ticket link`);
  ok(!(await page.$('a[href^="javascript"]')), `${w}: javascript: link is not a link`);
  ok(!(await page.evaluate(() => /** @type {Window & { __xss?: unknown }} */ (window).__xss)) && !(await page.$('#result-body script')) && !(await page.$('#result-body img')), `${w}: untrusted text is sanitised`);
  ok((await page.$$('button:has-text("Make a ticket anyway")')).length === 2, `${w}: button only for unsure and false positive`);
  await page.click('button:has-text("Make a ticket anyway") >> nth=0'); await page.waitForTimeout(500);
  ok(calls.some((c) => c[0] === 'ticket' && /findings\/2\/ticket$/.test(c[1])) && await page.$('a[href$="/issues/9"]'), `${w}: ticket made afterwards, link shown`);
  ok((await page.$$('#history button')).length === 1, `${w}: history lists the review`);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(over <= 1, `${w}: no horizontal overflow`, String(over));
  await page.screenshot({ path: `/tmp/code-review-${w}.png`, fullPage: true });
  await ctx.close();
}
{ // menu item on another page, a review that is already running is picked up
  let o = await open(1000, 'ok', '', '/workplans');
  ok(await o.page.$('#menu-list a[href="/code-review"]'), 'menu item appears on other pages when available');
  await o.ctx.close();
  o = await open(1000, 'off', '', '/workplans');
  ok(!(await o.page.$('#menu-list a[href="/code-review"]')), 'no menu item when not available');
  await o.ctx.close();
  o = await open(1000, 'user', '', '/workplans');
  ok(!(await o.page.$('#menu-list a[href="/code-review"]')) && !calls.some((c) => c[0] === 'available'), '#572: another role is not even asked');
  await o.ctx.close();
  for (const w of [1280, 375]) {
    o = await open(w, 'closed', `#steward/${REVIEW.id}`);
    await o.page.waitForSelector('button:has-text("Make a ticket anyway")');
    const over = await o.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok((await o.page.$$('button:has-text("Make a ticket anyway")')).length === 3 && over <= 1, `${w}: #421: a closed duplicate can still get a ticket by hand`);
    await o.ctx.close();
  }
}
await browser.close();
finish();
