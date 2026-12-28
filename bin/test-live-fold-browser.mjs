#!/usr/bin/env node
// Browser test of #142 (live Markdown), #143 (folded user messages) and #144 (long chats), desktop and phone.
// requires: playwright
// (the stub API refuses /api/stream, so its failed request is ignored in the error list)
import './fixtures/env.mjs';
import { loadChromium, reporter, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const longText = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a long message`).join('\n');
const huge = `${'x'.repeat(30000)}END`;
const messages = [];
// Old fixture rows (no new fields) first, so old data keeps rendering.
messages.push({ id: 'u0', role: 'user', text: 'short old message', time: now - 99999 });
messages.push({ id: 'ulong', role: 'user', text: longText, time: now - 99000 });
messages.push({ id: 'uhuge', role: 'user', text: huge, time: now - 98000 });
messages.push({ id: 'umid', role: 'user', text: Array.from({ length: 12 }, (_, i) => `m${i}`).join('\n'), time: now - 97000 });
for (let i = 0; i < 80; i++) {
  messages.push({ id: `a${i}`, role: 'assistant', text: `Answer ${i}\n\n${'filler paragraph '.repeat(30)}${i === 40 ? ' NEEDLE' : ''}`, time: now - 90000 + i, model: 'claude-sonnet-5-6' });
}
const api = {
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': { conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions: [], messages },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/search': { conversations: [], messages: [] }, '/api/me': {},
};
const browser = await chromium.launch();
const FRAME = 120;
const CLICK = { timeout: 3000 };

for (const [name, viewport] of [['desktop', { width: 1000, height: 700 }], ['phone', { width: 360, height: 640 }]]) {
  const ctx = await stubbedContext(browser, api, [], viewport);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_FAILED')) errors.push(m.text()); });
  await page.goto('http://stub.test/#g=c1');
  await page.waitForSelector('[data-id="ulong"]');
  await page.waitForTimeout(400);

  try {
  // ---- #143
  const folded = (id) => page.locator(`[data-id="${id}"] .content`).evaluate((e) => e.classList.contains('folded'));
  ok(await folded('ulong'), `${name}: 60-line message is folded`);
  const h = await page.locator('[data-id="ulong"] .content').evaluate((e) => e.getBoundingClientRect().height);
  ok(h < 400 && h > 100, `${name}: folded height about 10 lines`, String(Math.round(h)));
  ok(!(await folded('u0')) && (await page.locator('[data-id="u0"] .fold-toggle').count()) === 0, `${name}: short message has no toggle`);
  ok(!(await folded('umid')), `${name}: 12 lines hide too little to fold`);
  ok((await page.locator('[data-id="ulong"] .fold-toggle').textContent()) === 'Show more', `${name}: toggle says Show more`);
  if (name === 'phone') {
    const box = await page.locator('[data-id="ulong"] .fold-toggle').boundingBox();
    ok(box.height >= 44 && box.width >= 44, `${name}: toggle is at least 44x44`, `${box.width}x${box.height}`);
  }
  ok((await page.locator('[data-id="uhuge"] .content').textContent()).length < 10100, `${name}: >20k chars: slice in the DOM`);
  await page.locator('[data-id="ulong"] .fold-toggle').click(CLICK);
  ok(!(await folded('ulong')), `${name}: expands`);
  ok((await page.locator('[data-id="ulong"] .content').textContent()) === longText, `${name}: expanded text is complete`);
  await page.locator('[data-id="uhuge"] .fold-toggle').click(CLICK);
  ok((await page.locator('[data-id="uhuge"] .content').textContent()) === huge, `${name}: expanding restores the whole text`);
  await page.locator('[data-id="uhuge"] .fold-toggle').click(CLICK);
  ok((await page.locator('[data-id="uhuge"] .content').textContent()).length < 10100, `${name}: folding again slices again`);
  await page.locator('[data-id="uhuge"] .fold-toggle').click(CLICK);
  await page.reload(); await page.waitForSelector('[data-id="ulong"]'); await page.waitForTimeout(400);
  ok(!(await folded('ulong')), `${name}: open state survives a reload (sessionStorage per message id)`);
  await page.locator('[data-id="ulong"] .fold-toggle').click(CLICK);
  await page.evaluate(() => sessionStorage.clear());

  // ---- #144
  const cv = await page.locator('[data-id="a10"]').evaluate((e) => getComputedStyle(e).contentVisibility);
  ok(cv === 'visible', `${name}: old messages are rendered, not skipped (repaint faults, #1030)`, cv);
  // A search hit far above: scrollIntoView must land it in the middle of the view.
  const landed = await page.evaluate(async () => {
    // Like the app's own jump (chat-open.js): stop following the bottom first, or the next growth pulls the view back.
    const load = (n) => import(`/static/js/${n}.js`); // a variable path keeps the type checker out
    (await load('chat-follow')).stopFollow();
    const el = document.querySelector('[data-id="a40"]');
    el.querySelector('details')?.setAttribute('open', '');
    el.scrollIntoView({ block: 'center' }); el.classList.add('found');
    await new Promise((r) => setTimeout(r, 300));
    const r = el.getBoundingClientRect(); const mid = innerHeight / 2;
    return { top: r.top, bottom: r.bottom, mid };
  });
  ok(landed.top < landed.mid && landed.bottom > landed.mid - 1, `${name}: scrollIntoView puts the hit at the centre`, JSON.stringify(landed));
  // Scroll anchoring: stepping up through old messages must not move a visible element by itself.
  const drift = await page.evaluate(async () => {
    const box = document.getElementById('messages');
    box.scrollTop = box.scrollHeight / 2; await new Promise((r) => setTimeout(r, 200));
    const probe = [...document.querySelectorAll('#messages > .message')].find((e) => e.getBoundingClientRect().top > 100);
    const t0 = probe.getBoundingClientRect().top;
    box.scrollTop -= 150; await new Promise((r) => setTimeout(r, 300));
    const t1 = probe.getBoundingClientRect().top;
    return Math.abs((t1 - t0) - 150);
  });
  ok(drift < 3, `${name}: scrolling up does not jump (drift ${drift}px)`);
  ok(errors.length === 0, `${name}: no page errors`, errors.join(' | ').slice(0, 200));

  // ---- #142 live Markdown through the real delta()
  const res = await page.evaluate(async (frame) => {
    const load = (n) => import(`/static/js/${n}.js`); // a variable path keeps the type checker out
    const { delta } = await load('chat-stream');
    const { markdown } = await load('chat-markdown');
    const { st } = await load('chat-core');
    const out = {};
    const full = 'Intro line\n\n```bash\necho one\n\necho two\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDone with **bold**\n\n```py\nunclosed = 1\n';
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const steps = [];
    for (let i = 0; i < full.length; i += 7) {
      delta(full.slice(i, i + 7)); await wait(20);
      steps.push({ pre: st.live.querySelectorAll('pre').length, frozen: st.live.querySelectorAll('.live-frozen > div').length });
    }
    await wait(frame);
    out.sawCodeWhileStreaming = steps.some((s) => s.pre > 0);
    out.sawFrozen = steps.some((s) => s.frozen > 0);
    out.rawText = !st.live.querySelector('.content').textContent.includes('```');
    const frozenNode = st.live.querySelector('.live-frozen > div');
    out.frozenKept = frozenNode === st.live.querySelector('.live-frozen > div') && !!frozenNode;
    out.html = st.live.querySelector('.live-frozen').innerHTML + st.live.querySelector('.live-tail').innerHTML;
    const ref = document.createElement('div'); markdown(ref, st.liveText);
    out.refHasUnclosed = ref.textContent.includes('unclosed');
    out.tailHasUnclosed = st.live.querySelector('.live-tail').textContent.includes('unclosed');
    out.noInnerScript = !st.live.querySelector('script');
    return out;
  }, FRAME);
  ok(res.sawCodeWhileStreaming, `${name}: code block is formatted while streaming`);
  ok(res.sawFrozen, `${name}: blocks freeze while streaming`);
  ok(res.frozenKept, `${name}: frozen block kept`);
  ok(res.refHasUnclosed && res.tailHasUnclosed, `${name}: unclosed fence shows in the tail`);
  // End of stream: the final message replaces the live one and equals markdown(fullText) for open fence and half table.
  const final = await page.evaluate(async () => {
    const load = (n) => import(`/static/js/${n}.js`); // a variable path keeps the type checker out
    const { markdown } = await load('chat-markdown');
    const { messageEl } = await load('chat-messages');
    const texts = ['A\n\n```sh\nopen fence\n\nstill open', '| a | b |\n|---|---|\n| 1 |', 'plain\n\n- a\n- b\n\n```\nx\n```'];
    return texts.map((text) => {
      const ref = document.createElement('div'); markdown(ref, text);
      const el = messageEl({ id: 'f', role: 'assistant', text, time: Date.now() });
      return el.querySelector('.content').innerHTML === ref.innerHTML;
    });
  });
  ok(final.every(Boolean), `${name}: finished message is byte-equal to markdown() of the full text`, JSON.stringify(final));
  const dp = await page.evaluate(async () => {
    const load = (n) => import(`/static/js/${n}.js`); // a variable path keeps the type checker out
    const { delta } = await load('chat-stream');
    const { st } = await load('chat-core');
    st.live?.remove(); st.live = null; st.liveText = '';
    delta('<img src=x onerror=window.__x=1> <script>window.__x=1</script>\n\n'); await new Promise((r) => setTimeout(r, 200));
    return { x: /** @type {any} */ (window).__x === 1, img: !!st.live.querySelector('img[onerror]') };
  });
  ok(!dp.x && !dp.img, `${name}: live HTML is sanitised`);
  } catch (e) { ok(false, `${name}: exception`, String(e.message).split('\n')[0].slice(0, 150)); }
  await ctx.close();
}
await browser.close();
finish();
