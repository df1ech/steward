// Gemini code review with tickets: a second pair of eyes on a built change, ONCE per change (no rounds, no auto fix).
// One click (admin) → the source selection (lib/code-review/source.js) → a local pre-scan of ALL parts with
// `plan-opschonen --code`, a few at a time (one refusal = nothing is sent) → one `gemini-code-review` call per part
// (argv, no shell), one after the other because the runner serialises agy anyway → Claude triage without tools in
// batches, started as soon as a part's findings are in, so it overlaps the next Gemini call → tickets for confirmed
// findings in the project's private Forgejo repository. Every phase, part and triage batch is timed (#215).
// Nothing starts by itself (not after a delivery, not after a work plan); one review at a time; a daily limit.
// Stored per project in data_dir/<project>/<id>.json (0600, JSON WITHOUT code: paths, line numbers and the finding
// texts); the code itself only lives in a 0700 temp folder during the run. Events and log lines carry no code and no
// finding text: time, project, range, counts, tokens. A review that was running when Steward restarted is "interrupted".
import { execStoppable } from './exec.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { event } from './db.js';
import { claudeOnce } from './claude-oneshot.js';
import { writeAtomic } from './util.js';
import { httpError, sendError } from './http-error.js';
import { adminOnly } from './roles.js';
import { mask } from './file.js';
import { logger } from './log.js';
import { VERSION } from './version.js';
import * as src from './code-review/source.js';
import * as triage from './code-review/triage.js';
import * as tickets from './code-review/tickets.js';

const log = logger('code-review');
const DAY_MS = 24 * 3600_000;
const OUTPUT_MAX = 4 * 1024 * 1024;
const FINDINGS_MAX = 30; // per call (the runner's own limit)
const ID = /^\d{8}T\d{9}Z-[0-9a-f]{6}$/; // time to the millisecond, so ids sort in start order
const STR_MAX = { title: 200, failure_scenario: 2000, suggestion: 2000 };
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const CATEGORIES = ['security', 'correctness', 'error-handling', 'resource', 'concurrency', 'other'];
const CONFIDENCES = ['high', 'medium', 'low'];
// Exit codes of the wrapper (fixed in homelab-tools) → a fixed reason code; never raw stderr to the client.
const EXIT_REASON = { 1: 'no-review', 2: 'input', 3: 'scrub-refused', 4: 'quota', 5: 'login', 6: 'timeout', 7: 'lock-busy' };
// What never goes out (shown in the confirmation).
export const NEVER_SENT = ['.env files, keys, certificates, tokens, credentials', 'databases, backups, node_modules, vendor/dist, data/',
  'test fixtures and files with the line "gemini-review: skip"', 'minified files (lines over 10,000 characters), non-UTF-8 and binary files',
  'symbolic links and anything outside the project folder', 'host names, addresses, user names and home paths (replaced by labels)'];

let overrides = {};
// Tests: replace config values (command, scrub_command, claude_bin, data_dir, project, …) without a config file.
export function inject(o) { overrides = o ? { ...o } : {}; }
const crConfig = () => ({ ...config.code_review, ...overrides });
const projects = () => crConfig().project || {};

let task = null; // { project, id, ac, cancel } — one review at a time in this process

const executable = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };
export function available() {
  const c = crConfig();
  return !!(c.enabled && c.command && executable(c.command) && Object.values(projects()).some((p) => p.enabled !== false && p.path));
}

// ---------- storage ----------

const dataDir = () => crConfig().data_dir;
const consentFile = () => path.join(dataDir(), 'consent.json');
const LEGACY_CONSENT = 'toestemming.json'; // before 1.70; renamed once by migrateConsent()
// Idempotent: the old file is renamed when the new one is absent; with both present the new one wins and the old stays untouched.
function migrateConsent() {
  const old = path.join(dataDir(), LEGACY_CONSENT);
  try { if (fs.existsSync(old) && !fs.existsSync(consentFile())) fs.renameSync(old, consentFile()); } catch { /* read-only: consents() falls back to the old file */ }
}
function ensure(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700); return dir; }
const projectDir = (p) => path.join(dataDir(), p);
const reviewFile = (p, id) => path.join(projectDir(p), `${id}.json`);
function save(r) { ensure(projectDir(r.project)); writeAtomic(reviewFile(r.project, r.id), JSON.stringify(r, null, 1), { mode: 0o600 }); }
function load(p, id) {
  if (!ID.test(String(id))) throw httpError('Invalid review id.');
  try { return JSON.parse(fs.readFileSync(reviewFile(p, id), 'utf8')); } catch { throw httpError('No such review.', 404); }
}
function ids(p) {
  try { return fs.readdirSync(projectDir(p)).map((f) => f.replace(/\.json$/, '')).filter((f) => ID.test(f)).sort(); } catch { return []; }
}
function consents() {
  migrateConsent();
  for (const f of [consentFile(), path.join(dataDir(), LEGACY_CONSENT)]) { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { /* next */ } }
  return {};
}
export function setConsent(p, allow, who) {
  project(p);
  const all = consents();
  if (allow) all[p] = { by: who, at: new Date().toISOString() }; else delete all[p];
  ensure(dataDir());
  writeAtomic(consentFile(), JSON.stringify(all, null, 1), { mode: 0o600 });
  event('code-review', `${who} ${allow ? 'allowed' : 'withdrew'} sending project ${p} to the Gemini code review`);
  return { consent: allow ? all[p] : null };
}

