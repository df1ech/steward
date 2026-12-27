// Reliable sending (#92 drafts, #93 queue over restarts, #94 idempotent sends, #95 send later): server drafts that only
// their writer reads, a stored queue that is re-checked after a restart, a duplicate POST = one message, and scheduled
// messages that are re-checked and run at the lowest level. Usage: node bin/test-send-reliable.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';

const tmp = tempData('sendrel');
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(fake, `#!/usr/bin/env node
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let started = false;
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  const text = typeof msg.message?.content === 'string' ? msg.message.content : JSON.stringify(msg.message?.content);
  if (!started) { started = true; out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-fake', slash_commands: [], mcp_servers: [] }); }
  if (/SLOW/.test(text)) await new Promise((r) => setTimeout(r, 600));
  out({ type: 'assistant', uuid: 'a' + Date.now(), message: { id: 'm' + Date.now(), model: 'claude-fake', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } });
  out({ type: 'result', subtype: 'success', total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 } });
});
`, { mode: 0o755 });
process.env.STEWARD_CLAUDE_BIN = fake;
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
const { ok, done } = counter();
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

const { app, db, agent } = await chatApp();
const rules = await import('../lib/agent/rules.js');
const { active } = await import('../lib/agent/state.js');
const drafts = await import('../lib/chat-drafts.js');
const dedupe = await import('../lib/send-dedupe.js');
const queue = await import('../lib/send-queue.js');
const later = await import('../lib/send-later.js');
const guard = await import('../lib/send-guard.js');
const limit = await import('../lib/limit.js');

const admin = makeUser(db, 'adm', 'admin');
const alice = makeUser(db, 'alice', 'user');
const mallory = makeUser(db, 'mallory', 'user');
const req = (u, method, url, payload) => app.inject({ method, url, payload, headers: { cookie: u.cookie } });
const mine = (u, level = 'read') => agent.fresh(level, '', '', { owner: u.id, noOpen: true });
const userMessages = (id) => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'user'").all(id).map((r) => r.text);
const sysTexts = (id) => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system'").all(id).map((r) => r.text).join('\n');

// ---------- #94 idempotent sends ----------
const c1 = mine(alice);
const body = { text: 'once only', clientId: 'client-id-0001' };
const r1 = await req(alice, 'POST', `/api/conversations/${c1}/message`, body);
const r2 = await req(alice, 'POST', `/api/conversations/${c1}/message`, body);
ok(r1.statusCode === 200 && r2.statusCode === 200, 'both POSTs are answered');
ok(JSON.parse(r2.body).duplicate === true && !JSON.parse(r1.body).duplicate, 'the second POST is marked as a duplicate');
await until(() => userMessages(c1).length >= 1);
await new Promise((r) => setTimeout(r, 200));
ok(userMessages(c1).filter((t) => t === 'once only').length === 1, 'a duplicate POST gives exactly one message');
const r3 = await req(alice, 'POST', `/api/conversations/${c1}/message`, { text: 'no id', attachments: [] });
const r4 = await req(alice, 'POST', `/api/conversations/${c1}/message`, { text: 'no id', attachments: [] });
ok(r3.statusCode === 200 && r4.statusCode === 200 && !JSON.parse(r4.body).duplicate, 'without a client id every POST is a message (older clients)');
ok((await req(alice, 'POST', `/api/conversations/${c1}/message`, { text: 'x', clientId: '../bad id' })).statusCode === 400, 'an invalid client id is refused');
ok((await req(alice, 'POST', `/api/conversations/${c1}/message`, { text: '   ', clientId: 'client-id-0002' })).statusCode === 400
  && (await req(alice, 'POST', `/api/conversations/${c1}/message`, { text: 'retry', clientId: 'client-id-0002' })).statusCode === 200, 'a failed send releases its id so a retry works');
ok(dedupe.claim(c1, 'client-id-0001', Date.now() + 11 * 60_000) === null, 'a receipt expires after the window');
await until(() => agent.statusOf(c1) === 'done');

