#!/usr/bin/env node
// Browser test for the unseen markers, the title count (#88) and the presence report (#85) on the chat page
// (public/js/unseen.js, app-badge.js, presence.js), on a desktop and a phone viewport.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
// Usage: node bin/test-unseen-page.mjs   (PLAYWRIGHT_BROWSERS_PATH / LD_LIBRARY_PATH as needed; NODE_PATH for playwright)
import './fixtures/env.mjs';
import { loadChromium, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const now = Date.now();
const row = (id, title, extra = {}) => ({ id, title, created: now - 9e5, updated: now - 1000, tokens: 0, archived: 0, fixed: 0, planning: null, parent: null, plan_point: null, model_choice: null, fork_type: null, fork_status: null, status: 'done', owner_user_id: 1, ...extra });
const CHATS = [row('alpha', 'Alpha chat'), row('beta', 'Beta plan'), row('beta-1', 'Beta item 1', { parent: 'beta', plan_point: 1 }), row('gamma', 'Gamma chat')];

// The stub API: what the chat page asks for, with a seen set that POST .../seen empties.
function answer(p, seenNow) {
  const marked = /^\/api\/conversations\/([\w-]+)\/seen$/.exec(p);
  if (marked) { seenNow.delete(marked[1]); return { ok: true }; }
  if (p === '/api/chat-seen') return { unseen: [...seenNow], subs: seenNow.has('beta-1') ? { beta: 1 } : {} };
  if (p === '/api/conversations') return { conversations: CHATS, archived: 0, more: false };
  if (p === '/api/pending') return { items: [{ kind: 'permission', conversation: 'gamma', id: 'q1', title: 'Gamma chat', text: 'ls', actions: ['allow', 'deny'] }] };
  const one = /^\/api\/conversations\/([\w-]+)$/.exec(p);
  if (one) {
    const conversation = { ...CHATS.find((c) => c.id === one[1]), level: 'ask', switches: '{}', rules: '[]' };
    return { conversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages: [] };
  }
  if (p === '/api/settings') return { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } };
  return {};
}

async function page(browser, viewport, touch, hash = '') {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  const log = [];
  const seenNow = new Set(['alpha', 'beta-1', 'gamma']);
  await ctx.route('**/*', (r) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    if (p.startsWith('/api/')) {
      if (req.method() !== 'GET') log.push({ method: req.method(), path: p, body: req.postDataJSON?.() ?? null });
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer(p, seenNow)) });
    }
    return r.fulfill(staticResponse(p) || { status: 200, contentType: 'text/plain', body: '' });
  });
  const pg = await ctx.newPage();
  await pg.goto(`http://x.test/${hash}`);
  await pg.waitForTimeout(1500);
  return { ctx, pg, log };
}

const browser = await chromium.launch();
for (const [label, viewport, touch] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 800 }, true]]) {
  // No chat open: alpha, beta-1 and gamma unseen; beta shows 1 unseen sub-chat; 1 waiting in the bell.
  {
    const { ctx, pg } = await page(browser, viewport, touch);
    const st = await pg.evaluate(() => {
      const r = (id) => /** @type {HTMLElement | null} */ (document.querySelector(`.conversation[data-id="${id}"]`));
      const nameW = (id) => getComputedStyle(r(id).querySelector('.name')).fontWeight;
      return { alpha: r('alpha')?.classList.contains('unseen'), gamma: r('gamma')?.classList.contains('unseen'), betaSubs: r('beta')?.dataset.unseenSubs, betaUnseen: r('beta')?.classList.contains('unseen'), weight: r('alpha') ? nameW('alpha') : '', plain: r('beta') ? nameW('beta') : '', title: document.title };
    });
    ok(st.alpha && st.gamma && !st.betaUnseen, `${label}: unseen chats are marked, a seen one is not`, JSON.stringify(st));
    ok(st.betaSubs === '1', `${label}: the plan chat shows its unseen sub-chat count`, String(st.betaSubs));
    ok(Number(st.weight) >= 600 && Number(st.plain) < 600, `${label}: unseen title is bold`, `${st.weight} / ${st.plain}`);
    ok(/^\(4\) /.test(st.title), `${label}: title count = 1 waiting + 3 unseen`, st.title);
    await ctx.close();
  }
  // Chat alpha open: it is marked seen at once, loses its marker, and the presence report names it with an idle time.
  {
    const { ctx, pg, log } = await page(browser, viewport, touch, '#g=alpha');
    const marked = log.filter((x) => x.method === 'POST' && x.path === '/api/conversations/alpha/seen').length;
    ok(marked >= 1, `${label}: the open chat is marked seen`, String(marked));
    await pg.waitForTimeout(600);
    const st = await pg.evaluate(() => ({ alpha: document.querySelector('.conversation[data-id="alpha"]')?.classList.contains('unseen'), title: document.title }));
    ok(st.alpha === false, `${label}: the open chat has no unseen marker`);
    ok(/^\(3\) /.test(st.title), `${label}: the title count drops`, st.title);
    log.length = 0;
    // The first report ran before the chat was open, so the first input in this chat reports at once (no 15 s throttle).
    if (touch) await pg.touchscreen.tap(5, 300); else await pg.mouse.click(5, 300);
    await pg.waitForTimeout(500);
    const pres = log.filter((x) => x.path === '/api/present').map((x) => x.body);
    const last = pres.at(-1);
    ok(last && last.conversation === 'alpha' && typeof last.idleMs === 'number' && last.idleMs < 3000 && last.visible === true, `${label}: real input sends presence with the chat and a fresh idle time`, JSON.stringify(last));
    await ctx.close();
  }
}
await browser.close();
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
