// "Gemini review" of a work plan: one click starts a SERIES of at most rounds_max rounds. A round = (A) the plan (plus a
// block "Previous rounds") through the gemini-review wrapper, which scrubs it and asks Gemini for a verdict, then, on
// CHANGES-NEEDED, (B) one Claude call WITHOUT tools that returns {old, new} replacements plus a decision per finding.
// Steward applies them in one go after checks (lint, secrets, title/header lines and ticked items unchanged, size) and
// saves via workplans.write() with a compare-and-swap on the hash the round started from.
// Nothing starts by itself: a series only starts with a click (admin), and it stops at READY, at a stop reason, at an
// oscillation, at the token cap, at rounds_max, at an error, or after "stop after this round".
// State per plan in <reports>/<plan>/gemini-review/ (0700): status.json (series + round metadata) and per round
// round-<n>.md (review + decisions + plan hash, 0600) and round-<n>-input.md (the input; the wrapper only gets the path as an
// argument, so the name is ours). Folders from before 1.70 hold ronde-<n>*.md: renamed once by migrateRounds().
import { execStoppable } from './exec.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { db, event } from './db.js';
import { REPORTS_DIR } from './paths.js';
import { RUNNING } from './workplan-status.js';
import * as workplans from './workplans.js';
import { hashText } from './workplan/lock.js';
import { markReview, planBase as base } from './workplan/review-guard.js';
import { claudeOnce } from './claude-oneshot.js';
import { writeAtomic } from './util.js';
import { httpError, sendError } from './http-error.js';
import { adminOnly } from './roles.js';
import { containsSecret, mask } from './file.js';
import { logger } from './log.js';
import { SCHEMA, SYSTEM_PROMPT, claudePrompt, previousBlock, applyReplacements, checkChanged, normalise } from './gemini-review/edit.js';

const log = logger('gemini-review');
const HOUR_MS = 3600_000;
const OUTPUT_MAX = 4 * 1024 * 1024;
const REVIEW_SHOWN_MAX = 200_000;
const SERIES_COPIES_KEPT = 3;
const ROUND_FILE = /^(?:round|ronde)-(\d+)(?:-[\w.-]*)?\.md$/;
const LEGACY_ROUND_FILE = /^ronde-(\d+)((?:-[\w.-]*)?\.md)$/;
// Exit codes of the wrapper (fixed in homelab-tools) → a fixed reason code; the UI words them. Never raw stderr.
const EXIT_REASON = { 1: 'no-review', 2: 'input', 3: 'scrub-refused', 4: 'quota', 5: 'login', 6: 'timeout', 7: 'lock-busy' };
// #214: optional step timings the wrapper may print on stderr as one line "gemini-review: timing scrub=12 lock_wait=0
// agy_start=900 agy_answer=95000" (milliseconds). The current wrapper does not print it yet (proposal in the bugfix
// report); then only the wall time of the whole wrapper call is known. Only these keys and whole numbers are kept, so
// nothing of the plan or of stderr can end up in status.json.
const WRAPPER_TIMING_KEYS = ['scrub', 'lock_wait', 'agy_start', 'agy_answer'];
const TIMING_LINE = /^gemini-review: timing((?: [a-z_]+=\d{1,9})+)\s*$/m;
export function wrapperTiming(stderr) {
  const m = typeof stderr === 'string' ? stderr.match(TIMING_LINE) : null;
  const t = {};
  for (const k of WRAPPER_TIMING_KEYS) t[`${k}_ms`] = null;
  if (!m) return t;
  for (const [, k, v] of m[1].matchAll(/ ([a-z_]+)=(\d+)/g)) if (WRAPPER_TIMING_KEYS.includes(k)) t[`${k}_ms`] = Number(v);
  return t;
}

let overrides = {};
// Tests: replace config values (command, claude_bin, …) without a config file.
export function inject(o) { overrides = o ? { ...o } : {}; }
const cfg = () => ({ ...config.gemini_review, ...overrides });

let task = null; // { name, id, stopAfterRound } — one series at a time in this process
const starts = []; // start times of series, for the rate limit

export function available() {
  const c = cfg();
  if (!c.enabled || !c.command) return false;
  try { fs.accessSync(c.command, fs.constants.X_OK); return fs.statSync(c.command).isFile(); } catch { return false; }
}

