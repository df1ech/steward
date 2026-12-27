// Watchdog for pointless waiting (#221), part 2: acting on the findings of lib/workplan/wait-watch.js. Every scan looks
// at the process trees of the running work plan sub-chats. A new finding gets, once (dedupe per finding, backoff per
// sub-chat and kind, a cap per hour):
//   - a line in the main chat,
//   - a read-only investigation chat (permission level "read", started through Steward itself) with the evidence and a
//     short time limit: find the cause and report. Stopping processes or changing the plan needs the usual go,
//   - a notification through the existing channels (Web Push/ntfy/Telegram/... and Home Assistant): one line plus a
//     link to that investigation chat,
//   - the state waiting-pointless (WARN) in the Checkmk output of GET /api/workplan-stall?format=checkmk.
// Nothing is ever stopped or signalled automatically. No finding for a sub-chat that is paused on purpose (#267), that
// waits for a session/usage limit, a When-full answer or the restart it announced (an investigation chat would hold that
// restart up), and no sleep/poll finding for the sub-chat that delivers
// Steward and waits for the calm restart (its id is in the lever.except file).
//
// Extra keys in the same config string (limits.wait_watch / STEWARD_WAIT_WATCH) as the rules of wait-watch.js:
//   alert=1            0 = the watchdog does not scan at all
//   scan_sec=120       seconds between two scans
//   backoff_min=30     a finding of the same kind in the same sub-chat after an earlier one: wait this long, doubling;
//                      one that is still there when the wait is over alerts then
//   backoff_max_min=360  ... up to this
//   inv_timeout_min=15 an investigation chat still busy after this long is stopped (the chat, never a process)
//   max_per_hour=3     at most this many investigations per hour over all plans
//   forget_min=10      a finding not seen for this long is over (Checkmk back to OK; the backoff stays)
import { levelOf } from '../agent/rules.js';
import fs from 'node:fs';
import path from 'node:path';
import { MINUTE } from '../time.js';
import { config } from '../config.js';
import { event } from '../db.js';
import { DELIVERY_EXCEPT } from '../paths.js';
import { collect as realCollect, commandWords } from './wait-watch.js';
import { sessionLimit } from '../limit.js';
import { fill, tk as tt } from '../text.js';
import { logAction } from './supervise-sub.js';
import { notify } from '../agent/notify.js';

export const ALERT_DEFAULTS = Object.freeze({ alert: 1, scan_sec: 120, backoff_min: 30, backoff_max_min: 360, inv_timeout_min: 15, max_per_hour: 3, forget_min: 10 });
// The kinds the delivering sub-chat may cause itself with its sleep loop while waiting for the calm restart.
export const SLEEP_KINDS = new Set(['long-sleep', 'poll-finished']);
const EVIDENCE_MAX = 6000;
const HOUR = 60 * MINUTE;

// "key=value ..." → { alert: {...}, rest: spec for wait-watch without the alert keys }
export function splitSpec(spec = '') {
  const alert = { ...ALERT_DEFAULTS }, rest = [];
  for (const item of String(spec || '').split(/[\s,]+/).filter(Boolean)) {
    const m = /^([\w.-]+)=(.+)$/.exec(item);
    const n = m ? Number(m[2]) : NaN;
    if (m && m[1] in ALERT_DEFAULTS && Number.isFinite(n) && n >= 0) alert[m[1]] = n; else rest.push(item);
  }
  return { alert, rest: rest.join(' ') };
}

// The ids in the lever.except file (one or more chat ids, whitespace separated); none if it is absent.
export function exceptIds(file = DELIVERY_EXCEPT) {
  try { return new Set(fs.readFileSync(file, 'utf8').split(/\s+/).filter(Boolean)); } catch { return new Set(); }
}

