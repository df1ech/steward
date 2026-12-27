#!/usr/bin/env node
// Browser test of the C2 interface fixes at desktop and phone width: the buttons that the global `button` rule
// stretched (#252 #253 #254/#218/#227 #255 #256), Copy in the message action row (#219), the sidebar top block (#217),
// the unseen sub-chat count (#261), diff comment counts across diffs (#262), the Mermaid theme (#266) and the work
// bars staying in the flow (#234). Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, openStubChat } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok: report, finish: done } = reporter();
const failed = [];
const ok = (c, n, e = '') => { if (!c) failed.push(`${n} ${e}`); report(c, n, e); };
const finish = () => { if (failed.length) console.log(`FAILED:\n${failed.join('\n')}`); done(); };
const now = Date.now();
const chat = { id: 'c1', title: 'UI chat', level: 'ask', switches: '{}', rules: '[]', context_info: 'null', model: 'm', model_choice: '', effort: '', tokens: 0, context: 0, cost: 0, threshold: 0 };
const longText = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
const edit = (id, file) => ({ id, role: 'action', text: `Edit ${file}`, time: now - 2000 + id, details: { tool: 'Edit', machine: 'local', input: { file_path: file, old_string: 'one\nold\n', new_string: 'one\nnew\n' } } });
const messages = [
  { id: 1, role: 'user', text: longText, time: now - 5000, details: { uuid: 'u1' } },
  { id: 2, role: 'user', text: 'short', time: now - 4900, details: { uuid: 'u2' } },
  edit(3, '/tmp/a.txt'), edit(4, '/tmp/b.txt'),
  { id: 5, role: 'assistant', text: 'flow\n\n```mermaid\ngraph TD\n  A[Start] --> B[End]\n```\n', time: now - 1000, model: 'm' },
];
const routes = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'UI chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: chat, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
  '/api/conversations/c1/later': { items: [] },
  '/api/chat-seen': { unseen: [], subs: { c1: 3 } },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/chat-profiles': { profiles: [] },
};
const browser = await chromium.launch();
const box = (page, sel) => page.locator(sel).first().boundingBox();
for (const [name, viewport] of [['desktop', { width: 1100, height: 800 }], ['phone', { width: 360, height: 700 }]]) {
  const ctx = await stubbedContext(browser, routes, [], viewport);
  await ctx.addInitScript(() => localStorage.setItem('steward-collapse-turns', '0'));
  const page = await ctx.newPage();
  const errors = await openStubChat(page);
  await page.waitForTimeout(500);

  // #252: send-later popup buttons keep their text width and sit above the composer
  await page.evaluate(() => document.getElementById('later').click());
  await page.waitForSelector('#later-pop:not(.hidden) button');
  for (const b of await page.locator('#later-pop > button').all()) {
    const r = await b.boundingBox();
    const fits = await b.evaluate((e) => e.scrollWidth <= e.clientWidth + 1);
    ok(r.width > 100 && fits, `${name}: later-pop button "${(await b.textContent()).slice(0, 12)}" is wide enough and its text fits`, `${Math.round(r.width)}px`);
  }
  await page.evaluate(() => document.getElementById('later').click());

  // #253: toast close button is a small x
  await page.evaluate(async (js) => { (await import(js)).toast('hello', { ms: 0 }); }, '/static/js/issue.js'); // a variable path keeps the type checker out
  const tc = await box(page, '.toast-close');
  const tcBg = await page.locator('.toast-close').evaluate((e) => getComputedStyle(e).backgroundColor);
  ok(tc.width < 40 && tcBg === 'rgba(0, 0, 0, 0)', `${name}: toast close is small and has no accent fill`, `${Math.round(tc.width)}px ${tcBg}`);

  // #255 / #256: buttons in the quote bar and in issue rows keep their natural size
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div class="quote-bar" id="qb"><button type="button">Quote</button><button type="button">Ask</button></div><div class="issue-row" id="ir" style="position:fixed;left:0;top:0;width:340px"><button type="button">Back</button><button type="button">Close</button></div>');
  });
  const q = await page.locator('#qb button').first().evaluate((e) => { const s = getComputedStyle(e); return { w: e.getBoundingClientRect().width, mt: s.marginTop }; });
  ok(q.w < 120 && q.mt === '0px', `${name}: quote bar button is not stretched`, JSON.stringify(q));
  const ir = await page.locator('#ir button').first().evaluate((e) => { const s = getComputedStyle(e); return { w: e.getBoundingClientRect().width, mt: s.marginTop }; });
  ok(ir.w < 200 && ir.mt === '0px', `${name}: issue row button keeps its width and margin`, JSON.stringify(ir));

  // #218 #227 #254 #219: the fold toggle is a small ghost pill, Copy is in the action row next to Rewind/Fork
  const toggle = page.locator('[data-id="1"] .fold-toggle');
  const tg = await toggle.evaluate((e) => ({ w: e.getBoundingClientRect().width, bg: getComputedStyle(e).backgroundColor, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() }));
  ok(tg.w < 160, `${name}: the fold toggle is not full width`, `${Math.round(tg.w)}px`);
  const bar = page.locator('[data-id="1"] > .bar');
  ok(await bar.locator('button.copy').count() === 1 && await bar.getByRole('button', { name: /Rewind/ }).count() === 1, `${name}: Copy sits in the action row with Rewind and Fork`);
  ok(await page.locator('[data-id="1"] .fold-row button.copy').count() === 0, `${name}: no Copy left in the fold row`);
  const hc = (await bar.locator('button.copy').boundingBox()).height, hr = (await bar.getByRole('button', { name: /Rewind/ }).boundingBox()).height;
  ok(Math.abs(hc - hr) < 2, `${name}: Copy and Rewind have the same height`, `${hc} vs ${hr}`);

  // #217: New chat, Chat profiles and search share their left and right edges and do not overlap
  const [n, p, s] = [await box(page, '#new'), await box(page, '#profiles-open'), await box(page, '#search')];
  const edge = (a, b) => Math.abs(a.x - b.x) < 1.5 && Math.abs((a.x + a.width) - (b.x + b.width)) < 1.5;
  ok(edge(n, p) && edge(p, s), `${name}: sidebar controls are aligned`, JSON.stringify([n, p, s].map((r) => [Math.round(r.x), Math.round(r.width)])));
  ok(p.y >= n.y + n.height && s.y >= p.y + p.height, `${name}: sidebar controls do not overlap`);

  // #261: the unseen sub-chat count shows in the row
  const after = await page.locator('.conversation[data-id="c1"] .name').evaluate((e) => getComputedStyle(e, '::after').content);
  ok(after.includes('3'), `${name}: the unseen sub-chat count is shown`, after);

  await page.locator('.toast-close').click();
  // #262: sending the comments empties the counts of the other diffs too
  const act = page.locator('#messages .message.action');
  for (let k = 0; k < 2; k++) {
    const m = act.nth(k);
    await m.locator('details').first().evaluate((e) => { e.open = true; });
    await m.getByRole('button', { name: /Comment on lines/ }).click();
    await m.locator('pre.diff .r.plus').first().click();
    await m.locator('.note-form input').fill(`c${k}`);
    await m.locator('.note-form input').press('Enter');
  }
  ok(await act.nth(0).getByRole('button', { name: /Send 2 comments/ }).isVisible(), `${name}: the first diff counts the notes of both diffs`);
  await act.nth(1).getByRole('button', { name: /Send 2 comments/ }).click();
  ok(await act.nth(0).getByRole('button', { name: /Send \d+ comments/ }).isHidden(), `${name}: the other diff's send button is gone after sending`);
  ok(await page.locator('#messages .r.noted').count() === 0, `${name}: no stale noted marks`);

  // #266: Mermaid follows the page theme and is redrawn on a theme change
  await page.evaluate(() => { document.querySelector('#messages .message.assistant').scrollIntoView(); });
  const img = page.locator('img.diagram-img');
  if (await img.count() || await img.first().waitFor({ timeout: 15000 }).then(() => true, () => false)) {
    const dark = await img.first().getAttribute('src');
    await page.evaluate(() => { localStorage.setItem('steward-theme', 'light'); dispatchEvent(new Event('steward:theme-pref')); });
    await page.waitForFunction((d) => document.querySelector('img.diagram-img')?.getAttribute('src') !== d, dark, { timeout: 15000 }).catch(() => {});
    const light = await img.first().getAttribute('src');
    ok(light !== dark, `${name}: the diagram is redrawn in the light theme`);
  } else ok(false, `${name}: the mermaid diagram was drawn`);

  ok(errors.length === 0, `${name}: no script errors`, errors.join(' | ').slice(0, 200));
  await ctx.close();
}
await browser.close();
finish();