const dirOf = (name) => path.join(REPORTS_DIR, base(name), 'gemini-review');
const statusFile = (name) => path.join(dirOf(name), 'status.json');
function ensureDir(name) { fs.mkdirSync(dirOf(name), { recursive: true, mode: 0o700 }); return dirOf(name); }
// One-time rename of ronde-<n>[-invoer|-gemini].md to round-<n>[-input|-gemini].md. Idempotent; never overwrites an
// existing new file (the old one is then left alone and only pruned like any other round file).
function migrateRounds(name) {
  let files;
  try { files = fs.readdirSync(dirOf(name)); } catch { return; }
  for (const f of files) {
    const m = f.match(LEGACY_ROUND_FILE);
    if (!m) continue;
    const to = `round-${m[1]}${m[2].replace(/^-invoer\.md$/, '-input.md')}`;
    try { if (!fs.existsSync(path.join(dirOf(name), to))) fs.renameSync(path.join(dirOf(name), f), path.join(dirOf(name), to)); } catch { /* read-only folder: the old name stays readable */ }
  }
}
function loadState(name) {
  migrateRounds(name);
  try { const s = JSON.parse(fs.readFileSync(statusFile(name), 'utf8')); return { series: s.series || null, rounds: Array.isArray(s.rounds) ? s.rounds : [] }; } catch { return { series: null, rounds: [] }; }
}
function saveState(name, st) { ensureDir(name); writeAtomic(statusFile(name), JSON.stringify(st, null, 1), { mode: 0o600 }); }

// A series that is "running" on disk but not in this process was broken off by a restart: mark it interrupted.
function settled(name) {
  const st = loadState(name);
  if (st.series?.state === 'running' && !(task && task.name === name && task.id === st.series.id)) {
    Object.assign(st.series, { state: 'done', result: 'interrupted', reason: 'restart', ended: Date.now() });
    saveState(name, st);
    event('workplan', `Gemini review series of ${name} was interrupted by a restart (plan unchanged since the last saved round)`);
  }
  return st;
}

function planRuns(name) {
  try { return !!db.prepare(`SELECT 1 FROM workplan_runs WHERE name = ? AND status IN (${RUNNING.map(() => '?').join(', ')}) LIMIT 1`).get(base(name), ...RUNNING); } catch { return false; }
}

// ---------- one round ----------

function runWrapper(input, out) {
  const c = cfg();
  return execStoppable(c.command, ['--out', out, input], { timeoutMs: c.review_timeout * 1000, maxBuffer: OUTPUT_MAX }).then(({ err, stderr, timedOut }) => {
    if (!err) return { ok: true, timing: wrapperTiming(stderr) };
    const code = typeof err.code === 'number' ? err.code : null;
    const reason = timedOut || err.killed || err.signal ? 'timeout' : EXIT_REASON[code] || 'error';
    log.warn('gemini-review wrapper failed', { code, signal: err.signal || null, reason });
    return { ok: false, reason };
  });
}
function readReview(out) {
  let text = '';
  try { text = fs.readFileSync(out, 'utf8'); } catch { return null; }
  fs.rmSync(out, { force: true });
  const nl = text.indexOf('\n');
  const first = (nl < 0 ? text : text.slice(0, nl)).trim();
  const m = first.match(/^VERDICT: (READY|CHANGES-NEEDED)(?: \(no verdict\))?$/);
  if (!m) return { verdict: 'CHANGES-NEEDED', noVerdict: true, review: text.trim() };
  return { verdict: m[1], noVerdict: /no verdict/.test(first), review: text.slice(nl + 1).trim() };
}
function roundFile(name, r, review) {
  const lines = [`# Gemini review round ${r.n}: ${name}`, '', `Plan hash: ${r.hashBefore}`, `Verdict: ${r.verdict}${r.noVerdict ? ' (no verdict line)' : ''}`,
    `Series: ${r.series} · round ${r.seriesRound}`, `Outcome: ${r.outcome || '-'}`];
  if (r.hashAfter) lines.push(`Plan hash after: ${r.hashAfter}`);
  lines.push('', '## Review', '', review || '(none)');
  if (r.decisions?.length) { lines.push('', '## Decisions (Claude)', ''); for (const d of r.decisions) lines.push(`- ${d.decision}: ${d.finding} — ${d.reason}`); }
  if (r.problems?.length) lines.push('', '## Refused', '', ...r.problems.map((p) => `- ${p}`));
  writeAtomic(path.join(dirOf(name), `round-${r.n}.md`), `${lines.join('\n')}\n`, { mode: 0o600 });
}