// The top processes of each chat: own processes whose environment has STEWARD_CONVERSATION=<id> (set for the Claude CLI
// of every chat, inherited by its tools) and whose parent does not. Read-only; other users' environ is not readable.
export function findRoots(ids, { root = '/proc' } = {}) {
  const want = new Set(ids), conv = new Map(), parent = new Map();
  if (!want.size) return [];
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)); } catch { return []; }
  for (const n of names) {
    try {
      const env = fs.readFileSync(path.join(root, n, 'environ'), 'utf8').split('\0');
      const c = env.find((e) => e.startsWith('STEWARD_CONVERSATION='))?.slice(21);
      if (!c || !want.has(c)) continue;
      const stat = fs.readFileSync(path.join(root, n, 'stat'), 'utf8');
      conv.set(Number(n), c);
      parent.set(Number(n), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch { /* gone, or not ours */ }
  }
  return [...conv].filter(([pid, c]) => conv.get(parent.get(pid)) !== c).map(([pid, chat]) => ({ chat, pid }));
}

// What makes one finding the same finding in the next scan: the kind, the chat and what is waited for.
export function findingKey(f) {
  const what = f.lock ? `lock:${f.lock.dev}:${f.lock.ino}` : f.target ? `target:${f.target.pid || f.target.file}` : `args:${f.args}`;
  return `${f.kind}|${f.chat}|${what}`;
}

// Remote targets in the tree (ssh / run-on), so the investigation also looks at locks on the Proxmox host or a CT.
export function remoteTargets(tree) {
  const out = new Set();
  for (const p of tree?.processes || []) {
    const a = commandWords(String(p.args || '').split(/\s+/)); // a script shows as "/bin/bash /usr/local/bin/run-on …"
    const cmd = path.basename(a[0] || '');
    if (cmd === 'run-on') { const to = a.slice(1).find((x, i, all) => !x.startsWith('-') && !/^--(?:timeout|max-lines)$/.test(all[i - 1] || '')); for (const t of (to || '').split(',').filter(Boolean)) out.add(t); }
    if (cmd === 'ssh') { const host = a.slice(1).find((x, i, all) => !x.startsWith('-') && !/^-[bcDEeFIiJLlmOopQRSWw]$/.test(all[i - 1] || '')); if (host) out.add(host); }
  }
  return [...out];
}

export function brief({ run, slot, finding, tree, remote, timeoutMin }) {
  const evidence = JSON.stringify({ finding, tree: tree?.processes || [] }, null, 1).slice(0, EVIDENCE_MAX);
  return `Wait watchdog (steward #221): investigate a possibly pointless wait in work plan "${run.name}", item ${slot.current} (sub-chat ${slot.sub}).

Finding: ${finding.summary}

STRICTLY READ-ONLY. You may only look: ps, /proc/<pid>/{stat,wchan,status,fd}, /proc/locks, lsof, ls/cat of log and done files, systemctl status, journalctl.${remote.length ? ` Remote targets in the tree: ${remote.join(', ')}; look at their locks and processes only with read-only commands via \`run-on <target>\`.` : ' If the wait involves another machine (Proxmox host, a CT), look there only with read-only commands via `run-on <target>`.'} Never stop, kill or signal a process, never remove a lock file, never change the plan, the plan file or a file of the sub-chat: that needs the usual go from the user, so only recommend it. Do not create an issue; give a proposed issue text instead.

Time limit: ${timeoutMin} minutes, keep it short (at most ~10 actions). Answer: the cause, whether the wait is pointless, the recommended action (who should do what), and a proposed issue text.

Evidence (pids, arguments, wait channel, lock holder, durations; secrets masked):
\`\`\`json
${evidence}
\`\`\``;
}

/**
 * @param {{ runs: () => Iterable<any>, agent: any, report: (id: string, text: string, details?: any) => void, notifyHA?: (title: string, text: string) => void,
 *   notify?: (kind: string, payload: any) => void, collect?: (o: any) => any, roots?: (ids: string[]) => any[], except?: () => Set<string>,
 *   limited?: () => boolean, levelOf?: (id: string) => string | undefined, spec?: () => string, now?: () => number, setTimer?: (fn: () => void, ms: number) => any, log?: (parent: string, sub: string, detail: string, outcome: string) => void }} d
 */
