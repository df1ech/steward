#!/usr/bin/env node
// Browser test for the chat header overflow menu (public/js/head-overflow.js).
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
// Usage: node bin/test-head-overflow.mjs   (PLAYWRIGHT_BROWSERS_PATH / LD_LIBRARY_PATH as needed; NODE_PATH for playwright)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { staticResponse } from './fixtures/browser.mjs';

const root = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
let chromium;
const PLAYWRIGHT = 'playwright'; // a name in a variable: playwright is not a dependency of the app, so tsc has no types for it
try { ({ chromium } = createRequire(process.cwd() + '/')(PLAYWRIGHT)); } catch { try { ({ chromium } = await import(PLAYWRIGHT)); } catch { console.log('SKIP playwright not installed'); process.exit(77); } }
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/json' };
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const browser = await chromium.launch();
async function setup(ctx) {
  await ctx.route('**/*', (r) => {
    let p = new URL(r.request().url()).pathname;
    if (p.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: p.includes('changes') ? '{"count":3}' : '{}' });
    const shared = p.startsWith('/static/shared/') && staticResponse(p);
    if (shared) return r.fulfill(shared);
    if (p === '/') p = '/app.html'; else if (p === '/split') p = '/split.html'; else if (p.startsWith('/static/')) p = p.slice(7);
    const f = path.join(root, p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    r.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });
}
const fill = `(() => { document.head.insertAdjacentHTML('beforeend','<style>.connection{display:none!important}</style>'); const q=(i)=>document.getElementById(i);
 q('title').textContent='Steward header overflow test chat';
 q('rules').classList.remove('hidden'); q('rules').textContent='allowed: proxmox, pfsense';
 q('fixed-rules').classList.remove('hidden'); q('fixed-rules').textContent='fixed: unifi';
 q('tasks-button').classList.remove('hidden'); q('tasks-button').textContent='Tasks: 2 running'; q('tasks-button').classList.add('active');
 q('change-button').classList.remove('hidden'); q('change-count').textContent='3'; q('change-word').textContent='changes';
 const bell=document.querySelector('#chat-bell-host button'); if(bell){bell.classList.remove('hidden'); if(!bell.textContent) bell.textContent='🔔 2';}
 q('level').value='all'; q('level').className='level all'; window.__clicks=[];
 document.addEventListener('click',(e)=>{const b=e.target.closest&&e.target.closest('#tasks-button,#rules,#fixed-rules,#change-button'); if(b){window.__clicks.push(b.id); e.preventDefault(); e.stopPropagation();}},true);
 })()`;

