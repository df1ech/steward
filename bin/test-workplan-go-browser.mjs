#!/usr/bin/env node
// Browser test for #12: the waiting list in the main chat (public/js/chat-workplan-go.js): a sub-chat that waits for a go
// shows its full description, the buttons answer through POST …/workplan/sub/:sub/answer with the digest of the action
// shown, and nothing overflows on a phone. Stub API; desktop and phone viewport.
// requires: playwright
import './fixtures/env.mjs';
import { launch, ok, finish, now, api, open, VIEWPORTS } from './fixtures/turn-view.mjs';
import { stubbedContext, shotPath } from './fixtures/browser.mjs';

const GO = [
  { id: 'p1', sub: 's1', point: 2, tool: 'Bash', machine: 'pve', caption: 'run command on pve: systemctl restart x', digest: 'd1', since: now },
  { id: 'p2', sub: 's2', point: 3, tool: 'Edit', machine: 'local', caption: 'edit file: /etc/very/long/path/that/goes/on/and/on/and/on/and/on/and/on/file.conf', digest: 'd2', since: now },
];
const WAITING = { ok: true, waiting: GO.map((g) => ({ ...g, whole: true, input: JSON.stringify({ command: 'systemctl restart x', description: 'restart' }, null, 1) })) };
const STATE = { name: 'plan-x', current: '2, 3', total: 4, sub: 's1', active: [{ point: 2, sub: 's1' }, { point: 3, sub: 's2' }], stopped: false, status: 'waiting_permission', go: GO, ready: 1, done: [1], failed: [] };

const browser = await launch();
for (const [name, view] of VIEWPORTS) {
  const answers = api([{ id: 'u1', role: 'user', text: 'go', time: now - 1000 }]);
  answers['/api/conversations/c1'].workplan = STATE;
  answers['/api/conversations/c1/workplan/waiting'] = WAITING;
  const posts = [];
  const ctx = await stubbedContext(browser, answers, posts, view);
  const { page, errors } = await open(ctx);
  await page.waitForSelector('#workplan-go:not(.hidden) .go-card', { timeout: 5000 }).catch(() => {});
  ok(errors.length === 0, `${name}: no script errors`, errors.join(' | ').slice(0, 200));
  ok(await page.locator('#workplan-go .go-card').count() === 2, `${name}: one card per waiting sub-chat`);
  const text = await page.locator('#workplan-go').innerText();
  ok(/systemctl restart x/.test(text) && /Item 2/.test(text) && /Item 3/.test(text), `${name}: the full description and the item numbers are shown`, text.slice(0, 160));
  const over = await page.evaluate(() => { const e = document.getElementById('workplan-go'); const r = e.getBoundingClientRect(); return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, right: r.right, vw: innerWidth, cards: [...e.querySelectorAll('button')].map((b) => { const q = b.getBoundingClientRect(); return [Math.round(q.width), Math.round(q.height)]; }) }; });
  ok(over.sw <= over.cw && over.right <= over.vw + 1, `${name}: no horizontal overflow`, JSON.stringify(over).slice(0, 200));
  ok(over.cards.every(([w, h]) => w >= 40 && h >= 20 && w < over.vw * 0.8), `${name}: the buttons are real buttons (not squeezed, not full width)`, JSON.stringify(over.cards));
  await page.screenshot({ path: shotPath(`workplan-go-${name}.png`) });
  // Escape (#259) never answers a waiting question of a sub-chat: no answer and no permission post, the list stays
  await page.locator('#workplan-go .go-card').first().locator('.go-allow').focus();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  ok(!posts.some(([m, p]) => m === 'POST' && /(workplan\/sub\/[^/]+\/answer|\/api\/permission\/)/.test(p)) && await page.locator('#workplan-go .go-card').count() === 2, `${name}: Escape does not allow or deny a waiting question`, JSON.stringify(posts).slice(0, 160));
  await page.locator('#workplan-go .go-card').first().locator('.go-allow').click();
  await page.waitForTimeout(300);
  const post = posts.find(([m, p]) => m === 'POST' && /workplan\/sub\/s1\/answer$/.test(p));
  const body = post ? JSON.parse(post[2]) : {};
  ok(post && body.id === 'p1' && body.action === 'allow' && body.expect === 'd1', `${name}: Allow posts the id, the answer and the digest of the action shown`, post?.[2] || 'no post');
  await page.locator('#workplan-go .go-card').nth(1).locator('.go-deny').click();
  await page.waitForTimeout(300);
  const post2 = posts.find(([m, p]) => m === 'POST' && /workplan\/sub\/s2\/answer$/.test(p));
  ok(post2 && JSON.parse(post2[2]).action === 'deny' && JSON.parse(post2[2]).expect === 'd2', `${name}: Deny posts for the second sub-chat`, post2?.[2] || 'no post');
  // no go left: the list disappears
  await page.evaluate(() => document.getElementById('workplan-go').classList.add('hidden'));
  await ctx.close();
}
await browser.close();
finish();