// A review "running" on disk but not in this process was broken off by a restart.
function closeInterrupted(r) {
  if (r.state === 'running' && !(task && task.id === r.id && task.project === r.project)) {
    Object.assign(r, { state: 'done', result: 'interrupted', reason: 'restart', ended: Date.now() });
    for (const part of r.parts || []) if (part.status === 'pending' || part.status === 'running') part.status = 'not-reviewed';
    save(r);
    event('code-review', `Gemini code review ${r.id} of ${r.project} was interrupted by a restart`);
  }
  return r;
}
// At start: every running review → interrupted, leftover temp folders (with code) removed.
export function recover() {
  let names = [];
  try { names = fs.readdirSync(dataDir()); } catch { return; }
  for (const n of names) {
    if (n.startsWith('.tmp-')) { fs.rmSync(path.join(dataDir(), n), { recursive: true, force: true }); continue; }
    if (!projects()[n]) continue;
    for (const id of ids(n)) { try { closeInterrupted(load(n, id)); } catch { /* unreadable: left alone */ } }
  }
}
function prune(p) {
  const all = ids(p);
  for (const id of all.slice(0, Math.max(0, all.length - crConfig().keep_reviews))) {
    if (task && task.id === id) continue;
    fs.rmSync(reviewFile(p, id), { force: true });
  }
}
function startedToday(now) {
  let n = 0;
  for (const p of Object.keys(projects())) {
    for (const id of ids(p)) { try { if (now - load(p, id).started < DAY_MS) n++; } catch { /* skip */ } }
  }
  return n;
}

// ---------- projects and scopes ----------

function project(p) {
  const pr = projects()[p];
  if (typeof p !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(p) || !pr || !pr.path) throw httpError('No such project.', 404);
  if (pr.enabled === false) throw httpError('This project is switched off.', 403);
  return pr;
}
function realDir(p, what) {
  let real;
  try { real = fs.realpathSync(p); } catch { throw httpError(`The ${what} does not exist.`, 404); }
  if (!fs.statSync(real).isDirectory()) throw httpError(`The ${what} is not a folder.`, 400);
  return real;
}
const extensionsOf = (pr) => (pr.extensions?.length ? pr.extensions.map((e) => e.toLowerCase()) : src.DEFAULT_EXTENSIONS);
function liveVersion(root) {
  const got = src.readSafe(root, 'VERSION');
  return got.text ? got.text.trim() : null;
}

// scope: { kind: 'last' } | { kind: 'range', from, to } (git) | { kind: 'version', version } (copy) | { kind: 'path', path }
async function select(p, scope, tmp) {
  const pr = project(p);
  const root = realDir(pr.path, 'project folder');
  const rules = { exclude: src.excluder(pr.exclude || []), ext: extensionsOf(pr) };
  if (scope?.kind === 'path') {
    const s = src.selectPath(root, String(scope.path ?? ''), rules.exclude, rules.ext);
    return { ...s, range: `path ${scope.path || '.'}`, ref: liveVersion(root) || 'working tree' };
  }
  if (scope?.kind !== 'last' && scope?.kind !== (pr.source === 'git' ? 'range' : 'version')) throw httpError('Unknown range.');
  return pr.source === 'git' ? selectGitScope(root, scope, rules) : selectCopyScope(pr, root, scope, rules, tmp);
}
async function selectGitScope(root, scope, rules) {
  const [from, to] = scope.kind === 'range' ? [scope.from, scope.to] : ['HEAD~1', 'HEAD'];
  const s = await src.selectGit(root, from, to, rules.exclude, rules.ext);
  return { ...s, range: `git ${s.from.slice(0, 12)}..${s.to.slice(0, 12)}`, ref: s.to.slice(0, 12) };
}
// before-V (the root helper still writes voor-V) holds the version BEFORE V; the new side is the live folder (V = live) or the copy that holds V.
async function selectCopyScope(pr, root, scope, rules, tmp) {
  if (!pr.copies_dir) throw httpError('This project has no copies folder.', 400);
  const copies = realDir(pr.copies_dir, 'copies folder');
  const live = liveVersion(root);
  const v = scope.kind === 'version' ? String(scope.version ?? '') : live;
  if (!v || !/^[0-9]+(\.[0-9]+)+$/.test(v)) throw httpError('Invalid version.');
  const { contains } = src.copyVersions(copies, live);
  const oldReal = src.inside(copies, src.copyDirFor(copies, v));
  if (!oldReal || !fs.statSync(oldReal).isDirectory()) throw httpError(`There is no copy from before version ${v}; use a git range or a whole file.`, 404);
  const newReal = v === live ? root : contains.has(v) ? src.inside(copies, contains.get(v)) : null;
  if (!newReal) throw httpError(`Version ${v} itself is not available.`, 404);
  const s = await src.selectCopy(oldReal, newReal, tmp, rules.exclude, rules.ext);
  return { ...s, range: `version ${v} (copy diff)`, ref: v };
}

