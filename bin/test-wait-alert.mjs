#!/usr/bin/env node
// #221 part 2: the wait watchdog acting on its findings (lib/workplan/wait-alert.js): main chat line, read-only
// investigation chat, notification with a link, Checkmk state waiting-pointless; dedupe, backoff and a cap per hour; no
// finding for a paused sub-chat, one waiting for a limit, or sleep/poll findings of the delivering sub-chat (lever.except).
// Real processes of our own user with a fake lock (flock in flock) and sleeps, plus a fake collector for the bookkeeping.
// Finally the work plan rule in the system prompt of a sub-chat (lib/agent/prompts.js).
// Usage: node bin/test-wait-alert.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { createWaitAlert, splitSpec, exceptIds, findRoots, findingKey, remoteTargets, SLEEP_KINDS, ALERT_DEFAULTS } = await import('../lib/workplan/wait-alert.js');
const { checkmkLines, withWaitFindings } = await import('../lib/workplan/stall.js');

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-alert-'));
const MIN = 60_000;

function fakeAgent() {
  const a = { made: [], sent: [], stopped: [], busy: new Set(), owners: [], titles: [] };
  a.fresh = (level) => { const id = `inv-${a.made.length + 1}`; a.made.push({ id, level }); a.busy.add(id); return id; };
  a.inheritOwner = (id, from) => a.owners.push([id, from]);
  a.rename = (_id, t) => a.titles.push(t);
  a.send = (id, text) => a.sent.push({ id, text });
  a.isBusy = (id) => a.busy.has(id);
  a.stop = (id) => { a.stopped.push(id); a.busy.delete(id); return true; };
  return a;
}
/** @param {{ runs: any[], collect?: any, roots: any, except?: () => Set<string>, spec?: string }} o */
function harness({ runs, collect = undefined, roots, except = () => new Set(), spec = '' }) {
  let t = 1_000_000_000_000;
  const out = { reports: [], notes: [], ha: [], logs: [], timers: [], agent: fakeAgent() };
  out.w = createWaitAlert({ runs: () => runs, agent: out.agent, levelOf: (id) => out.levels?.[id] || 'read', collect, roots, except, spec: () => out.spec ?? spec, now: () => t,
    report: (id, text, details) => out.reports.push({ id, text, details }), notify: (kind, p) => out.notes.push({ kind, ...p }),
    notifyHA: (title, text) => out.ha.push({ title, text }), setTimer: (fn, ms) => out.timers.push({ fn, ms }), log: (...a) => out.logs.push(a) });
  out.at = (ms) => { t = ms; };
  out.add = (ms) => { t += ms; return t; };
  out.now = () => t;
  return out;
}
const run = (name, slots, extra = {}) => ({ parent: `main-${name}`, name, slots, ...extra });

// ---------- spec and helpers ----------
{
  /** @type {any} */
  const s = splitSpec('lock_min=5 backoff_min=2 alert=0 job.x=/r max_per_hour=x');
  ok(s.alert.backoff_min === 2 && s.alert.alert === 0 && s.alert.max_per_hour === ALERT_DEFAULTS.max_per_hour && s.rest === 'lock_min=5 job.x=/r max_per_hour=x', 'splitSpec: alert keys out, the rest (also a bad alert value) to wait-watch');
  const f = path.join(tmp, 'lever.except');
  fs.writeFileSync(f, 'abc-1');
  ok(exceptIds(f).has('abc-1') && exceptIds(path.join(tmp, 'none')).size === 0, 'exceptIds: the id from the lever.except file, none without file');
  ok(findingKey({ kind: 'deadlock', chat: 'c', lock: { dev: 1, ino: 2 }, args: 'x' }) === 'deadlock|c|lock:1:2' && findingKey({ kind: 'long-sleep', chat: 'c', args: 'sleep 400' }) === 'long-sleep|c|args:sleep 400', 'findingKey: by lock inode, else by arguments (not pid)');
  ok(JSON.stringify(remoteTargets({ processes: [{ args: 'run-on ct:125 ls' }, { args: 'ssh -i /k -p 22 root@proxmox uptime' }, { args: 'sleep 1' }] })) === '["ct:125","root@proxmox"]', 'remoteTargets: run-on target and ssh host');
  ok(SLEEP_KINDS.has('long-sleep') && SLEEP_KINDS.has('poll-finished') && !SLEEP_KINDS.has('deadlock'), 'only sleep/poll kinds are excluded for the delivering sub-chat');
}

