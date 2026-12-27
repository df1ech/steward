// Scheduled tasks, send-later, limits, restart guard, sidebar and self check: the gaps of the second audit (#793 - #807).
// Every ticket is tested over its variants. No model call. Usage: node bin/test-audit-planning.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFakeClaude, useFakeClaude } from './fixtures/fake-claude.mjs';
import { counter } from './fixtures/harness.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-planning-'));
const answerFile = path.join(tmp, 'answer.txt');
fs.writeFileSync(answerFile, 'ok');
useFakeClaude(writeFakeClaude(tmp, { answerFile, turnsLog: path.join(tmp, 'turns.log') }), tmp);
process.env.STEWARD_TIME_ZONE = 'Europe/Brussels';
const bin = path.join(tmp, 'claude-version');
fs.writeFileSync(bin, '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 });
process.env.STEWARD_CLAUDE_BIN = bin;
process.env.STEWARD_CREDENTIALS = path.join(tmp, 'credentials.json');
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
fs.writeFileSync(process.env.STEWARD_CREDENTIALS, JSON.stringify({ claudeAiOauth: { accessToken: 'test-only', expiresAt: Date.now() + 3_600_000 } }));
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const P = await import('../lib/planning.js');
const later = await import('../lib/send-later.js');
const limit = await import('../lib/limit.js');
const { zonedToMs, msToZoned } = await import('../lib/planning-extras.js');
const Z = 'Europe/Brussels', MIN = 60_000, H = 60 * MIN, DAY = 24 * H;
const notes = [];
const silent = /** @type {any} */ (() => {}); // a sender that sends nothing
P.hooks.notify = (_kind, n) => notes.push(n.text);
const day = (offset) => msToZoned(Date.now() + offset * DAY, Z).slice(0, 10);
const NOON = zonedToMs(`${day(1)}T12:00`, Z);
const weekday = (ms) => new Date(`${msToZoned(ms, Z).slice(0, 10)}T12:00Z`).getUTCDay();
const task = (over) => {
  const id = P.make({ name: 'T', assignment: 'x', kind: 'daily', time: '07:00', days: [0, 1, 2, 3, 4, 5, 6], level: 'ask', notify_only: true, ...over });
  return id;
};
const set = (id, cols) => db.prepare(`UPDATE plannings SET ${Object.keys(cols).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(cols), id);
const clear = () => db.exec('DELETE FROM plannings');
const missedLines = () => db.prepare("SELECT text FROM events WHERE text LIKE '%missed its run%'").all().map((e) => e.text);

// ---- #793: a moment just inside the window runs at the start; a missed one is reported up to a week back ----
{
  clear();
  const hhmm = msToZoned(Date.now() - MIN, Z).slice(11);
  const id = task({ time: hhmm });
  set(id, { created: Date.now() - 3 * DAY });
  P.start();
  ok(P.get(id).last > 0, '#793 a task due just before the start runs at once, not at the first round 20 s later');
  const seven = zonedToMs(`${day(1)}T07:00`, Z);
  for (const late of [MIN * 5, DAY, 3 * DAY, 6 * DAY]) {
    clear();
    const w = task({ days: [weekday(seven)] });
    set(w, { created: seven - 3 * DAY });
    db.exec('DELETE FROM events');
    P.reportMissed(seven + late); P.reportMissed(seven + late + MIN);
    ok(missedLines().length === 1, `#793 a weekly task missed is reported once, ${late / H} h later`, JSON.stringify(missedLines()));
  }
  clear();
  const w = task({});
  set(w, { created: seven - 3 * DAY });
  db.exec('DELETE FROM events');
  P.reportMissed(seven + 100_000);
  ok(!missedLines().length, '#793 a moment that still runs is not reported as missed, nor an older one', JSON.stringify(missedLines()));
}