function tempDir() {
  ensure(dataDir());
  return fs.mkdtempSync(path.join(dataDir(), '.tmp-'));
}
async function prepared(p, scope) {
  const tmp = tempDir();
  try {
    const sel = await select(p, scope, tmp);
    const parts = src.split(sel.blocks, crConfig().call_bytes);
    return { sel, parts, tmp };
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (e instanceof src.SourceError) throw httpError(e.message, e.statusCode);
    throw e;
  }
}
// What the confirmation was about: the project, the range and exactly the text that would go out. start() refuses when
// it is something else by then (another range in the form, a file or a commit that changed in between).
function digestOf(p, sel, parts) {
  const h = crypto.createHash('sha256');
  for (const x of [p, sel.range, ...parts.map((part) => part.text)]) h.update(`${Buffer.byteLength(x)}:`).update(x);
  return h.digest('hex');
}
const fileList = (sel) => [...sel.blocks.values()].map((b) => ({ path: b.path, status: b.status, lines: b.lines.filter((l) => !l.hunk).length }));

// What a click would do: files, skipped files with the reason, calls, estimate, ticket repository. Nothing is sent.
export async function preview(p, scope) {
  if (!available()) throw httpError('The code review is not available on this server.', 404);
  const pr = project(p);
  const { sel, parts, tmp } = await prepared(p, scope);
  fs.rmSync(tmp, { recursive: true, force: true });
  return {
    project: p, range: sel.range, digest: digestOf(p, sel, parts), files: fileList(sel), skipped: sel.skipped, estimate: src.estimate(parts), callsMax: crConfig().calls_max,
    tooLarge: parts.length > crConfig().calls_max, repo: pr.forgejo_repo || null, tickets: await tickets.blocked(pr), consent: consents()[p] || null,
    neverSent: NEVER_SENT, perDay: crConfig().reviews_per_day, usedToday: startedToday(Date.now()),
  };
}

// ---------- the run ----------

async function run(cmd, args, timeoutMs, signal) {
  const { err, stdout, stderr, aborted, timedOut } = await execStoppable(cmd, args, { timeoutMs, signal, maxBuffer: OUTPUT_MAX });
  if (!err) return { ok: true, stdout, stderr };
  const code = typeof err.code === 'number' && !timedOut ? err.code : null;
  return { ok: false, code, aborted, killed: timedOut || !!(err.killed || err.signal), stderr: String(stderr || '') };
}

// Run fn over items with at most `limit` at once (order of starting = order of items).
async function pool(items, limit, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}

// The pre-scan refuses on secret values; stderr names line and FILE (never the value). The names we sent are looked up in
// it, not read out of it: a name can hold a bracket or a comma.
export const refusedFiles = (stderr, files) => files.filter((f) => stderr.includes(`(file ${f}, line `) || stderr.includes(`(file ${f})`));