// ---------- bookkeeping with a fake collector ----------
{
  let findings = [];
  const seenRoots = [];
  const slots = [{ current: 1, sub: 'S1' }, { current: 2, sub: 'S2', paused: 'paused' }, { current: 3, sub: 'S3', paused: 'pending' }, { current: 4, sub: 'S4', limitUntil: 2e12 }, { current: 5, sub: 'S5', wait: 'full' }, { current: 7, sub: 'S7', wait: 'restart' }, { current: 6, sub: 'LEVER' }];
  const runs = [run('p', slots), run('q', [{ current: 1, sub: 'Q1' }], { sessionWait: { reset: 2e12 } }), run('r', [{ current: 1, sub: 'R1' }], { stopped: true })];
  const h = harness({ runs, roots: (ids) => { seenRoots.push(ids); return ids.map((chat, i) => ({ chat, pid: i + 10 })); }, except: () => new Set(['LEVER']),
    collect: () => ({ findings, trees: [{ chat: 'S1', pid: 10, processes: [{ args: 'run-on proxmox flock /x true' }] }], problems: [], snapshot: { at: 1 } }) });
  const F = (kind, chat, extra = {}) => ({ kind, chat, pid: 99, args: `${kind} args`, summary: `${kind} in ${chat}`, ...extra });
  findings = [F('deadlock', 'S1', { lock: { dev: 1, ino: 7 } }), F('long-sleep', 'S2'), F('long-sleep', 'S4'), F('long-sleep', 'LEVER'), F('poll-finished', 'LEVER'), F('deadlock', 'LEVER', { lock: { dev: 1, ino: 8 } })];
  let r = h.w.tick(true);
  ok(JSON.stringify(seenRoots[0]) === '["S1","LEVER","Q1"]', 'only watched sub-chats are scanned: paused, pause pending, limit wait, When-full, a planned restart and stopped runs are left out; a running item stays watched while another one waits for a reset (17-10)', JSON.stringify(seenRoots[0]));
  ok(r.alerts.length === 2 && r.alerts.every((a) => a.kind === 'deadlock'), 'delivering sub-chat: its sleep and poll findings give nothing, its deadlock still does', JSON.stringify(r.alerts));
  ok(h.agent.made.length === 2 && h.agent.made.every((m) => m.level === 'read') && h.agent.owners[0][1] === 'main-p', 'an investigation chat per finding, level read (read-only), owner of the main chat');
  const b = h.agent.sent[0].text;
  ok(/STRICTLY READ-ONLY/.test(b) && /Never stop, kill or signal a process/.test(b) && /run-on <target>/.test(b) && /proxmox/.test(b) && /Time limit: 15 minutes/.test(b) && b.includes('"kind": "deadlock"'), 'the brief: read-only, no kill, remote via run-on (target from the tree), time limit, evidence');
  ok(h.reports.length === 2 && h.reports[0].id === 'main-p' && h.reports[0].text.includes('#g=inv-1') && h.reports[0].details.workplanPoint === 1, 'a line in the main chat with a link to the investigation');
  ok(h.notes.length === 2 && h.notes[0].kind === 'plan' && h.notes[0].conversation === 'inv-1' && !h.notes[0].title.includes('\n') && h.ha.length === 2, 'notification through the channels: one line, link (conversation) to the investigation chat, also Home Assistant');
  ok(h.timers.length === 2 && h.timers[0].ms === 15 * MIN, 'investigation gets a timeout');
  h.timers[0].fn();
  ok(h.agent.stopped[0] === 'inv-1' && /stopped \(the chat, no process\)/.test(h.reports.at(-1).text), 'after the timeout a still busy investigation chat is stopped (only the chat)');
  h.agent.busy.clear(); h.timers[1].fn();
  ok(h.agent.stopped.length === 1, 'an investigation that finished in time is left alone');

  // Checkmk
  const lines = checkmkLines(withWaitFindings([{ name: 'p', quietMs: 0, state: 'ok', items: [1] }, { name: 'q', quietMs: 0, state: 'ok', items: [1] }], h.w.active()));
  ok(lines.length === 2 && lines[0].startsWith('1 "Steward plan p"') && /waiting-pointless: deadlock \(item 1\), deadlock \(item 6\)/.test(lines[0]), 'Checkmk: WARN waiting-pointless with kind and item', lines[0]);
  ok(lines[1].startsWith('0 "Steward plan q"') && !lines[1].includes('waiting-pointless'), 'run without findings not marked');
  const lone = checkmkLines(withWaitFindings([], { x: [{ kind: 'lock-wait-idle', item: 3 }] }));
  ok(lone.length === 1 && lone[0].startsWith('1 "Steward plan x"') && /waiting-pointless/.test(lone[0]), 'Checkmk: an attended run with a finding (not in the stall report) is added');
  ok(checkmkLines(withWaitFindings([{ name: 'p', quietMs: 70 * MIN, state: 'stalled', items: [1] }], h.w.active()))[0].includes(' stalled: '), 'a stall stays stalled');

  // dedupe and throttle
  h.add(2 * MIN);
  ok(h.w.tick() !== null && h.w.tick() === null, 'scan_sec: a second scan in the same interval is skipped');
  h.add(2 * MIN); r = h.w.tick(true);
  ok(r.alerts.length === 0 && h.agent.made.length === 2 && h.reports.length === 3, 'the same findings again: no new line, investigation or notification (dedupe)');
  // finding gone → forgotten after forget_min → back within backoff: no alert; after the backoff: one
  findings = [];
  h.add(11 * MIN); h.w.tick(true);
  ok(Object.keys(h.w.active()).length === 0, 'findings gone for > forget_min: Checkmk back to OK');
  findings = [F('deadlock', 'S1', { lock: { dev: 1, ino: 7 } })];
  r = h.w.tick(true);
  ok(r.alerts.length === 0 && h.logs.some((l) => l[3] === 'suppressed (backoff)') && h.w.active().p?.length === 1, 'a recurring finding within the backoff: logged, in Checkmk, but no alert');
  findings = []; h.add(11 * MIN); h.w.tick(true);
  h.at(1_000_000_000_000 + 31 * MIN);
  findings = [F('deadlock', 'S1', { lock: { dev: 1, ino: 7 } })];
  r = h.w.tick(true);
  ok(r.alerts.length === 1 && h.agent.made.length === 3, 'after the backoff (30 min) the recurring finding alerts once more');
  findings = []; h.add(11 * MIN); h.w.tick(true);
  h.add(20 * MIN); findings = [F('deadlock', 'S1', { lock: { dev: 1, ino: 7 } })];
  ok(h.w.tick(true).alerts.length === 0, 'backoff doubles (60 min after the second alert)');

  // cap per hour
  const many = harness({ runs: [run('m', [1, 2, 3, 4, 5].map((n) => ({ current: n, sub: `M${n}` })))], roots: (ids) => ids.map((chat, i) => ({ chat, pid: i })),
    collect: () => ({ findings: [1, 2, 3, 4, 5].map((n) => F('long-sleep', `M${n}`)), trees: [], problems: [] }) });
  r = many.w.tick(true);
  ok(r.alerts.length === 5 && many.agent.made.length === 3 && many.reports.filter((x) => /No investigation started/.test(x.text)).length === 2 && many.notes.length === 5, 'max_per_hour=3: 3 investigations, the other 2 findings only a line and a notification');

  // alert=0
  let called = 0;
  const off = harness({ runs: [run('o', [{ current: 1, sub: 'O1' }])], roots: () => [], collect: () => { called++; return { findings: [], trees: [] }; }, spec: 'alert=0' });
  off.w.tick(true);
  ok(called === 0, 'alert=0: no scan at all');
  // a run with only paused slots: nothing is scanned
  let scanned = 0;
  const paused = harness({ runs: [run('z', [{ current: 1, sub: 'Z1', paused: 'paused' }])], roots: () => { scanned++; return []; }, collect: () => { scanned++; return { findings: [], trees: [] }; } });
  paused.w.tick(true);
  ok(scanned === 0, 'only paused sub-chats: /proc is not even read');
}