// Checks one frame (page or panel iframe). Returns after asserting.
async function check(label, fr, page, wide) {
  await fr.evaluate(fill); await page.waitForTimeout(400);
  const st = await fr.evaluate(() => {
    const h = document.querySelector('header.head'), hr = h.getBoundingClientRect(), vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    const own = [...h.children].filter((e) => vis(e) && !e.closest('#actions-list'));
    return {
      sw: h.scrollWidth, cw: h.clientWidth, docSW: document.documentElement.scrollWidth, vw: innerWidth,
      stop: vis(document.getElementById('stop')) && document.getElementById('stop').getBoundingClientRect().right <= hr.right + 1,
      dots: vis(document.getElementById('actions-button')) && document.getElementById('actions-button').getBoundingClientRect().right <= hr.right + 1,
      outside: own.filter((e) => e.getBoundingClientRect().right > hr.right + 1 || e.getBoundingClientRect().left < hr.left - 1).map((e) => e.id || e.className),
      clipped: own.filter((e) => e.id !== 'title' && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible').map((e) => e.id || e.className),
      // [id]: a <select> brings an id-less label span (.overflow-sub) into its wrap; only the moved bar items count.
      moved: [...document.querySelectorAll('#actions-list .overflow-item > [id]')].map((e) => e.id),
    };
  });
  ok(st.stop, `${label}: Stop visible inside the bar`);
  ok(st.dots, `${label}: ⋯ button visible inside the bar`);
  ok(st.sw <= st.cw, `${label}: bar not wider than itself`, `scrollWidth ${st.sw} <= clientWidth ${st.cw}`);
  ok(st.outside.length === 0, `${label}: nothing outside the bar`, st.outside.join());
  ok(st.clipped.length === 0, `${label}: no clipped buttons`, st.clipped.join());
  if (!wide) ok(st.docSW <= st.vw + 1, `${label}: no horizontal page scroll`, `${st.docSW} vs ${st.vw}`);
  // Moved buttons stay clickable and keep their listeners (real nodes, not clones).
  if (st.moved.length) {
    await fr.evaluate(() => document.getElementById('actions-button').click()); await page.waitForTimeout(700);
    for (const id of st.moved.filter((i) => ['tasks-button', 'rules', 'fixed-rules', 'change-button'].includes(i))) {
      const before = await fr.evaluate(() => /** @type {Window & { __clicks?: unknown[] }} */ (window).__clicks.length);
      await fr.locator('#' + id).click({ timeout: 3000 }).catch((e) => console.log('   click error', id, e.message.split('\n')[0]));
      const after = await fr.evaluate(() => /** @type {Window & { __clicks?: unknown[] }} */ (window).__clicks.length);
      ok(after > before, `${label}: moved #${id} is clickable`);
      if (await fr.evaluate(() => document.getElementById('actions-list').classList.contains('hidden'))) { await fr.evaluate(() => document.getElementById('actions-button').click()); await page.waitForTimeout(700); }
    }
    const nodes = await fr.evaluate((m) => m.every((id) => document.querySelectorAll('#' + id).length === 1), st.moved);
    ok(nodes, `${label}: moved nodes are unique (no clones)`);
    await page.keyboard.press('Escape'); await page.waitForTimeout(700);
    ok(await fr.evaluate(() => document.getElementById('actions-list').classList.contains('hidden')), `${label}: Escape closes the menu`);
  } else console.log(`INFO ${label}: nothing moved`);
  return st;
}

let widest = null, narrow = null;
for (const w of [360, 480, 700, 1000, 1400]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 700 }, hasTouch: w < 800 }); await setup(ctx);
  const page = await ctx.newPage(); await page.goto('http://x.test/'); await page.waitForTimeout(800);
  const st = await check(`w${w}`, page, page, w >= 1000);
  if (w === 360) narrow = st; if (w === 1400) widest = st;
  if (w === 1000) { // resize narrow and wide again: items leave and come back
    await page.setViewportSize({ width: 360, height: 700 }); await page.waitForTimeout(500);
    const n = await page.evaluate(() => document.querySelectorAll('#actions-list .overflow-item > *').length);
    await page.setViewportSize({ width: 1400, height: 700 }); await page.waitForTimeout(500);
    const m = await page.evaluate(() => document.querySelectorAll('#actions-list .overflow-item > *').length);
    ok(n > 0 && m < n, 'resize 1000→360→1400: items move into the menu and come back', `${n} → ${m}`);
  }
  await ctx.close();
}
ok(narrow.moved.length > widest.moved.length, 'narrow moves more items than wide', `${narrow.moved.length} > ${widest.moved.length}`);

// on mobile, opening ⋯ moves ALL bar buttons into the menu; closing puts the ones that fit back.
for (const [w, mobile] of [[480, true], [1400, false]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 700 }, hasTouch: mobile }); await setup(ctx);
  const page = await ctx.newPage(); await page.goto('http://x.test/'); await page.waitForTimeout(800);
  await page.evaluate(fill); await page.waitForTimeout(400);
  const count = () => page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    return { menu: [...document.querySelectorAll('#actions-list .overflow-item:not([hidden]) > *')].length,
      bar: [...document.querySelectorAll('header.head > [data-overflow]')].filter(vis).length };
  });
  const before = await count();
  await page.evaluate(() => document.getElementById('actions-button').click()); await page.waitForTimeout(700);
  const open = await count();
  await page.keyboard.press('Escape'); await page.waitForTimeout(900);
  const closed = await count();
  if (mobile) {
    ok(open.bar === 0 && open.menu >= before.menu + before.bar, `mobile w${w}: open ⋯ holds every bar button`, JSON.stringify({ before, open }));
    ok(closed.bar === before.bar && closed.menu === before.menu, `mobile w${w}: close restores the bar`, JSON.stringify({ before, closed }));
  } else ok(open.bar === before.bar && open.menu === before.menu, `desktop w${w}: open ⋯ leaves the bar alone`, JSON.stringify({ before, open }));
  await ctx.close();
}

// Split view: 3 panels (header.head inside each iframe)
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 } }); await setup(ctx);
  const page = await ctx.newPage(); await page.goto('http://x.test/split'); await page.waitForTimeout(5000); // both panels are whole pages: a slow machine needs this long
  const frames = page.frames().filter((f) => f !== page.mainFrame());
  ok(frames.length >= 2, 'split: panels present', String(frames.length));
  for (const [i, f] of frames.entries()) await check(`split-panel${i + 1}`, f, page, false);
  await ctx.close();
}
await browser.close();
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