// One part's JSON → findings with a strict file check (only paths that were in THIS part), clipped strings.
export function findingsOf(json, files) {
  const set = new Set(files);
  const out = [];
  let rejected = Number.isInteger(json?.rejected_findings) ? json.rejected_findings : 0;
  for (const f of (Array.isArray(json?.findings) ? json.findings : []).slice(0, FINDINGS_MAX)) {
    const file = src.cleanRel(f?.file);
    const line = Number(f?.line);
    if (!file || !set.has(file) || !Number.isInteger(line) || line < 1 || !SEVERITIES.includes(f.severity) || !CATEGORIES.includes(f.category)) { rejected++; continue; }
    const g = { file, line, severity: f.severity, category: f.category, confidence: CONFIDENCES.includes(f.confidence) ? f.confidence : 'medium' };
    if (Number.isInteger(f.end_line) && f.end_line >= line) g.end_line = f.end_line;
    for (const [k, max] of Object.entries(STR_MAX)) g[k] = String(f[k] ?? '').slice(0, max);
    if (!g.title) { rejected++; continue; }
    out.push(g);
  }
  return { findings: out, rejected };
}

const worst = (findings) => {
  const kept = findings.filter((f) => f.triage && f.triage.verdict !== 'false-positive');
  if (!kept.length) return 'clean';
  return [...kept].sort(triage.byClass)[0].klass;
};
const ticketCtx = (r, by = r.by) => ({ reviewId: r.id, by, project: r.project, range: r.range, version: VERSION, alreadyCreated: r.findings.filter((f) => f.ticket?.action === 'created' && !f.manual).length });

// 1. Local pre-scan of every part, scan_parallel at a time (local CPU only, nothing leaves the machine yet): one
// refusal and nothing at all goes out, also when no file name came with it. All parts are scanned, so a refusal names the
// refused files of EVERY part.
// → null (all clean) or [result, reason].
async function prescan(r, parts, tmp, t) {
  const c = crConfig();
  const refused = new Set();
  let failed = false, denied = false;
  await pool(parts, c.scan_parallel, async (part, i) => {
    if (t.cancel) return;
    const input = path.join(tmp, `part-${i + 1}.txt`);
    fs.writeFileSync(input, part.text, { mode: 0o600 });
    part.input = input;
    const side = [path.join(tmp, `map-${i + 1}.json`), path.join(tmp, `scan-${i + 1}.txt`)];
    const t0 = Date.now();
    const scan = await run(c.scrub_command, ['--code', '--map', side[0], '-o', side[1], input], 120_000, t.ac.signal);
    r.parts[i].scan_ms = Date.now() - t0;
    for (const f of side) fs.rmSync(f, { force: true });
    if (t.cancel || scan.ok) return;
    if (scan.code !== 3) { failed = true; return; }
    denied = true;
    for (const f of refusedFiles(scan.stderr, part.files)) refused.add(f);
  });
  if (t.cancel) return ['cancelled', 'cancelled'];
  if (denied || failed) r.refused = [...refused].sort();
  // A refusal wins over a scan error: it names files the user can act on.
  if (denied) return ['refused', 'scrub-refused'];
  return failed ? ['error', 'scan-failed'] : null;
}

// One Gemini call for one part → its findings in the review (or the part marked failed with a reason code).
async function reviewPart(r, i, part, sel, tmp, t) {
  const c = crConfig();
  const state = r.parts[i];
  state.status = 'running'; save(r);
  const out = path.join(tmp, `out-${i + 1}.json`);
  const t0 = Date.now();
  const res = await run(c.command, ['--out', out, part.input], c.review_timeout * 1000, t.ac.signal);
  // Wall time includes the wait for the shared agy lock and the wrapper's own scrub; gemini_s is agy's own time.
  Object.assign(state, { gemini_at_ms: t0 - r.started, gemini_ms: Date.now() - t0 });
  if (t.cancel) { state.status = 'not-reviewed'; return null; }
  if (!res.ok) {
    Object.assign(state, { status: 'failed', reason: res.killed ? 'timeout' : EXIT_REASON[res.code] || 'error' });
    if (state.reason === 'scrub-refused') r.refused = refusedFiles(res.stderr, part.files);
    log.warn('gemini-code-review failed', { review: r.id, part: i + 1, code: res.code, reason: state.reason });
    return state.reason;
  }
  let json = null;
  try { json = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* below */ }
  fs.rmSync(out, { force: true });
  if (!json) { Object.assign(state, { status: 'failed', reason: 'no-review' }); return 'no-review'; }
  const got = findingsOf(json, part.files);
  for (const f of got.findings) {
    Object.assign(f, { n: r.findings.length + 1, part: i + 1, klass: triage.classOf(f), fingerprint: triage.fingerprint(f, sel.contents, sel.blocks) });
    r.findings.push(f);
  }
  Object.assign(state, { status: 'done', findings: got.findings.length, rejected: got.rejected, tokens: Number(json.usage?.total_tokens) || 0 });
  if (Number.isFinite(Number(json.usage?.duration_seconds))) state.gemini_s = Number(json.usage.duration_seconds);
  r.tokens.gemini += state.tokens;
  save(r);
  return null;
}