// Keep the newest keep_rounds rounds (files and metadata) and the newest series copies.
function prune(name, st) {
  const keep = Math.max(1, cfg().keep_rounds);
  st.rounds = st.rounds.slice(-keep);
  const kept = new Set(st.rounds.map((r) => r.n));
  let files = [];
  try { files = fs.readdirSync(dirOf(name)); } catch { return; }
  for (const f of files) {
    const m = f.match(ROUND_FILE);
    if (m && !kept.has(Number(m[1]))) fs.rmSync(path.join(dirOf(name), f), { force: true });
  }
  const copies = files.filter((f) => /^before-series-[\w-]+\.md$/.test(f)).sort();
  const current = st.series?.beforeFile;
  for (const f of copies.slice(0, -SERIES_COPIES_KEPT)) if (f !== current) fs.rmSync(path.join(dirOf(name), f), { force: true });
}

// Claude step: → { ok, replacements, decisions, stopReason, tokens } or { ok:false, reason }.
/**
 * The Claude step of a round: the replacements and decisions for the plan, or ok false with a reason.
 * @typedef {{ ok: boolean, tokens: number, reason?: string, replacements?: { old: string, new: string }[], decisions?: object[], stopReason?: string }} ClaudeStep
 */
/** @param {string} plan @param {string} review @returns {Promise<ClaudeStep>} */
async function claudeStep(plan, review) {
  const c = cfg();
  const r = await claudeOnce(claudePrompt(plan, review), { schema: SCHEMA, systemPrompt: SYSTEM_PROMPT, model: c.claude_model, effort: c.claude_effort,
    timeoutMs: c.claude_timeout * 1000, bin: c.claude_bin });
  if (!r.ok) { log.warn('Claude step failed', { error: r.error, hint: r.hint || null }); return { ok: false, reason: r.error === 'timeout' ? 'claude-timeout' : 'claude-error', tokens: r.tokens }; }
  const n = normalise(r.data);
  if (!n.replacements) return { ok: false, reason: 'claude-invalid', tokens: r.tokens };
  return { ok: true, ...n, tokens: r.tokens };
}

// Applies Claude's answer to the plan. → { outcome, hashAfter?, problems? }
async function applyStep(name, plan, hash, step, series) {
  const applied = applyReplacements(plan, step.replacements);
  if (applied.error) return { outcome: 'refused', problems: [applied.error] };
  const next = applied.text;
  if (next === plan) return { outcome: 'oscillation', problems: ['the replacements change nothing'] };
  const problems = checkChanged(next, plan, task?.beforeText ?? plan, { margin: cfg().size_margin });
  if (problems.length) return { outcome: 'refused', problems };
  const nextHash = hashText(next);
  if (series.hashes.includes(nextHash)) return { outcome: 'oscillation', problems: ['the plan would return to an earlier version of this series'] };
  try {
    await workplans.write(name, next, null, `Gemini review (${series.by})`, { expectHash: hash });
  } catch (e) {
    if (e.code === 'changed' || e.code === 'ELOCKED') return { outcome: 'changed-meanwhile' };
    throw e;
  }
  series.hashes.push(nextHash);
  return { outcome: 'adjusted', hashAfter: nextHash };
}