// ---- #794: a passed one-time task ----
{
  clear();
  const future = msToZoned(Date.now() + 2 * H, Z);
  const once = () => task({ kind: 'once', at: future });
  const passed = Math.floor((Date.now() - 9 * DAY) / MIN) * MIN;
  for (const [label, last] of [['never ran', null], ['has run', passed]]) {
    const id = once();
    set(id, { at: passed, active: 0, last });
    let why = '';
    try { P.change(id, { active: true }); } catch (e) { why = e.message; }
    ok(/passed/.test(why) && P.get(id).active === 0, `#794 switching on a passed one-time task that ${label} is refused`, why);
    why = '';
    try { P.change(id, { name: 'Renamed', at: msToZoned(passed, Z), active: false }); } catch (e) { why = e.message; }
    ok(!why && P.get(id).name === 'Renamed' && P.get(id).at === passed, `#794 renaming it through the form works (${label})`, why);
  }
  const id = once();
  const odd = passed + 37_000; // stored by the API with seconds
  set(id, { at: odd, last: odd + 1000 });
  P.change(id, { name: 'Again', at: msToZoned(odd, Z) });
  ok(P.get(id).at === odd && P.get(id).last > 0, '#794 the same minute from the form keeps a stored moment with seconds and its run');
}

// ---- #795: a moment before the task was made or rescheduled is never due ----
{
  const seven = zonedToMs(`${day(1)}T07:00`, Z), at = seven + 30_000;
  const base = { active: 1, kind: 'daily', time: '07:00', days: '[0,1,2,3,4,5,6]', last: null };
  ok(P.mustNow({ ...base, created: seven - DAY }, at), '#795 a daily task made yesterday is due');
  ok(!P.mustNow({ ...base, created: seven + 20_000 }, at), '#795 made just after the moment: not due');
  ok(!P.mustNow({ ...base, created: seven - DAY, since: seven + 20_000 }, at), '#795 switched on or moved just after the moment: not due');
  const inter = { active: 1, kind: 'interval', hours: 24, created: at - 30 * DAY, last: at - 10 * DAY };
  ok(P.mustNow(inter, at) && !P.mustNow({ ...inter, since: at - H }, at) && P.mustNow({ ...inter, since: at - 25 * H }, at), '#795 an interval counts again from the moment it was switched on');
  clear();
  const id = task({ kind: 'interval', hours: 24 });
  set(id, { since: 5, held_until: 7 });
  P.change(id, { name: 'Other name' });
  ok(P.get(id).since === 5 && P.get(id).held_until === 7, '#795 a rename does not restart the interval or drop a waiting run');
  for (const change of [{ hours: 12 }, { active: false }, { active: true }, { kind: 'daily', days: [1] }, { time: '08:00' }]) {
    set(id, { since: 5 });
    P.change(id, change);
    ok(P.get(id).since > 5, `#795 ${JSON.stringify(change)} counts as a change of the schedule`);
  }
}

// ---- #796: a rejection that arrives while the usage is being fetched stays ----
{
  let stored = { status: 'allowed', unifiedWindows: {} };
  const reset = Math.round((Date.now() + H) / 1000);
  for (const win of ['five_hour', 'seven_day']) {
    stored = { status: 'allowed', unifiedWindows: {} };
    const fetcher = async () => {
      limit.onEvent({ status: 'rejected', resetsAt: reset, unifiedWindows: { [win]: { utilization: 1, resetsAt: reset, status: 'rejected' } } }, Date.now(), (l) => { stored = l; });
      return { ok: true, status: 200, json: async () => ({ [win]: { utilization: 100, resets_at: new Date(reset * 1000).toISOString() } }) };
    };
    await limit.tap({ now: Date.now() + (win === 'seven_day' ? 40 * MIN : 0), fetcher, current: () => stored, set: (l) => { stored = l; } });
    ok(stored.status === 'rejected' && stored.unifiedWindows[win].status === 'rejected', `#796 ${win}: rejected survives the fetch`, JSON.stringify(stored));
  }
}