// ---------- real processes: a fake lock (flock in flock) and sleeps ----------
const children = [];
function start(conv, cmd) {
  const c = spawn('bash', ['-c', cmd], { detached: true, stdio: 'ignore', env: { ...process.env, STEWARD_CONVERSATION: conv } });
  children.push(c); return c;
}
const killAll = () => { for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } } };
process.on('exit', killAll);
try {
  const L = path.join(tmp, 'fake.lock');
  const done = path.join(tmp, 'job.done');
  fs.writeFileSync(done, 'done');
  const tag = `${process.pid}-${Date.now()}`;
  const ids = { normal: `t-normal-${tag}`, paused: `t-paused-${tag}`, limit: `t-limit-${tag}`, lever: `t-lever-${tag}`, poll: `t-poll-${tag}` };
  const lasting = [];
  lasting.push(start(ids.normal, `flock ${L} bash -c 'flock ${L} sleep 600' & sleep 400 & wait`));
  start(ids.paused, 'sleep 401 & wait');
  start(ids.limit, 'sleep 402 & wait');
  start(ids.lever, `sleep 403 & until [ -e ${done} ]; do sleep 120; done; sleep 404; wait`);
  start(ids.poll, `until [ -e ${done} ]; do sleep 120; done`);
  await sleep(1500);
  // the poll loops already saw the file and moved on, unless we let the file appear later: recreate the situation
  // with a loop that waits for a file that is there only after its first check
  const later = path.join(tmp, 'later.done');
  lasting.push(start(ids.poll, `until [ -e ${later} ]; do sleep 120; done`));
  lasting.push(start(ids.lever, `until [ -e ${later} ]; do sleep 120; done`));
  await sleep(800);
  fs.writeFileSync(later, 'done');
  await sleep(300);
  const roots = findRoots(Object.values(ids));
  ok(roots.filter((r) => r.chat === ids.normal).length === 1 && roots.some((r) => r.chat === ids.lever), 'findRoots: the top process per chat from STEWARD_CONVERSATION in /proc/<pid>/environ', JSON.stringify(roots.map((r) => r.chat.split('-')[1])));
  const leverFile = path.join(tmp, 'lever-real.except');
  fs.writeFileSync(leverFile, ids.lever);
  const runs = [run('real', [{ current: 1, sub: ids.normal }, { current: 2, sub: ids.paused, paused: 'paused' }, { current: 3, sub: ids.limit, limitUntil: Date.now() + 3600e3 }, { current: 4, sub: ids.lever }, { current: 5, sub: ids.poll }])];
  const h = harness({ runs, roots: (x) => findRoots(x), except: () => exceptIds(leverFile), spec: 'grace_sec=0 max_per_hour=10' });
  h.at(Date.now());
  const r = h.w.tick(true);
  const kinds = r.findings.map((f) => `${f.kind}@${Object.keys(ids).find((k) => ids[k] === f.chat)}`).sort();
  ok(kinds.includes('deadlock@normal') && kinds.includes('long-sleep@normal'), 'real fake-lock: deadlock (flock in flock) and the long sleep of the normal sub-chat are found', kinds.join(' '));
  ok(kinds.includes('poll-finished@poll'), 'real poll loop on a finished job (done-file present) is found', kinds.join(' '));
  ok(!kinds.some((k) => /@(paused|limit)$/.test(k)), 'paused sub-chat and sub-chat waiting on a limit: no finding');
  ok(!kinds.some((k) => /@lever$/.test(k)), 'delivering sub-chat (id in lever.except): its sleep and its poll give no finding');
  ok(r.alerts.length === r.findings.length && h.agent.made.length === r.findings.length && h.reports.length === r.findings.length, 'one alert + investigation + line per finding');
  const again = h.w.tick(true);
  ok(again.findings.length === r.findings.length && again.alerts.length === 0, 'second scan: same findings, no new alert');
  const cm = checkmkLines(withWaitFindings([], h.w.active()));
  ok(cm.length === 1 && cm[0].startsWith('1 ') && /waiting-pointless/.test(cm[0]), 'Checkmk WARN waiting-pointless for the real run', cm[0]);
  // the same lever sub-chat without the except file: its sleep does alert (the exclusion is what kept it quiet)
  const h2 = harness({ runs: [run('real2', [{ current: 4, sub: ids.lever }])], roots: (x) => findRoots(x), except: () => new Set(), spec: 'grace_sec=0' });
  const ctl = h2.w.tick(true).findings.map((f) => f.kind);
  ok(ctl.includes('long-sleep') && ctl.includes('poll-finished'), 'control: without lever.except the same sleep and poll are findings', ctl.join(' '));
  const alive = lasting.every((c) => { try { process.kill(c.pid, 0); return true; } catch { return false; } });
  ok(alive, 'no process was stopped by the watchdog');
} finally { killAll(); }