// ---------- #92 drafts ----------
const c2 = mine(alice);
ok((await req(alice, 'PUT', `/api/conversations/${c2}/draft`, { text: 'half a sentence' })).statusCode === 200, 'a draft is saved');
ok(JSON.parse((await req(alice, 'GET', `/api/conversations/${c2}/draft`)).body).text === 'half a sentence', 'the writer reads the draft back');
ok(JSON.parse((await req(admin, 'GET', `/api/conversations/${c2}/draft`)).body).text === '', 'even an admin does not read another user\'s draft');
ok((await req(mallory, 'GET', `/api/conversations/${c2}/draft`)).statusCode === 404, 'a stranger gets 404 on the draft route');
ok((await req(mallory, 'PUT', `/api/conversations/${c2}/draft`, { text: 'x' })).statusCode === 404 && drafts.get(c2, mallory.id).text === '', 'a stranger cannot write a draft either');
ok((await req(alice, 'PUT', `/api/conversations/${c2}/draft`, { text: 'x'.repeat(100_001) })).statusCode === 400, 'a draft has a size limit');
await req(alice, 'POST', `/api/conversations/${c2}/message`, { text: 'Run this command', clientId: 'client-id-0004' });
ok(drafts.get(c2, alice.id).text === 'half a sentence', 'a message that was not the composer text leaves the draft (#591)');
await req(alice, 'POST', `/api/conversations/${c2}/message`, { text: 'sent now', clientId: 'client-id-0003', fromDraft: true });
ok(drafts.get(c2, alice.id).text === '', 'sending the composer text clears the draft');
await until(() => agent.statusOf(c2) === 'done');

// ---------- #93 the queue over a restart ----------
const c3 = mine(admin, 'read');
agent.send(c3, 'SLOW first', [], { by: 'adm' });
agent.send(c3, 'queued survivor', [], { by: 'adm' });
const stored = db.prepare('SELECT entry FROM sendq_items WHERE conversation = ?').all(c3);
ok(stored.length === 1 && JSON.parse(stored[0].entry).text === 'queued survivor', 'a queued message is stored');
await until(() => agent.statusOf(c3) === 'done' && userMessages(c3).length >= 2);
ok(db.prepare('SELECT COUNT(*) n FROM sendq_items WHERE conversation = ?').get(c3).n === 0, 'the stored queue is emptied when the message starts');

// A restart: what was stored comes back through the normal path. entry(): a stored message with its snapshot.
const entry = (id, by, text, snapOver = {}) => ({ id: `e-${crypto.randomUUID()}`, text, attachments: [], by, snap: { ...guard.snapshot(id, by), ...snapOver } });
const stash = (id, e) => db.prepare('INSERT INTO sendq_items (id, conversation, pos, entry) VALUES (?, ?, 0, ?)').run(e.id, id, JSON.stringify(e));
const restart = (id) => { active.delete(id); queue.restore(); };
const c4 = mine(admin, 'read');
stash(c4, entry(c4, 'adm', 'after restart'));
restart(c4);
ok(await until(() => userMessages(c4).includes('after restart')), 'a stored message is sent again after a restart');
await until(() => agent.statusOf(c4) === 'done');

// Re-checks (restart variant): each failing case drops the message with a line in the chat.
const dropped = async (name, id, e) => {
  stash(id, e); restart(id);
  await new Promise((r) => setTimeout(r, 150));
  ok(!userMessages(id).includes(e.text) && /not sent/.test(sysTexts(id)), `restart: ${name} → message dropped`);
};
const gone = makeUser(db, 'gone', 'user');
const c5 = mine(gone);
const e5 = entry(c5, 'gone', 'from a deleted user');
db.prepare('DELETE FROM sessions WHERE user = ?').run(gone.id); db.prepare('DELETE FROM users WHERE id = ?').run(gone.id);
await dropped('user deleted', c5, e5);
const off = makeUser(db, 'off', 'user');
const c6 = mine(off);
const e6 = entry(c6, 'off', 'from a disabled user');
db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(off.id);
await dropped('user disabled', c6, e6);
const demoted = makeUser(db, 'demoted', 'admin');
const c7 = agent.fresh('all', '', '', { owner: demoted.id });
const e7 = entry(c7, 'demoted', 'from a demoted admin');
db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(demoted.id);
await dropped('role removed on an Everything free chat', c7, e7);