// ---- #797: the status page after a reset without a new measurement ----
{
  const { limitsCheck } = await import('../lib/status.js');
  const now = Date.now(), past = Math.round((now - 2 * H) / 1000), next = Math.round((now + H) / 1000);
  /** @type {[string, Record<string, unknown>, string][]} */
  const cases = [
    ['rejected, reset passed', { status: 'rejected', resetsAt: past, unifiedWindows: { five_hour: { utilization: 1, resetsAt: past } } }, 'ok'],
    ['rejected, only windows carry a reset', { status: 'rejected', unifiedWindows: { five_hour: { utilization: 1, resetsAt: past } } }, 'ok'],
    ['100% window passed', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 1, resetsAt: past } } }, 'ok'],
    ['week still full', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 1, resetsAt: past }, seven_day: { utilization: 0.95, resetsAt: next } } }, 'warn'],
    ['rejected, reset to come', { status: 'rejected', resetsAt: next, unifiedWindows: { five_hour: { utilization: 1, resetsAt: next } } }, 'error'],
  ];
  for (const [label, value, state] of cases) {
    const c = limitsCheck({ updated: now - 3 * H, ...value }, now);
    ok(c.state === state, `#797 ${label}: ${state}`, JSON.stringify(c));
  }
}

// ---- #798 and #805: messages for later ----
{
  const chat = agent.fresh('ask', '', '', {});
  const measure = (win, util, reset, now) => db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,0,?)').run(now - 1000, win, util, reset, 'usage');
  const lines = () => db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation = ? AND text LIKE '%The scheduled message waits%'").get(chat).n;
  for (const [label, weekly, full, said] of [['at the 5-hour reset, week full', false, 'seven_day', 1], ['at the weekly reset, week full', true, 'seven_day', 0], ['at the 5-hour reset, session full', false, 'five_hour', 0]]) {
    db.exec('DELETE FROM limit_measurements; DELETE FROM sendlater_items; DELETE FROM messages');
    measure('five_hour', 0.5, NOON + H, NOON); measure('seven_day', 0.5, NOON + 2 * H, NOON);
    later.schedule(chat, null, 'go', { reset: true, weekly }, NOON);
    const due = NOON + (weekly ? 2 * H : H) + 2 * MIN;
    db.exec('DELETE FROM limit_measurements');
    measure(full, 1, due + 3 * DAY, due);
    later.tick(due, silent);
    ok(lines() === said, `#798 ${label}: ${said ? 'the chat says so' : 'no line'}`, String(lines()));
  }
  db.exec('DELETE FROM limit_measurements; DELETE FROM sendlater_items');
  const row = (id) => db.prepare('SELECT * FROM sendlater_items WHERE id = ?').get(id);
  const sent = later.schedule(chat, null, 'secret one', { at: Date.now() + MIN }).id;
  const cancelled = later.schedule(chat, null, 'secret two', { at: Date.now() + H }).id;
  const failed = later.schedule(chat, null, 'secret three', { at: Date.now() + MIN }).id;
  later.cancel(chat, cancelled);
  let n = 0;
  later.tick(Date.now() + 2 * MIN, /** @type {any} */ (() => { if (n++) throw new Error('boom'); }));
  for (const [label, id] of [['sent', sent], ['cancelled', cancelled], ['failed', failed]]) ok(row(id) && row(id).status !== 'pending' && row(id).text === '', `#805 a ${label} message keeps no text`, JSON.stringify(row(id)));
  later.tick(Date.now() + 40 * DAY, silent);
  ok(!db.prepare('SELECT COUNT(*) n FROM sendlater_items').get().n, '#805 finished rows are gone after 30 days');
  for (const [label, conv, at] of [['an unknown chat', 'nope', Date.now() + H], ['a date far ahead', chat, 8.64e15 - 1], ['more than a year ahead', chat, Date.now() + 400 * DAY]]) {
    let why = '';
    try { later.schedule(conv, null, 'x', { at }); } catch (e) { why = e.message; }
    ok(why, `#805 ${label} is refused`, why);
  }
}

