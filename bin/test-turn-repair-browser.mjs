#!/usr/bin/env node
// Browser test of the turn repairs (#164 #165 #167): approval lines stay inside the one work block of a turn, the live
// header names a tool between two calls, three parallel subagents show as ONE block, and thinking rows show a title from a
// plain summary plus the duration (also when no text came). Desktop and phone, after a reload and live over the stream.
// requires: playwright
import './fixtures/env.mjs';
import { launch, VIEWPORTS, ok, finish, now, act, res, api, context, open } from './fixtures/turn-view.mjs';
import { shotPath } from './fixtures/browser.mjs';

const sys = (id, text, dt, details) => ({ id, role: 'system', text, time: now - dt, details });
const allowed = (id, dt) => sys(id, 'Allowed without asking (everything free): x', dt, { automatic: 'all', permission: true });
const turn = (answer) => [
  { id: 'u1', role: 'user', text: 'check things', time: now - 60000 },
  { id: 'th1', role: 'thinking', text: "I'm checking the disks first. Then the logs.\n\nmore text", time: now - 58000, details: { durationMs: 9000 } },
  act('a1', 'T1', 'Bash', { command: 'df -h' }, 'df -h', 55000), allowed('s1', 54900), res('r1', 'T1', 'ok', 54000),
  { id: 'th2', role: 'thinking', text: '', time: now - 53000, details: { durationMs: 5000 } },
  { id: 'th3', role: 'thinking', text: '', time: now - 52000, details: {} },
  act('a2', 'T2', 'Agent', { description: 'A' }, 'Agent A', 50000), allowed('s2', 49900),
  act('a3', 'T3', 'Agent', { description: 'B' }, 'Agent B', 49000), allowed('s3', 48900),
  act('a4', 'T4', 'Agent', { description: 'C' }, 'Agent C', 48000), sys('s4', 'Denied: nothing', 47900, { permission: false }),
  sys('s5', 'Permission level: ALLES VRIJ', 47800, { translate: { s: 'Permission level: {n}', w: { n: 'everything allowed' } } }),
  sys('s6', '🔀 general-purpose started: A', 47700, { fork: 'f1', translate: { s: '🔀 {s} started: {d}', w: { s: 'general-purpose', d: 'A' } } }),
  sys('s7', '🔀 general-purpose done: A', 47600, { fork: 'f1', forkEnd: 'done', translate: { s: '🔀 {s} done: {d}', w: { s: 'general-purpose', d: 'A' } } }),
  res('r2', 'T2', 'a', 30000), res('r3', 'T3', 'b', 29000), res('r4', 'T4', 'c', 28000),
  ...(answer ? [{ id: 'as1', role: 'assistant', text: 'All done', time: now - 20000, details: { uuid: 'x' } }] : []),
];
const tasks = ['A', 'B', 'C'].map((c, i) => ({ id: `k${i}`, caption: c, kind: 'local_agent', agent: 'Explore', status: 'done', start: now - 49000 + i * 500, end: now - 30000 }));

const browser = await launch();
for (const [name, viewport] of VIEWPORTS) {
  // ---- reloaded finished chat
  {
    const ctx = await context(browser, api(turn(true), 'done', tasks), viewport);
    const { page, errors } = await open(ctx);
    const q = (s) => page.locator(`#messages ${s}`);
    ok(errors.length === 0, `${name}: reload: no errors`, errors.join(' | ').slice(0, 200));
    ok(await q('.work').count() === 1, `${name}: reload: ONE work block for the turn`, String(await q('.work').count()));
    ok(await q('.work-body > .message.system').count() === 7 && await page.locator('#messages > .message.system').count() === 0, `${name}: reload: the four approval lines, the level change and the two subagent lines sit inside the block`);
    ok(await q('.team').count() === 1 && await q('.team-row').count() === 3, `${name}: reload: ONE subagent block with three rows`, `${await q('.team').count()}/${await q('.team-row').count()}`);
    const rows = await q('.message.thinking > details > summary').allTextContents();
    ok(/checking the disks first\./.test(rows[0]) && /thought for 9 s/.test(rows[0]), `${name}: thinking: title from the plain summary and the duration`, rows[0]);
    ok(/thought for 5 s/.test(rows[1]) && /thought for 5 s/.test(rows[1]), `${name}: thinking: an empty row still shows its duration`, rows[1]);
    ok(rows.length === 3 && !/thought for/.test(rows[2]), `${name}: thinking: no duration known → plain label`, rows[2]);
    await page.screenshot({ path: shotPath(`turn-repair-${name}.png`) });
    await ctx.close();
  }
  // ---- live: busy, every call has its result, the model thinks: the header still names the tool
  {
    const running = turn(false).filter((m) => !['r2', 'r3', 'r4'].includes(m.id)).map((m) => m);
    const live = [...running, res('r2', 'T2', 'a', 30000), res('r3', 'T3', 'b', 29000), res('r4', 'T4', 'c', 28000)];
    const ctx = await context(browser, api(live, 'busy', tasks), viewport);
    const { page } = await open(ctx);
    const q = (s) => page.locator(`#messages ${s}`);
    ok(await q('.work').count() === 1 && await q('.work.running').count() === 1, `${name}: live: one running block`);
    ok(/Agent C/.test(await q('.work-title').textContent()), `${name}: live: header names the last tool between two calls`, await q('.work-title').textContent());
    await ctx.close();
  }
  // ---- live over the stream, messages arrive one by one
  {
    const ctx = await context(browser, api([]), viewport, { events: turn(true).map((m) => ['message', { message: m }]) });
    const { page } = await open(ctx);
    await page.waitForSelector('#messages .message.assistant', { timeout: 8000 }).catch(() => {});
    const q = (s) => page.locator(`#messages ${s}`);
    ok(await q('.work').count() === 1 && await q('.work-body > .message.system').count() === 7, `${name}: stream: one block, approval, level and subagent lines inside`, `${await q('.work').count()}`);
    await ctx.close();
  }
}
await browser.close();
finish();