// One round. → { stop: null | { result, reason } }
async function round(name, st, series) {
  const c = cfg();
  const t0 = Date.now();
  const { text: plan, hash, masked } = workplans.rawPlan(name);
  if (masked) return { stop: { result: 'refused', reason: 'masked' } };
  if (planRuns(name)) return { stop: { result: 'error', reason: 'plan-running' } };
  const n = (st.rounds.at(-1)?.n || 0) + 1;
  series.round += 1;
  series.warning = series.round >= 4 ? 'may-be-stuck' : null;
  const dir = ensureDir(name);
  const input = path.join(dir, `round-${n}-input.md`);
  writeAtomic(input, plan + previousBlock(st.rounds), { mode: 0o600 });
  const out = path.join(dir, `round-${n}-gemini.md`);
  saveState(name, st);
  const tw = Date.now();
  const w = await runWrapper(input, out);
  const geminiMs = Date.now() - tw;
  const got = w.ok ? readReview(out) : null;
  fs.rmSync(out, { force: true });
  if (!got) { fs.rmSync(input, { force: true }); return { stop: { result: 'error', reason: w.reason || 'no-review' } }; }
  const r = { n, series: series.id, seriesRound: series.round, at: Date.now(), verdict: got.verdict, noVerdict: got.noVerdict, hashBefore: hash, hashAfter: null, decisions: [], outcome: null,
    // #214: milliseconds per step (numbers only, no plan text). gemini_ms = the whole wrapper call (scrub + lock + agy);
    // the *_ms of the wrapper's own steps stay null until it reports them; claude_ms null = no Claude step this round.
    timing: { prepare_ms: tw - t0, gemini_ms: geminiMs, ...w.timing, claude_ms: null, apply_ms: null, round_ms: null } };
  st.rounds.push(r);
  series.rounds.push(n);
  if (got.verdict === 'READY') { r.outcome = 'ready'; return finishRound(name, st, r, got.review, { result: 'ready', reason: 'verdict' }); }
  if (series.tokens >= c.claude_token_cap) { r.outcome = 'skipped'; return finishRound(name, st, r, got.review, { result: 'consult', reason: 'token-cap' }); }
  const tc = Date.now();
  const step = await claudeStep(plan, got.review);
  r.timing.claude_ms = Date.now() - tc;
  series.tokens += step.tokens || 0;
  r.tokens = step.tokens || 0;
  if (!step.ok) { r.outcome = 'error'; return finishRound(name, st, r, got.review, { result: 'error', reason: step.reason }); }
  r.decisions = step.decisions;
  r.stopReason = step.stopReason;
  return afterClaude(name, st, series, r, got.review, { plan, hash, step });
}

async function afterClaude(name, st, series, r, review, { plan, hash, step }) {
  const c = cfg();
  if (!step.replacements.length) {
    r.outcome = 'unchanged';
    return finishRound(name, st, r, review, step.stopReason === 'none' ? { result: 'consult', reason: 'all-rejected' } : { result: 'adjusted', reason: step.stopReason });
  }
  const ta = Date.now();
  const a = await applyStep(name, plan, hash, step, series);
  r.timing.apply_ms = Date.now() - ta;
  r.outcome = a.outcome;
  r.problems = a.problems;
  r.hashAfter = a.hashAfter || null;
  if (a.outcome === 'refused') return finishRound(name, st, r, review, { result: 'refused', reason: 'validation' });
  if (a.outcome === 'oscillation') return finishRound(name, st, r, review, { result: 'consult', reason: 'oscillation' });
  if (a.outcome === 'changed-meanwhile') return finishRound(name, st, r, review, { result: 'stopped', reason: 'changed-meanwhile' });
  series.endHash = a.hashAfter;
  if (step.stopReason !== 'none') return finishRound(name, st, r, review, { result: 'adjusted', reason: step.stopReason });
  if (series.tokens >= c.claude_token_cap) return finishRound(name, st, r, review, { result: 'consult', reason: 'token-cap' });
  if (series.round >= c.rounds_max) return finishRound(name, st, r, review, { result: 'consult', reason: 'rounds-max' });
  if (task?.stopAfterRound) return finishRound(name, st, r, review, { result: 'stopped', reason: 'stop-requested' });
  return finishRound(name, st, r, review, null);
}
function finishRound(name, st, r, review, stop) {
  if (r.timing) r.timing.round_ms = Date.now() - r.at + r.timing.prepare_ms + r.timing.gemini_ms;
  roundFile(name, r, review);
  prune(name, st);
  saveState(name, st);
  return { stop };
}

// ---------- the series ----------

async function runSeries(name, st) {
  const series = st.series;
  try {
    for (;;) {
      const { stop } = await round(name, st, series);
      if (stop) { Object.assign(series, stop); break; }
    }
  } catch (e) {
    log.error('Gemini review series failed', { error: e.message });
    Object.assign(series, { result: 'error', reason: 'internal' });
  } finally {
    // #200: whatever happens here (the plan was deleted or became unreadable during the series, the reports folder
    // is gone), the lock of this process and the review mark must be released, or no series can start until restart.
    try {
      Object.assign(series, { state: 'done', ended: Date.now(), tokens: series.tokens });
      if (series.endHash == null) { try { series.endHash = workplans.rawPlan(name).hash; } catch { series.endHash = null; } }
      const after = loadState(name);
      after.series = series;
      after.rounds = st.rounds;
      saveState(name, after);
    } catch (e) {
      log.error('Gemini review series: saving the end state failed', { error: e.message });
    }
    task = null;
    markReview(name, false);
    event('workplan', `Gemini review series of ${name} ended: ${series.result} (${series.reason}) after ${series.round} round(s), ${series.tokens} Claude tokens`);
  }
}