// Lowest level wins: level lowered after planning → runs at the lower level; raised after planning → lowered back.
const c8 = mine(admin, 'read');
const e8 = entry(c8, 'adm', 'level was lowered', { level: 'read' });
agent.setLevel(c8, 'ask');
stash(c8, e8); restart(c8);
ok(await until(() => userMessages(c8).includes('level was lowered')) && db.prepare('SELECT level FROM conversations WHERE id = ?').get(c8).level === 'ask', 'restart: level lowered after planning stays lowered');
await until(() => agent.statusOf(c8) === 'done');
const c9 = mine(admin, 'ask');
const e9 = entry(c9, 'adm', 'level was raised', { level: 'ask' });
agent.setLevel(c9, 'all');
stash(c9, e9); restart(c9);
ok(await until(() => userMessages(c9).includes('level was raised')) && db.prepare('SELECT level FROM conversations WHERE id = ?').get(c9).level === 'ask', 'restart: level raised after planning is brought back to the planned level');
await until(() => agent.statusOf(c9) === 'done');
// Machine rule changed after planning: the lower of the two wins, a machine without a rule in one of them gets none.
const c10 = mine(admin, 'read');
rules.setRules(c10, { alpha: 'free', beta: 'free' });
const e10 = entry(c10, 'adm', 'rules changed', {});
rules.setRules(c10, { alpha: 'read', gamma: 'free' });
stash(c10, e10); restart(c10);
ok(await until(() => userMessages(c10).includes('rules changed')) && JSON.stringify(rules.rulesOf(c10)) === JSON.stringify({ alpha: 'read' }), 'restart: machine rules change → the lowest per machine, others dropped');
await until(() => agent.statusOf(c10) === 'done');
ok(guard.check(c10, null).ok === true, 'an internal send without a snapshot still passes');

// ---------- #95 send later ----------
const sent = [];
const fakeSend = /** @type {any} */ ((id, text, _att, opt) => { sent.push({ id, text, by: opt.by }); });
// One pass with the real send: true once the message has started in its chat.
const deliver = async (id, text, now) => { later.tick(now); return until(() => userMessages(id).includes(text)); };
const NOW = Date.now();
const c11 = mine(alice);
later.schedule(c11, 'alice', 'at five', { at: NOW + 60_000 }, NOW);
ok(later.pending(c11).length === 1, 'a scheduled message is pending');
later.tick(NOW + 30_000, fakeSend);
ok(sent.length === 0, 'not sent before its time');
later.tick(NOW + 61_000, fakeSend);
ok(sent.length === 1 && sent[0].text === 'at five' && sent[0].by === 'alice', 'sent at its time through send()');
later.tick(NOW + 90_000, fakeSend);
ok(sent.length === 1, 'a message is never sent twice');
let threw = false; try { later.schedule(c11, 'alice', 'past', { at: NOW - 1 }, NOW); } catch { threw = true; }
ok(threw, 'a time in the past is refused');
const s2 = later.schedule(c11, 'alice', 'cancel me', { at: NOW + 1000 }, NOW);
ok(later.cancel(c11, s2.id) && later.cancel(c11, s2.id) === false, 'a pending message can be cancelled once');
later.tick(NOW + 5000, fakeSend);
ok(!sent.some((x) => x.text === 'cancel me'), 'a cancelled message is not sent');

// When the limit resets (reuses lib/limit.js): the moment comes from limitReset, plus a margin.
let noReset = false; try { later.schedule(c11, 'alice', 'when reset', { reset: true }, NOW); } catch { noReset = true; }
ok(noReset, 'without a known reset moment "when the limit resets" is refused');
const RESET = NOW + 3_600_000;
limit.note('five_hour', 0.5, RESET, 'test', NOW);
const s3 = later.schedule(c11, 'alice', 'after reset', { reset: true }, NOW);
ok(s3.at > RESET && s3.kind === 'reset', 'the message waits for the reset plus a margin');
later.tick(RESET - 1000, fakeSend);
ok(!sent.some((x) => x.text === 'after reset'), 'not sent before the reset');
later.tick(s3.at + 1000, fakeSend);
ok(sent.some((x) => x.text === 'after reset'), 'sent after the reset');