// 2. Gemini, one call per part, one after the other (the runner holds one agy lock for all agy calls); a failure
// keeps the finished parts and marks the rest "not reviewed". The findings of a finished part go straight to the
// triage queue, so Claude works while Gemini reviews the next part. → reason or null
async function reviewAll(r, parts, sel, tmp, t, queue) {
  let failed = null;
  const t0 = Date.now();
  for (const [i, part] of parts.entries()) {
    if (failed || t.cancel) { r.parts[i].status = 'not-reviewed'; continue; }
    const before = r.findings.length;
    failed = await reviewPart(r, i, part, sel, tmp, t);
    queue.add(r.findings.slice(before));
  }
  r.timing.review_ms = Date.now() - t0;
  return failed;
}

// 3. Triage in batches of at most triage_batch findings, one Claude call each, at most triage_parallel at once. A batch
// starts as soon as Claude is free (so a part's findings do not wait for the next Gemini call); a second batch only
// runs alongside when the average cost of the finished batches says both still fit under claude_token_cap.
function triageQueue(r, sel, t) {
  const c = crConfig();
  const waiting = [], running = new Set(), costs = [];
  let first = null, last = null; // start of the first and end of the last Claude call
  const fits = () => {
    if (!running.size) return true;
    if (running.size >= Math.max(1, c.triage_parallel) || !costs.length) return false;
    const avg = costs.reduce((a, b) => a + b, 0) / costs.length;
    return r.tokens.claude + (running.size + 1) * avg < c.claude_token_cap;
  };
  async function one(batch) {
    if (r.tokens.claude >= c.claude_token_cap) {
      for (const f of batch) f.triage = { verdict: 'unsure', reason: 'Not triaged: the token limit of this review was reached.' };
      r.triage_batches.push({ n: r.triage_batches.length + 1, findings: batch.length, skipped: 'token-cap' });
      return save(r);
    }
    const t0 = Date.now();
    first ??= t0;
    const res = await claudeOnce(triage.prompt(batch, sel.contents, sel.blocks), {
      schema: triage.SCHEMA, systemPrompt: triage.SYSTEM_PROMPT, model: c.claude_model, effort: c.claude_effort,
      timeoutMs: c.claude_timeout * 1000, bin: c.claude_bin, signal: t.ac.signal,
    });
    last = Date.now();
    r.tokens.claude += res.tokens;
    costs.push(res.tokens || 0);
    r.triage_batches.push({ n: r.triage_batches.length + 1, findings: batch.length, at_ms: t0 - r.started, ms: Date.now() - t0, tokens: res.tokens || 0, ok: !!res.ok });
    if (!res.ok) log.warn('code review triage failed', { review: r.id, error: res.error, hint: res.hint || null });
    const got = res.ok ? triage.decisions(res.data, batch.map((f) => f.n)) : new Map();
    const none = res.ok ? 'The triage gave no answer for this finding.' : 'The triage step failed; not decided.';
    for (const f of batch) f.triage = got.get(f.n) || { verdict: 'unsure', reason: none };
    save(r);
  }
  const pump = () => {
    while (waiting.length && !t.cancel && fits()) {
      const job = one(waiting.splice(0, Math.max(1, c.triage_batch))).catch((e) => log.warn('code review triage failed', { review: r.id, error: e.message }))
        .finally(() => { running.delete(job); pump(); });
      running.add(job);
    }
  };
  return {
    add(findings) { waiting.push(...findings); pump(); },
    // After the last Gemini call: wait for the rest. On cancel the waiting findings stay untriaged (as before).
    async done() {
      const t0 = Date.now();
      while (running.size) await Promise.race(running);
      r.timing.triage_tail_ms = Date.now() - t0;
      if (first !== null) r.timing.triage_ms = last - first;
    },
  };
}

// Wall time of one phase into r.timing (milliseconds; no code, no finding text).
async function timed(r, key, fn) {
  const t0 = Date.now();
  try { return await fn(); } finally { r.timing[key] = Date.now() - t0; }
}