// ---- #799: the same rules in another order are not lower ----
{
  const { sameRules, setRules, levelOf } = await import('../lib/agent/rules.js');
  const guard = await import('../lib/send-guard.js');
  const table = [[{ a: 'read', b: 'free' }, { b: 'free', a: 'read' }, true], [{ a: 'read' }, { a: 'free' }, false], [{ a: 'read' }, { a: 'read', b: 'read' }, false], [{}, {}, true], [['a'], { a: 'free' }, true]];
  for (const [a, b, same] of table) ok(sameRules(a, b) === same, `#799 ${JSON.stringify(a)} and ${JSON.stringify(b)}: ${same}`);
  const chat = agent.fresh('ask', '', '', {});
  setRules(chat, { alpha: 'read', beta: 'free' });
  const snap = guard.snapshot(chat, null);
  setRules(chat, { beta: 'free', alpha: 'read' });
  ok(levelOf(chat) && guard.check(chat, snap).lowered === false, '#799 a message planned before the reorder is not called lowered');
}

// ---- #802: after the quiet time the guard names the chat that keeps it waiting ----
{
  const restart = await import('../lib/restart.js');
  const Database = (await import('better-sqlite3')).default;
  const d = new Database(':memory:');
  d.exec("CREATE TABLE conversations (id TEXT, title TEXT, turn TEXT); CREATE TABLE workplan_runs (parent TEXT, name TEXT, extra TEXT, status TEXT)");
  d.prepare("INSERT INTO conversations VALUES ('own', 'Own', NULL), ('other', 'Other', NULL)").run();
  for (const [settleMs, maxMs] of [[8000, 5000], [8000, 0]]) {
    d.prepare("UPDATE conversations SET turn = NULL").run();
    let t = 0;
    const r = await restart.wait({ d, except: 'own', maxMs, settleMs, now: () => t, active: () => true, sleep: async (ms) => { t += ms; d.prepare("UPDATE conversations SET turn = 'busy' WHERE id = 'other'").run(); } });
    ok(!r.calm && r.busy[0].id === 'other', `#802 a turn that started in the quiet time is the one named (max ${maxMs} ms)`, JSON.stringify(r));
  }
}

// ---- #803: every chat that waits on the When-full choice is in the sidebar ----
{
  const { needsByChat } = await import('../lib/sidebar-state.js');
  const { markFull, closeFull } = await import('../lib/agent/state.js');
  markFull('plain', 1);
  ok(needsByChat().get('plain') === 'full', '#803 an ordinary chat waiting on "context full"');
  closeFull('plain');
  ok(!needsByChat().has('plain'), '#803 and gone once answered');
}

// ---- #804: a scan that did not run is tried again after six hours ----
{
  const dep = await import('../lib/dep-scan.js');
  ok(dep.nextAfter(true, 168 * H) === 168 * H && dep.nextAfter(false, 168 * H) === 6 * H && dep.nextAfter(false, 2 * H) === 2 * H, '#804 failed: 6 h (never longer than the interval); ran: the interval');
  const now = Date.now();
  db.exec('DELETE FROM dep_scan_runs');
  db.prepare("INSERT INTO dep_scan_runs (at, ran, reason, state, findings) VALUES (?, 0, 'offline', 'not-run', '[]')").run(now - H);
  ok(Math.abs(dep.firstDelay(now) - 5 * H) < MIN, '#804 also after a restart', String(dep.firstDelay(now)));
}

// ---- #807: the smoke test is in the cost log ----
{
  const cli = await import('../lib/cli-version.js');
  const before = db.prepare('SELECT COUNT(*) n FROM cost_log').get().n;
  async function* once() { yield { type: 'result', subtype: 'success', result: 'no', total_cost_usd: 0.02, usage: { input_tokens: 3 } }; }
  await cli.smokeTest({ once });
  const added = db.prepare('SELECT amount FROM cost_log').all().slice(before);
  ok(added.length >= 1 && added.every((x) => x.amount === 0.02), '#807 the turns of the smoke test are booked', JSON.stringify(added));
}
done();