export function start(name, who) {
  if (!available()) throw httpError('Gemini review is not available on this server.', 404);
  workplans.planFile(name);
  if (task) throw httpError(task.name === name ? 'A Gemini review series is already running on this plan.' : 'A Gemini review series is already running on another plan; one at a time.', 409);
  if (planRuns(name)) throw httpError('This work plan is running; a review can start when the run has ended.', 409);
  const { text, hash, masked } = workplans.rawPlan(name);
  if (masked) throw httpError('This work plan contains something that looks like a secret; it is not sent for review.', 403);
  const now = Date.now();
  while (starts.length && now - starts[0] > HOUR_MS) starts.shift();
  if (starts.length >= cfg().series_per_hour) throw httpError('Too many review series this hour; try again later.', 429);
  starts.push(now);
  const st = settled(name);
  const id = `${new Date(now).toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const beforeFile = `before-series-${id}.md`;
  writeAtomic(path.join(ensureDir(name), beforeFile), text, { mode: 0o600 });
  st.series = { id, state: 'running', result: null, reason: null, by: who, started: now, ended: null, round: 0, roundsMax: cfg().rounds_max,
    rounds: [], startHash: hash, endHash: null, beforeFile, tokens: 0, tokenCap: cfg().claude_token_cap, hashes: [hash], warning: null };
  saveState(name, st);
  // beforeText stays in memory only (the copy on disk is the restore source).
  task = { name, id, stopAfterRound: false, beforeText: text };
  markReview(name, true);
  event('workplan', `${who} started a Gemini review series of ${name}`);
  runSeries(name, st).catch(() => {});
  return { id, state: 'running', series: publicSeries(st.series) };
}

export function stopAfterRound(name) {
  workplans.planFile(name);
  if (!task || task.name !== name) throw httpError('No review series is running on this plan.', 409);
  task.stopAfterRound = true;
  return { stopping: true };
}

function publicSeries(s) {
  if (!s) return null;
  const { hashes: _h, ...rest } = s;
  return rest;
}
function roundText(name, n) {
  for (const prefix of ['round', 'ronde']) { // the old name when the folder could not be migrated
    try { return fs.readFileSync(path.join(dirOf(name), `${prefix}-${Number(n)}.md`), 'utf8'); } catch { /* try the next name */ }
  }
  return null;
}
const shown = (t) => (t == null ? null : (containsSecret(t) ? mask(t) : t).slice(0, REVIEW_SHOWN_MAX));

export function status(name) {
  workplans.planFile(name);
  const st = settled(name);
  const { hash } = workplans.rawPlan(name);
  const latest = st.rounds.at(-1) || null;
  const ref = latest ? latest.hashAfter || latest.hashBefore : null;
  return {
    available: available(), busy: !!task, running: !!task && task.name === name, stopping: !!task && task.name === name && task.stopAfterRound,
    planRunning: planRuns(name), series: publicSeries(st.series), rounds: st.rounds.map(({ problems: _p, ...r }) => r),
    latest: latest ? { ...latest, text: shown(roundText(name, latest.n)) } : null,
    stale: !!ref && ref !== hash, currentHash: hash, roundsMax: cfg().rounds_max,
    before: !!st.series?.beforeFile && fs.existsSync(path.join(dirOf(name), st.series.beforeFile)),
  };
}

export function roundOf(name, n) {
  workplans.planFile(name);
  if (!/^\d{1,6}$/.test(String(n))) throw httpError('Invalid round.');
  const t = roundText(name, n);
  if (t == null) throw httpError('This round does not exist (any more).', 404);
  return { name, n: Number(n), text: shown(t) };
}

function beforeText(name) {
  const st = settled(name);
  const f = st.series?.beforeFile;
  if (!f) throw httpError('There is no review series to go back from.', 404);
  try { return { st, text: fs.readFileSync(path.join(dirOf(name), f), 'utf8') }; } catch { throw httpError('The copy from before the series is gone.', 404); }
}
// The plan as it was before the last series (for the cumulative diff in the panel).
export function before(name) {
  workplans.planFile(name);
  const { st, text } = beforeText(name);
  return { name, series: st.series.id, text: shown(text) };
}

// Plan text as it was at the start (before=true) or end of a round, for the per-round diff; from the copy before the
// series, the current file or a kept version (matched on the recorded hash).
export function roundPlan(name, n, which) {
  workplans.planFile(name);
  const st = settled(name);
  const r = st.rounds.find((x) => x.n === Number(n));
  if (!r) throw httpError('This round does not exist (any more).', 404);
  const hash = which === 'after' ? r.hashAfter : r.hashBefore;
  if (!hash) throw httpError('This round did not change the plan.', 404);
  let text = null;
  try { const b = beforeText(name); if (hashText(b.text) === hash) text = b.text; } catch { /* no copy */ }
  text ??= workplans.textByHash(name, hash);
  if (text == null) throw httpError('That version of the plan is no longer kept.', 404);
  return { name, n: r.n, which, text: shown(text) };
}

async function restoreRound(name, who, force, round) {
  const st = settled(name);
  const r = st.rounds.find((x) => x.n === Number(round));
  if (!r) throw httpError('This round does not exist (any more).', 404);
  let raw = workplans.textByHash(name, r.hashBefore);
  if (raw == null) { try { const b = beforeText(name).text; if (hashText(b) === r.hashBefore) raw = b; } catch { /* no copy */ } }
  if (raw == null) throw httpError('That version of the plan is no longer kept.', 404);
  const cur = workplans.rawPlan(name);
  const last = st.rounds.at(-1);
  const ref = last.hashAfter || last.hashBefore;
  if (cur.hash !== ref && !force) throw Object.assign(httpError('The plan was changed after the review; confirm to restore anyway (the current version is kept in the versions).', 409), { handEdited: true });
  const w = await workplans.write(name, raw, null, `${who} (restore before Gemini round ${r.n})`, { expectHash: cur.hash });
  return { ...w, restoredRound: r.n };
}

// Back to the version before the last series. The current version goes to .versies first (write() does that). When the
// plan was edited after the series (hash ≠ endHash) the caller must confirm with force.
// With round: back to the plan as it was before that round (any round of the plan's history).
export async function restore(name, who, { force = false, round = null } = {}) {
  workplans.planFile(name);
  if (task) throw httpError('A review series is running; restore when it has ended.', 409);
  // A restore under a running plan would reopen ticked items (#571).
  if (planRuns(name)) throw httpError('This work plan is running; restore when the run has ended.', 409);
  if (round != null) return restoreRound(name, who, force, round);
  const { st, text } = beforeText(name);
  const now = workplans.rawPlan(name);
  if (st.series.endHash && now.hash !== st.series.endHash && !force) {
    throw Object.assign(httpError('The plan was changed after the series; confirm to restore anyway (the current version is kept in the versions).', 409), { handEdited: true });
  }
  const r = await workplans.write(name, text, null, `${who} (restore before Gemini series)`, { expectHash: now.hash });
  return { ...r, restored: st.series.id };
}

// ---------- routes ----------

export function routes(app, required) {
  const admin = adminOnly(required);
  const handle = (fn) => async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    try { return await fn(req, reply, s); } catch (e) {
      if (e.handEdited) return reply.code(409).send({ error: e.message, handEdited: true });
      return sendError(reply, e);
    }
  };
  app.get('/api/workplan-panel/:name/gemini-review', handle((req) => status(req.params.name)));
  app.post('/api/workplan-panel/:name/gemini-review', handle((req, reply, s) => { const r = start(req.params.name, s.name); reply.code(202); return r; }));
  app.post('/api/workplan-panel/:name/gemini-review/stop', handle((req) => stopAfterRound(req.params.name)));
  app.get('/api/workplan-panel/:name/gemini-review/rounds/:n', handle((req) => roundOf(req.params.name, req.params.n)));
  app.get('/api/workplan-panel/:name/gemini-review/before', handle((req) => before(req.params.name)));
  app.get('/api/workplan-panel/:name/gemini-review/rounds/:n/plan/:which', handle((req) => roundPlan(req.params.name, req.params.n, req.params.which === 'after' ? 'after' : 'before')));
  app.post('/api/workplan-panel/:name/gemini-review/restore', handle((req, _reply, s) => restore(req.params.name, s.name, { force: req.body?.force === true, round: req.body?.round ?? null })));
}

// Test helper: wait until the running series (if any) has ended.
export async function settle(ms = 30_000) {
  const end = Date.now() + ms;
  while (task && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return !task;
}