async function runReview(r, sel, parts, tmp) {
  const t = task;
  try {
    r.phase = 'scan'; save(r);
    const stop = await timed(r, 'scan_ms', () => prescan(r, parts, tmp, t));
    if (stop) return finish(r, ...stop);
    r.phase = 'review'; save(r);
    const queue = triageQueue(r, sel, t);
    const failed = await reviewAll(r, parts, sel, tmp, t, queue);
    if (t.cancel) { await queue.done(); return finish(r, 'cancelled', 'cancelled'); }
    r.phase = 'triage'; save(r);
    await queue.done();
    if (t.cancel) return finish(r, 'cancelled', 'cancelled');
    r.verdict = worst(r.findings);
    // 4. Tickets for confirmed findings only.
    r.phase = 'tickets'; save(r);
    const confirmed = r.findings.filter((f) => f.triage?.verdict === 'confirmed');
    if (confirmed.length) {
      r.tickets = await timed(r, 'tickets_ms', () => tickets.file(confirmed, { project: project(r.project), ctx: ticketCtx(r), max: crConfig().tickets_max, save: () => save(r) }));
    }
    return finish(r, failed ? 'partial' : 'done', failed || null);
  } catch (e) {
    log.warn('code review failed', { review: r.id, error: e.message });
    return finish(r, 'error', 'internal');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    task = null;
    try { prune(r.project); } catch { /* next time */ }
  }
}

function finish(r, result, reason) {
  Object.assign(r, { state: 'done', result, reason, phase: null, ended: Date.now() });
  if (r.timing) r.timing.total_ms = r.ended - r.started;
  for (const part of r.parts) if (part.status === 'pending' || part.status === 'running') part.status = 'not-reviewed';
  save(r);
  const created = r.findings.filter((f) => f.ticket?.action === 'created').length;
  event('code-review', `Gemini code review ${r.id} of ${r.project} ended: ${result}${reason ? ` (${reason})` : ''}; ${r.parts.filter((p) => p.status === 'done').length}/${r.parts.length} part(s), `
    + `${r.findings.length} finding(s), ${created} ticket(s), ${r.tokens.gemini} Gemini + ${r.tokens.claude} Claude tokens`);
  return r;
}