// Re-check at sending time, per case.
const failedWhy = (id) => db.prepare("SELECT error FROM sendlater_items WHERE id = ?").get(id)?.error;
const plan = (id, by, text) => later.schedule(id, by, text, { at: NOW + 1000 }, NOW).id;
const c12 = mine(admin, 'read');
plan(c12, 'adm', 'lowered level');
agent.setLevel(c12, 'ask');
ok(await deliver(c12, 'lowered level', NOW + 2000) && db.prepare('SELECT level FROM conversations WHERE id = ?').get(c12).level === 'ask', 'later: level lowered after planning → runs at the lower level');
const c13 = mine(admin, 'ask');
plan(c13, 'adm', 'raised level');
agent.setLevel(c13, 'all');
ok(await deliver(c13, 'raised level', NOW + 2000) && db.prepare('SELECT level FROM conversations WHERE id = ?').get(c13).level === 'ask', 'later: level raised after planning → brought back to the planned level');
const dm = makeUser(db, 'dm2', 'admin');
const c14 = agent.fresh('all', '', '', { owner: dm.id });
const l3 = plan(c14, 'dm2', 'role gone');
db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(dm.id);
later.tick(NOW + 2000, fakeSend);
ok(!sent.some((x) => x.text === 'role gone') && /role/.test(failedWhy(l3) || ''), 'later: role removed → not sent, reason stored');
const gone2 = makeUser(db, 'gone2', 'user');
const c15 = mine(gone2);
const l4 = plan(c15, 'gone2', 'user gone');
db.prepare('DELETE FROM sessions WHERE user = ?').run(gone2.id); db.prepare('DELETE FROM users WHERE id = ?').run(gone2.id);
later.tick(NOW + 2000, fakeSend);
ok(!sent.some((x) => x.text === 'user gone') && /no longer exists/.test(failedWhy(l4) || ''), 'later: user deleted → not sent');
const off2 = makeUser(db, 'off2', 'user');
const c16 = mine(off2);
const l5 = plan(c16, 'off2', 'user off');
db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(off2.id);
later.tick(NOW + 2000, fakeSend);
ok(!sent.some((x) => x.text === 'user off') && /disabled/.test(failedWhy(l5) || ''), 'later: user disabled → not sent');
const c17 = mine(admin, 'read');
rules.setRules(c17, { alpha: 'free' });
plan(c17, 'adm', 'rule changed');
rules.setRules(c17, { alpha: 'read' });
ok(await deliver(c17, 'rule changed', NOW + 2000) && rules.rulesOf(c17).alpha === 'read', 'later: machine rule changed → the lower rule applies');
const c18 = mine(admin, 'read');
plan(c18, 'adm', 'rule raised');
rules.setRules(c18, { alpha: 'free' });
ok(await deliver(c18, 'rule raised', NOW + 2000) && JSON.stringify(rules.rulesOf(c18)) === '{}', 'later: machine rule added after planning is taken away again');

// #800: a permanent rule made after the planning counts for the whole chat, so the message is refused with the reason, unless it
// could do that already.
/** @type {[string, { level?: string, rules?: object, before?: string[], after?: string[], owner?: any, meanwhile?: (id: string) => void }, boolean][]} */
const FIXED = [
  ['a new permanent rule', { after: ['pfSense'] }, false],
  ['one more', { before: ['alpha'], after: ['alpha', 'pfSense'] }, false],
  ['a chat on read-only', { level: 'read', after: ['pfSense'] }, false],
  ['a read rule for that machine', { rules: { pfSense: 'read' }, after: ['pfSense'] }, false],
  ['the free rule taken away meanwhile', { rules: { pfSense: 'free' }, after: ['pfSense'], meanwhile: (id) => rules.setRules(id, {}) }, false],
  ['the same ones', { before: ['pfSense'], after: ['pfSense'] }, true],
  ['one less', { before: ['alpha', 'pfSense'], after: ['alpha'] }, true],
  ['a machine that was free in this chat', { rules: { pfSense: 'free' }, after: ['pfSense'] }, true],
  ['Everything free', { level: 'all', after: ['pfSense'] }, true],
  ['plan mode', { level: 'plan', after: ['pfSense'] }, true],
  ['the chat of a user', { owner: alice, after: ['pfSense'] }, true],
];
for (const [kind, { level = 'ask', rules: own = {}, before = [], after = [], owner = admin, meanwhile }, goes] of FIXED) {
  const c = level === 'all' ? agent.fresh('all', '', '', { owner: owner.id }) : mine(owner, level), text = `#800 ${kind}`, by = owner === alice ? 'alice' : 'adm';
  rules.setFixedRules(before); rules.setRules(c, own);
  const planned = plan(c, by, text), stored = guard.snapshot(c, by);
  rules.setFixedRules(after); meanwhile?.(c);
  later.tick(NOW + 2000, fakeSend);
  const res = guard.check(c, stored), old = { ...stored, fixed: undefined };
  ok(sent.some((x) => x.text === text) === goes && res.ok === goes, `#800 ${kind}: ${goes ? 'sent' : 'not sent'}`, failedWhy(planned) || '');
  if (!goes) ok(/permanent rule was made after it was written \(pfSense\)/.test(failedWhy(planned) || '') && /not sent.*permanent rule/.test(sysTexts(c)), `#800 ${kind}: the reason is in the chat`);
  ok(guard.check(c, old).ok, `#800 ${kind}: a message planned by an older version still goes`);
}
rules.setFixedRules([]);

