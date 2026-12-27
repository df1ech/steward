#!/usr/bin/env node
// Browser test: text between two runs of work stays visible between two blocks (no block that folds and opens again,
// no text that moves out of sight), and following the bottom of the chat survives scrolling inside a block window and
// growth that is not a DOM change.
// requires: playwright
import './fixtures/env.mjs';
import { launch, ok, finish, now, act, res, api, context, open, VIEWPORTS } from './fixtures/turn-view.mjs';
/** @typedef {HTMLDetailsElement & { seq?: boolean[] }} TrackedFold */

const VIEW = { width: 1000, height: 800 };
const browser = await launch();

// ---- live: work, commentary, work, answer
{
  const msgs = [
    { id: 'u1', role: 'user', text: 'go', time: now - 9000 },
    act('a1', 'T1', 'Bash', { command: 'ls' }, 'List', 8000), res('r1', 'T1', 'x', 7900),
    { id: 'c1', role: 'assistant', text: 'Commentary needle in between', time: now - 7000, details: { uuid: 'c' } },
    act('a2', 'T2', 'Bash', { command: 'ls -l' }, 'List long', 6000), res('r2', 'T2', 'y', 5900),
    { id: 'as9', role: 'assistant', text: 'All done', time: now - 5000, details: { uuid: 'd' } },
  ];
  const events = [];
  for (const m of msgs) {
    if (m.role === 'assistant') events.push(['delta', { text: m.text }]);
    events.push(['message', { message: m }]);
  }
  const ctx = await context(browser, api([]), VIEW, { events });
  await ctx.addInitScript(() => {
    // biome-ignore lint/suspicious/noAssignInExpressions: get-or-create of a list in one step
    document.addEventListener('toggle', (e) => { const f = /** @type {TrackedFold} */ (e.target); if (f.classList?.contains('work-fold')) (f.seq ||= []).push(f.open); }, true);
  });
  const { page, errors } = await open(ctx);
  await page.waitForSelector('#messages .message.assistant[data-id="as9"]', { timeout: 8000 }).catch(() => {});
  ok(errors.length === 0, 'stream: no errors', errors.join(' | ').slice(0, 200));
  const shape = await page.evaluate(() => [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#messages > *'))].map((e) => (e.classList.contains('work') ? 'work' : e.dataset.id || e.className)).join(','));
  ok(shape === 'u1,work,c1,work,as9', 'stream: work, commentary, new work, answer — in that order', shape);
  ok(await page.locator('#messages .work .message.assistant').count() === 0 && await page.locator('#messages > .message.assistant[data-id="c1"]').isVisible(), 'stream: the commentary stays visible outside the blocks');
  ok(await page.locator('#messages .message.assistant.live').count() === 0, 'stream: no live text left behind');
  const seqs = await page.evaluate(() => [.../** @type {NodeListOf<TrackedFold>} */ (document.querySelectorAll('#messages .work-fold'))].map((f) => ({ seq: f.seq || [], open: f.open })));
  ok(seqs.every((s) => s.seq.filter(Boolean).length <= 1 && !s.open), 'stream: each block opened at most once and folded at the end (no flip-flop)', JSON.stringify(seqs));
  await ctx.close();
}

// ---- following the bottom
{
  const msgs = [{ id: 'u1', role: 'user', text: 'go', time: now - 90000 }];
  for (let i = 0; i < 30; i++) msgs.push({ id: `m${i}`, role: 'assistant', text: `answer ${i}\n\n${'line\n\n'.repeat(4)}`, time: now - 80000 + i * 100, details: { uuid: `u${i}` } });
  msgs.push(act('a1', 'T1', 'Bash', { command: 'ls' }, 'List', 1000));
  const ctx = await context(browser, api(msgs, 'busy'), VIEW);
  const { page, errors } = await open(ctx);
  ok(errors.length === 0, 'follow: no errors', errors.join(' | ').slice(0, 200));
  const dist = () => page.evaluate(() => { const b = document.getElementById('messages'); return b.scrollHeight - b.clientHeight - b.scrollTop; });
  const settle = () => page.waitForTimeout(700);
  await settle();
  ok(await dist() <= 2, 'follow: an opened busy chat sits at the bottom', String(await dist()));
  // a work block window with more text than fits, scrolled to its end
  await page.evaluate(() => {
    const body = document.querySelector('#messages .work-body'); body.closest('details').open = true;
    for (let i = 0; i < 60; i++) { const p = document.createElement('p'); p.textContent = `filler ${i}`; body.append(p); }
    body.scrollTop = body.scrollHeight;
  });
  await settle();
  const body = page.locator('#messages .work-body');
  const bb = await body.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.wheel(0, -120);
  await settle();
  ok(await body.evaluate((b) => b.scrollTop + b.clientHeight < b.scrollHeight - 1), 'follow: the wheel scrolled the block window up');
  await page.evaluate(() => { const d = document.createElement('div'); d.className = 'message system'; d.style.height = '400px'; d.textContent = 'grow'; document.getElementById('messages').append(d); });
  await settle();
  ok(await dist() <= 2, 'follow: scrolling inside a block window does not stop following', String(await dist()));
  // growth without a DOM change: only a size change of the last message
  await page.evaluate(() => { /** @type {HTMLElement} */ (document.getElementById('messages').lastElementChild).style.height = '1200px'; });
  await settle();
  ok(await dist() <= 2, 'follow: a message that grows without a DOM change is followed', String(await dist()));
  // the wheel over the chat itself still stops following
  const box = await page.locator('#messages').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 40);
  await page.mouse.wheel(0, -300);
  await settle();
  await page.evaluate(() => { /** @type {HTMLElement} */ (document.getElementById('messages').lastElementChild).style.height = '2000px'; });
  await settle();
  ok(await dist() > 100, 'follow: the wheel over the chat itself still stops following', String(await dist()));
  await ctx.close();
}

// ---- #193: a taller chat box (the composer shrinks after sending) is not the reader scrolling up
for (const [name, view] of VIEWPORTS) {
  const msgs = [{ id: 'u1', role: 'user', text: 'go', time: now - 90000 }];
  for (let i = 0; i < 30; i++) msgs.push({ id: `m${i}`, role: 'assistant', text: `answer ${i}\n\n${'line\n\n'.repeat(4)}`, time: now - 80000 + i * 100, details: { uuid: `u${i}` } });
  const ctx = await context(browser, api(msgs), view);
  const { page } = await open(ctx);
  const dist = () => page.evaluate(() => { const b = document.getElementById('messages'); return b.scrollHeight - b.clientHeight - b.scrollTop; });
  await page.waitForTimeout(700);
  // the attachment strip is shown (a tall composer), the chat sits at the bottom, then the strip goes away like after sending
  await page.evaluate(() => { const a = document.getElementById('attachments'); a.classList.remove('hidden'); a.style.minHeight = '120px'; });
  await page.waitForTimeout(500);
  await page.evaluate(() => { const b = document.getElementById('messages'); b.scrollTop = b.scrollHeight; });
  await page.waitForTimeout(300);
  await page.evaluate(() => { const a = document.getElementById('attachments'); a.classList.add('hidden'); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { const d = document.createElement('div'); d.className = 'message system'; d.style.height = '300px'; d.textContent = 'grow'; document.getElementById('messages').append(d); });
  await page.waitForTimeout(700);
  ok(await dist() <= 2, `#193 ${name}: following survives a taller chat box`, String(await dist()));
  await ctx.close();
}

// ---- #196, #197, #209 straight on the modules (a container with a live answer and a closed block)
for (const [name, view] of VIEWPORTS) {
  const ctx = await context(browser, api([{ id: 'u1', role: 'user', text: 'go', time: now - 9000 }]), view);
  await ctx.addInitScript(() => { /** @type {Window & { __disc?: number }} */ (window).__disc = 0; const d = MutationObserver.prototype.disconnect; MutationObserver.prototype.disconnect = function () { /** @type {Window & { __disc?: number }} */ (window).__disc++; return d.call(this); }; });
  const { page } = await open(ctx);
  const r = await page.evaluate(async ([placeUrl, workUrl]) => {
    const { placeMessage } = await import(placeUrl);
    const { settleWork } = await import(workUrl);
    const c = document.createElement('div');
    const live = Object.assign(document.createElement('div'), { className: 'message assistant live' });
    const after = Object.assign(document.createElement('div'), { className: 'message system', id: 'after' });
    c.append(live, after);
    placeMessage(c, { id: 'ans', role: 'assistant', text: 'done', time: Date.now(), details: {} });
    const out = {};
    out.place = [.../** @type {HTMLCollectionOf<HTMLElement>} */ (c.children)].map((e) => e.id || e.dataset.id || e.className).join(',');
    // a quiet chat: a closed block, then a permission line
    const q = document.createElement('div');
    placeMessage(q, { id: 'a1', role: 'action', text: 'x', time: Date.now(), details: { tool: 'Bash', input: {}, machine: 'local', tool_use_id: 'T1' } });
    settleWork(q);
    placeMessage(q, { id: 's1', role: 'system', text: 'Permission level: ask', time: Date.now(), details: { translate: { s: 'Permission level: ask' } } });
    out.blocks = q.querySelectorAll('.work').length; out.liveBlocks = q.querySelectorAll('.work[data-live]').length;
    // while a block runs the line still joins it
    const r2 = document.createElement('div');
    placeMessage(r2, { id: 'a2', role: 'action', text: 'x', time: Date.now(), details: { tool: 'Bash', input: {}, machine: 'local', tool_use_id: 'T2' } });
    placeMessage(r2, { id: 's2', role: 'system', text: 'Permission level: ask', time: Date.now(), details: { translate: { s: 'Permission level: ask' } } });
    out.runningBlocks = r2.querySelectorAll('.work').length;
    const before = /** @type {Window & { __disc?: number }} */ (window).__disc; settleWork(r2); out.disconnected = /** @type {Window & { __disc?: number }} */ (window).__disc - before;
    return out;
  }, ['/js/chat-place.js', '/js/chat-work.js']); // paths as arguments: the unused-code check does not resolve them
  ok(r.place === 'ans,message assistant live,after', `#196 ${name}: the answer lands in front of the live text (dropLive removes it afterwards), also with a node after it`, r.place);
  ok(r.blocks === 1 && r.liveBlocks === 0, `#197 ${name}: no ghost running block after a permission line in a quiet chat`, JSON.stringify(r));
  ok(r.runningBlocks === 1, `#197 ${name}: the line still joins a running block`, JSON.stringify(r));
  ok(r.disconnected >= 1, `#209 ${name}: finishing a block disconnects its observer`, JSON.stringify(r));
  await ctx.close();
}

await browser.close();
finish();