// digest = that of the preview the user confirmed; without it, or with another one, nothing starts.
export async function start(p, scope, who, digest) {
  if (!available()) throw httpError('The code review is not available on this server.', 404);
  project(p);
  if (!consents()[p]) throw httpError('This project has not been allowed for the Gemini code review yet.', 403);
  if (task) throw httpError('A code review is already running; one at a time.', 409);
  const now = Date.now();
  if (startedToday(now) >= crConfig().reviews_per_day) throw httpError('The daily limit of code reviews is reached; try again tomorrow.', 429);
  task = { project: p, id: null, ac: new AbortController(), cancel: false }; // reserve before the async selection
  let prep;
  const t0 = Date.now();
  try { prep = await prepared(p, scope); } catch (e) { task = null; throw e; }
  const { sel, parts, tmp } = prep;
  if (!parts.length || parts.length > crConfig().calls_max) {
    fs.rmSync(tmp, { recursive: true, force: true }); task = null;
    throw parts.length ? httpError(`This needs ${parts.length} Gemini calls; at most ${crConfig().calls_max}. Pick a smaller range or folder.`, 413)
      : httpError('Nothing to review in this range (no allowed source files changed).', 400);
  }
  if (digestOf(p, sel, parts) !== digest) {
    fs.rmSync(tmp, { recursive: true, force: true }); task = null;
    throw httpError('This is not what you checked: the range or the code has changed since. Nothing was sent; check the range again.', 409);
  }
  const id = `${new Date(now).toISOString().replace(/[-:.]/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
  task.id = id;
  const r = {
    id, project: p, by: who, started: now, ended: null, state: 'running', phase: 'select', result: null, reason: null,
    scope: { kind: scope?.kind, ...(scope?.from ? { from: String(scope.from).slice(0, 200) } : {}), ...(scope?.to ? { to: String(scope.to).slice(0, 200) } : {}),
      ...(scope?.version ? { version: String(scope.version).slice(0, 40) } : {}), ...(scope?.path ? { path: String(scope.path).slice(0, 400) } : {}) },
    range: sel.range, ref: sel.ref, version: VERSION, files: fileList(sel), skipped: sel.skipped, estimate: src.estimate(parts),
    parts: parts.map((x, i) => ({ n: i + 1, files: x.files, bytes: x.bytes, status: 'pending' })),
    findings: [], tokens: { gemini: 0, claude: 0 }, verdict: null, tickets: null, refused: [],
    // Where the time goes (#215): per phase, per part (scan_ms, gemini_ms, gemini_s) and per triage batch.
    timing: { select_ms: Date.now() - t0 }, triage_batches: [], triage_config: { model: crConfig().claude_model, effort: crConfig().claude_effort, batch: crConfig().triage_batch },
  };
  save(r);
  event('code-review', `${who} started Gemini code review ${id} of ${p} (${sel.range}, ${parts.length} call(s), ${r.files.length} file(s))`);
  runReview(r, sel, parts, tmp).catch(() => {});
  return { id, state: 'running', review: summary(r) };
}

export function cancel(p, id) {
  load(p, id);
  if (!task || task.id !== id || task.project !== p) throw httpError('This review is not running.', 409);
  task.cancel = true;
  task.ac.abort();
  return { cancelling: true };
}

// ---------- reading ----------

function summary(r) {
  const count = (v) => r.findings.filter((f) => f.triage?.verdict === v).length;
  return {
    id: r.id, project: r.project, by: r.by, started: r.started, ended: r.ended, state: r.state, phase: r.phase, result: r.result, reason: r.reason,
    range: r.range, verdict: r.verdict, files: r.files.length, parts: r.parts.length, partsDone: r.parts.filter((x) => x.status === 'done').length,
    findings: r.findings.length, confirmed: count('confirmed'), unsure: count('unsure'), falsePositive: count('false-positive'),
    tickets: r.findings.filter((f) => f.ticket?.action === 'created').length, tokens: r.tokens,
  };
}
const shownText = (s) => mask(String(s ?? ''));
function shown(r) {
  return {
    ...r, summary: summary(r),
    findings: r.findings.map((f) => ({ ...f, title: shownText(f.title), failure_scenario: shownText(f.failure_scenario), suggestion: shownText(f.suggestion),
      triage: f.triage ? { ...f.triage, reason: shownText(f.triage.reason) } : null })),
  };
}

// What the page shows about ticketing, asked of Forgejo at most once per 10 minutes per repository; making a ticket
// always asks again (tickets.file), so a repository that just became public still gets nothing.
const BLOCKED_MS = 10 * 60_000;
const blockedSeen = new Map(); // project settings → { at, value: Promise }
function shownBlocked(pr) {
  const key = JSON.stringify([pr.forgejo_repo || '', !!pr.forgejo_repo_private_checked]);
  const seen = blockedSeen.get(key);
  if (seen && Date.now() - seen.at < BLOCKED_MS) return seen.value;
  const value = tickets.blocked(pr);
  blockedSeen.set(key, { at: Date.now(), value });
  return value;
}

export async function overview() {
  if (!available()) return { available: false };
  const all = consents();
  const shownProjects = Object.entries(projects()).filter(([, pr]) => pr.enabled !== false && pr.path);
  const list = await Promise.all(shownProjects.map(async ([id, pr]) => ({ id, label: pr.label || id, source: pr.source, repo: pr.forgejo_repo || null,
    consent: all[id] || null, present: fs.existsSync(pr.path), tickets: await shownBlocked(pr) })));
  return { available: true, busy: task ? { project: task.project, id: task.id } : null, projects: list, perDay: crConfig().reviews_per_day,
    usedToday: startedToday(Date.now()), callsMax: crConfig().calls_max, ticketsMax: crConfig().tickets_max, neverSent: NEVER_SENT };
}

export function history(p) {
  project(p);
  return { reviews: ids(p).reverse().map((id) => { try { return summary(closeInterrupted(load(p, id))); } catch { return null; } }).filter(Boolean) };
}
export function review(p, id) { project(p); return shown(closeInterrupted(load(p, id))); }

// The choices for "pick a version": copies (before-V) or recent commits.
export async function versions(p) {
  const pr = project(p);
  const root = realDir(pr.path, 'project folder');
  if (pr.source === 'copy') {
    if (!pr.copies_dir) return { kind: 'copy', live: liveVersion(root), versions: [] };
    return { kind: 'copy', live: liveVersion(root), versions: src.copyVersions(realDir(pr.copies_dir, 'copies folder'), liveVersion(root)).list.slice(0, 30) };
  }
  let out = '';
  try { out = (await src.git(root, ['log', '-n', '30', '--format=%H%x1f%cI%x1f%s', '--end-of-options', 'HEAD', '--'])).toString('utf8'); } catch { /* no commits */ }
  const commits = out.split('\n').filter(Boolean).map((l) => { const [id, date, subject] = l.split('\x1f'); return { id, date, subject: mask(subject || '').slice(0, 100) }; });
  return { kind: 'git', commits };
}

// ---------- tickets afterwards ----------

// One ticket action per review at a time: two at once would both see "no ticket yet" and make two (#569).
const ticketing = new Set();
async function oneTicketAction(p, id, fn) {
  const key = `${p}/${id}`;
  if (ticketing.has(key)) throw httpError('A ticket action of this review is still running.', 409);
  ticketing.add(key);
  try { return await fn(); } finally { ticketing.delete(key); }
}
export const ticketAnyway = (p, id, n, who) => oneTicketAction(p, id, () => makeTicket(p, id, n, who));
export const retryTickets = (p, id, who) => oneTicketAction(p, id, () => retry(p, id, who));

// "Make a ticket anyway" for an unsure / false-positive (or limit-skipped) finding: exactly the same checks.
async function makeTicket(p, id, n, who) {
  const pr = project(p);
  const r = closeInterrupted(load(p, id));
  if (r.state === 'running') throw httpError('This review is still running.', 409);
  const f = r.findings.find((x) => x.n === Number(n));
  if (!f) throw httpError('No such finding.', 404);
  if (f.ticket && ['created', 'commented'].includes(f.ticket.action)) throw httpError('This finding already has a ticket.', 409);
  f.manual = true;
  const ctx = { ...ticketCtx(r, who), alreadyCreated: 0 };
  const out = await tickets.file([f], { project: pr, ctx, max: 1, save: () => save(r) });
  if (!f.ticket || ['secret', 'closed-duplicate'].includes(f.ticket.action)) { delete f.manual; save(r); }
  save(r);
  event('code-review', `${who} asked for a ticket for finding ${f.n} of code review ${id} (${p}): ${f.ticket?.action || out.error || 'none'}`);
  if (out.error) throw httpError(out.error === 'forgejo' ? 'Forgejo did not take the ticket; try again later.' : `No ticket: ${out.error}.`, out.error === 'forgejo' ? 502 : 409);
  return { finding: f.n, ticket: f.ticket };
}

// After a Forgejo failure: create only the tickets that are still missing (the fingerprint makes it idempotent).
async function retry(p, id, who) {
  const pr = project(p);
  const r = closeInterrupted(load(p, id));
  if (r.state === 'running') throw httpError('This review is still running.', 409);
  const confirmed = r.findings.filter((f) => f.triage?.verdict === 'confirmed' && !f.manual);
  r.tickets = await tickets.file(confirmed, { project: pr, ctx: ticketCtx(r, who), max: crConfig().tickets_max, save: () => save(r) });
  save(r);
  event('code-review', `${who} retried the tickets of code review ${id} (${p}): ${r.tickets.created} new, ${r.tickets.error || 'ok'}`);
  return { tickets: r.tickets, review: summary(r) };
}

// ---------- routes ----------

export function routes(app, required) {
  try { recover(); } catch (e) { log.warn('code review recovery failed', { error: e.message }); }
  const admin = adminOnly(required);
  const handle = (fn) => async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    try { return await fn(req, reply, s); } catch (e) { return sendError(reply, e); }
  };
  const on = () => { if (!available()) throw httpError('The code review is not available on this server.', 404); };
  // For the menu item on every page: no Forgejo calls (#572).
  app.get('/api/code-review/available', handle(() => ({ available: available() })));
  app.get('/api/code-review', handle(() => overview()));
  app.post('/api/code-review/preview', handle((req) => preview(req.body?.project, req.body?.scope)));
  app.post('/api/code-review/start', handle(async (req, reply, s) => {
    if (req.body?.confirm !== true) throw httpError('Confirm first: the code goes (scrubbed) to Google.', 400);
    const r = await start(req.body?.project, req.body?.scope, s.name, req.body?.digest); reply.code(202); return r;
  }));
  app.post('/api/code-review/projects/:project/consent', handle((req, _r, s) => { on(); return setConsent(req.params.project, req.body?.allow === true, s.name); }));
  app.get('/api/code-review/projects/:project/versions', handle((req) => { on(); return versions(req.params.project); }));
  app.get('/api/code-review/projects/:project/reviews', handle((req) => { on(); return history(req.params.project); }));
  app.get('/api/code-review/projects/:project/reviews/:id', handle((req) => { on(); return review(req.params.project, req.params.id); }));
  app.post('/api/code-review/projects/:project/reviews/:id/cancel', handle((req) => { on(); return cancel(req.params.project, req.params.id); }));
  app.post('/api/code-review/projects/:project/reviews/:id/tickets', handle((req, _r, s) => { on(); return retryTickets(req.params.project, req.params.id, s.name); }));
  app.post('/api/code-review/projects/:project/reviews/:id/findings/:n/ticket', handle((req, _r, s) => { on(); return ticketAnyway(req.params.project, req.params.id, req.params.n, s.name); }));
}

// Test helper: wait until the running review (if any) has ended.
export async function settle(ms = 30_000) {
  const end = Date.now() + ms;
  while (task && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return !task;
}