export function createWaitAlert(d) {
  const now = d.now || Date.now;
  const chatLevel = d.levelOf || levelOf;
  const collect = d.collect || realCollect;
  const roots = d.roots || ((ids) => findRoots(ids));
  const except = d.except || (() => exceptIds());
  const spec = d.spec || (() => config.limits.wait_watch);
  const limited = d.limited || (() => sessionLimit()?.kind === 'stop'); // no room for an investigation chat now
  const setTimer = d.setTimer || ((fn, ms) => setTimeout(fn, ms).unref?.());
  const log = d.log || ((parent, sub, detail, outcome) => logAction(parent, sub, 'wait-watch', { chat: 'wait-watchdog' }, detail, outcome));
  const known = new Map(); // finding key → { first, last, chat, parent, run, item, kind, summary, investigation, alerted, held }
  const backoff = new Map(); // `${chat}|${kind}` → { count, next }
  const started = []; // times of investigations (cap per hour)
  let previous = null, lastScan = 0;

  const say = (parent, v, details) => d.report(parent, fill(v), { ...details, translate: v });

  // The slots that may be judged; a paused one, one waiting for a limit, a When-full answer or its restart is left out. A run that starts
  // nothing new (a ✗ elsewhere, or the next item waits for a reset) still waits for its running items: those stay watched.
  function watched(t) {
    const out = [];
    for (const run of d.runs()) {
      if (run.stopped) continue;
      for (const slot of run.slots || []) {
        if (!slot.sub || slot.paused || (slot.limitUntil || 0) > t || slot.wait === 'full' || slot.wait === 'restart') continue;
        out.push({ run, slot });
      }
    }
    return out;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function tick(force = false) {
    const t = now();
    const { alert, rest } = splitSpec(spec());
    if (!alert.alert) { known.clear(); return { findings: [], alerts: [] }; }
    if (!force && t - lastScan < alert.scan_sec * 1000) return null;
    lastScan = t;
    const slots = watched(t);
    if (!slots.length) { previous = null; known.clear(); return { findings: [], alerts: [] }; }
    const bySub = new Map(slots.map((x) => [x.slot.sub, x]));
    const delivering = except();
    const result = collect({ spec: rest, roots: roots([...bySub.keys()]), previous });
    previous = result.snapshot || null;
    const findings = result.findings.filter((f) => bySub.has(f.chat) && !(delivering.has(f.chat) && SLEEP_KINDS.has(f.kind)));
    const alerts = [];
    for (const f of findings) {
      const key = findingKey(f);
      const { run, slot } = bySub.get(f.chat);
      if (!known.has(key)) known.set(key, { first: t, last: t, chat: f.chat, parent: run.parent, run: run.name, item: slot.current, kind: f.kind, summary: f.summary, investigation: null, alerted: false, held: false });
      const entry = known.get(key);
      entry.last = t; entry.summary = f.summary;
      if (entry.alerted) continue;
      const group = `${f.chat}|${f.kind}`, b = backoff.get(group);
      if (b && t < b.next) { holdBack(run, slot, entry); continue; }
      entry.alerted = true;
      const count = (b?.count || 0) + 1;
      backoff.set(group, { count, next: t + Math.min(alert.backoff_max_min, alert.backoff_min * 2 ** (count - 1)) * MINUTE });
      alerts.push(raise(run, slot, f, entry, result.trees.find((x) => x.chat === f.chat), alert, t));
    }
    for (const [key, k] of known) if (t - k.last > alert.forget_min * MINUTE) known.delete(key);
    return { findings, alerts, problems: result.problems };
  }

  // Within the backoff a finding is held back, not dropped: it alerts when the wait is over and it is still there.
  function holdBack(run, slot, entry) {
    if (!entry.held) log(run.parent, slot.sub, `${entry.kind}: ${entry.summary}`, 'suppressed (backoff)');
    entry.held = true;
  }
  const whereText = (id, noRoom) => {
    if (id) return tt(' Read-only investigation: [open chat](#g={i}).', { i: id });
    return noRoom ? tt(' No investigation started (the usage limit is reached).') : tt(' No investigation started (limit per hour reached or failed).');
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function raise(run, slot, f, entry, tree, alert, t) {
    while (started.length && t - started[0] > HOUR) started.shift();
    let id = null;
    const noRoom = limited();
    if (!noRoom && started.length < alert.max_per_hour) {
      try { id = investigate(run, slot, f, tree, alert); started.push(t); } catch (e) { event('error', `Wait watchdog: investigation not started: ${e.message}`); }
    }
    entry.investigation = id;
    const where = whereText(id, noRoom);
    say(run.parent, tt('🔎 item {n}: wait watchdog: {f}.{w} Nothing is stopped; stopping processes or changing the plan needs your go.', { n: slot.current, f: f.summary, w: where }), { sub: slot.sub, workplanPoint: slot.current });
    const line = `Wait watchdog ${run.name} item ${slot.current}: ${f.kind}`;
    const origin = config.auth.origin || (config.auth.rp_id ? `https://${config.auth.rp_id}` : '');
    try { d.notify?.('plan', { title: line, conversation: id || slot.sub }); } catch (e) { event('error', `Wait watchdog: notification failed: ${e.message}`); }
    try { d.notifyHA?.(`Work plan ${run.name}`, `${line}${origin ? ` ${origin}/#g=${id || slot.sub}` : ''}`); } catch (e) { event('error', `Wait watchdog: notification failed: ${e.message}`); }
    log(run.parent, slot.sub, `${f.kind}: ${f.summary}`, id ? `investigation ${id}` : 'notified, no investigation');
    return { kind: f.kind, chat: f.chat, investigation: id };
  }

  function investigate(run, slot, f, tree, alert) {
    const a = d.agent;
    // Never looser than the main chat: on Strict (or plan mode) every read of the investigation is asked (#907).
    const id = a.fresh(['ask', 'plan'].includes(chatLevel(run.parent)) ? 'ask' : 'read', undefined, '');
    a.inheritOwner(id, run.parent);
    try { a.rename(id, `🔎 wait watchdog: ${f.kind} (${run.name} item ${slot.current})`.slice(0, 120)); } catch { /* the title is cosmetic */ }
    a.send(id, brief({ run, slot, finding: f, tree, remote: remoteTargets(tree), timeoutMin: alert.inv_timeout_min }));
    setTimer(() => {
      try {
        if (!a.isBusy(id)) return;
        Promise.resolve(a.stop(id)).catch((e) => event('error', `Wait watchdog: stop of investigation failed: ${e.message}`));
        say(run.parent, tt('🔎 item {n}: the wait watchdog investigation ran longer than {m} minutes and was stopped (the chat, no process).', { n: slot.current, m: alert.inv_timeout_min }), { sub: slot.sub, workplanPoint: slot.current });
      } catch (e) { event('error', `Wait watchdog: investigation timeout: ${e.message}`); }
    }, alert.inv_timeout_min * MINUTE);
    return id;
  }

  // Current findings per run for the Checkmk output: { [run name]: [{ kind, item, summary, investigation }] }
  function active() {
    const out = {};
    // biome-ignore lint/suspicious/noAssignInExpressions: get-or-create of a list in one step
    for (const k of known.values()) (out[k.run] ||= []).push({ kind: k.kind, item: k.item, summary: k.summary, investigation: k.investigation });
    return out;
  }
  return { tick, active };
}

// The one instance of the server (lib/workplan.js init); the Checkmk route reads its findings.
let instance = null;
export function startWaitAlert(h, intervalMs = 30_000) {
  instance = createWaitAlert({ runs: () => h.runs.values(), agent: h.agent, report: h.report, notifyHA: h.notifyHA, notify });
  setInterval(() => { try { instance.tick(); } catch (e) { event('error', `Wait watchdog: ${e.message}`); } }, intervalMs).unref();
  return instance;
}
export const waitFindings = () => instance?.active() || {};