// #399: the level goes down when it is the turn of the message, not while it waits behind a running turn.
const levelOf = (id) => rules.levelOf(id);
{
  const c = mine(admin, 'read');
  later.schedule(c, 'adm', 'planned on read', { at: NOW + 1000 }, NOW);
  agent.setLevel(c, 'all');
  rules.setRules(c, { alpha: 'free' });
  agent.send(c, 'SLOW running turn', [], { by: 'adm' });
  await until(() => userMessages(c).length === 1);
  later.tick(NOW + 2000);
  ok(!userMessages(c).includes('planned on read') && levelOf(c) === 'all' && rules.rulesOf(c).alpha === 'free', '#399 a scheduled message behind a running turn changes nothing for that turn', levelOf(c));
  ok(db.prepare('SELECT entry FROM sendq_items WHERE conversation = ?').pluck().all(c).some((e) => JSON.parse(e).held && JSON.parse(e).snap.level === 'read'), '#399 it waits with the permissions of the moment it was planned');
  ok(await until(() => userMessages(c).includes('planned on read')) && levelOf(c) === 'read' && JSON.stringify(rules.rulesOf(c)) === '{}', '#399 its own turn runs on the lower permissions', levelOf(c));
  ok(/stays on them until you change them: read-only actions free/.test(sysTexts(c)), '#399 a line says that the chat stays on that level');
  await until(() => agent.statusOf(c) === 'done');
}
{
  const c = agent.fresh('all', '', '', { owner: admin.id });
  agent.send(c, 'SLOW running turn', [], { by: 'adm' });
  agent.send(c, 'typed while busy', [], { by: 'adm' });
  agent.setLevel(c, 'read'); agent.setLevel(c, 'all');
  ok(await until(() => userMessages(c).includes('typed while busy')) && levelOf(c) === 'all' && !/held back/.test(sysTexts(c)), '#399 a message typed during a turn runs on the level of the chat, as before');
  await until(() => agent.statusOf(c) === 'done');
}
{
  const c = mine(admin, 'read'), planner = makeUser(db, 'planner', 'admin');
  later.schedule(c, 'planner', 'of a user who goes', { at: NOW + 1000 }, NOW);
  agent.send(c, 'SLOW running turn', [], { by: 'adm' });
  later.tick(NOW + 2000);
  agent.send(c, 'the one behind it', [], { by: 'adm' });
  db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(planner.id);
  ok(await until(() => userMessages(c).includes('the one behind it')) && !userMessages(c).includes('of a user who goes') && /user planner is disabled/.test(sysTexts(c)), '#399 the sender is checked again at that moment; the message behind it still goes');
  await until(() => agent.statusOf(c) === 'done');
}
{
  const c = mine(admin, 'read');
  const first = entry(c, 'adm', 'SLOW stored on read'), second = entry(c, 'adm', 'stored on strict', { level: 'ask' });
  for (const [i, e] of [first, second].entries()) db.prepare('INSERT INTO sendq_items (id, conversation, pos, entry) VALUES (?, ?, ?, ?)').run(e.id, c, i, JSON.stringify(e));
  restart(c);
  await until(() => userMessages(c).includes('SLOW stored on read'));
  ok(levelOf(c) === 'read', '#399 restart: a message further back in the queue does not lower the one before it', levelOf(c));
  ok(await until(() => userMessages(c).includes('stored on strict')) && levelOf(c) === 'ask', '#399 restart: it runs on its own level when its turn comes', levelOf(c));
  await until(() => agent.statusOf(c) === 'done');
}

// Routes: owner may plan, a stranger gets 404, a user may not plan in an Everything free chat.
const c19 = mine(alice);
const pr = await req(alice, 'POST', `/api/conversations/${c19}/later`, { text: 'via route', at: Date.now() + 3_600_000 });
ok(pr.statusCode === 200, 'the owner schedules via the route');
const lid = JSON.parse(pr.body).id;
ok((await req(mallory, 'POST', `/api/conversations/${c19}/later`, { text: 'evil', at: Date.now() + 3_600_000 })).statusCode === 404, 'a stranger cannot schedule in someone else\'s chat (404)');
ok((await req(mallory, 'GET', `/api/conversations/${c19}/later`)).statusCode === 404, 'a stranger cannot list scheduled messages');
ok((await req(mallory, 'DELETE', `/api/conversations/${c19}/later/${lid}`)).statusCode === 404 && later.pending(c19).length === 1, 'a stranger cannot cancel');
ok((await req(admin, 'DELETE', `/api/conversations/${c19}/later/${lid}`)).statusCode === 200, 'an admin can cancel');
const open = mine(alice);
rules.setRules(open, { alpha: 'free' });
ok((await req(alice, 'POST', `/api/conversations/${open}/later`, { text: 'free chat', at: Date.now() + 3_600_000 })).statusCode === 403, 'a user cannot schedule in a chat with a free rule (403)');

done();