// ---------- read-only, no automatic kill ----------
{
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'workplan', 'wait-alert.js'), 'utf8');
  ok(!/process\.kill|child_process|execSync|spawn\(|writeFileSync|unlinkSync|rmSync/.test(src), 'wait-alert.js has no kill, child processes or file writes');
}

// ---------- the work plan rule in the sub-chat system prompt ----------
{
  const agent = await import('../lib/agent.js');
  const { saveSwitches, switchesOf } = await import('../lib/agent/switches.js');
  const { instructions, SUBCHAT_WAIT_RULE } = await import('../lib/agent/prompts.js');
  const sub = agent.fresh('ask', '', '');
  saveSwitches(sub, { ...switchesOf(sub), workplanChoice: { model: 'sonnet' } });
  const plain = agent.fresh('ask', '', '');
  ok(/more than 10 minutes/.test(SUBCHAT_WAIT_RULE) && /Report it in your status/.test(SUBCHAT_WAIT_RULE), 'rule: a lock wait > 10 min is reported in the status');
  ok(instructions(sub).includes(SUBCHAT_WAIT_RULE) && !instructions(plain).includes(SUBCHAT_WAIT_RULE) && !instructions(null).includes(SUBCHAT_WAIT_RULE), 'only work plan sub-chats get the rule');
  saveSwitches(sub, { ...switchesOf(sub), kind: 'code' });
  ok(instructions(sub).includes(SUBCHAT_WAIT_RULE) && instructions(sub).includes('# Code item'), 'a code item sub-chat gets it too');
}

// ---- #907: the investigation chat is never looser than the main chat ----
for (const [main, want] of [['ask', 'ask'], ['plan', 'ask'], ['read', 'read'], ['all', 'read']]) {
  const h = harness({ runs: [run('s', [{ current: 1, sub: 'S' }])], roots: () => [], collect: () => ({ findings: [{ kind: 'deadlock', chat: 'S', args: 'x', summary: 'stuck' }], trees: [], problems: [] }) });
  h.levels = { 'main-s': main };
  h.w.tick(true);
  ok(h.agent.made[0]?.level === want, `#907 main chat on ${main}: investigation on ${want}`, String(h.agent.made[0]?.level));
}

console.log(`\n${good} OK, ${bad} failed`);
process.exit(bad ? 1 : 0);
