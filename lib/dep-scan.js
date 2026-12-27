// Scheduled vulnerability scan of package-lock.json (#82) with a ledger of accepted risks that expire. The only advisory
// source is `npm audit`, which needs the npm registry: without an answer from it the scan is "not run", never "clean".
// Libraries copied into public/vendor are not in the lock file: they are asked at OSV (api.osv.dev), by name and version.
// Off by default (it contacts the registry and OSV); turn on with [dep_scan] enabled = true.
import fs from 'node:fs';
import { db, event } from './db.js';
import { config, APP_DIR } from './config.js';
import { run } from './exec.js';
import { notify } from './agent/notify.js';
import { adminOnly } from './roles.js';
import { HOUR, MINUTE } from './time.js';
import { logger } from './log.js';

const log = logger('dep-scan');

db.exec(`
CREATE TABLE IF NOT EXISTS dep_scan_runs (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, ran INTEGER NOT NULL, reason TEXT, state TEXT NOT NULL, findings TEXT NOT NULL);
`);

const AUDIT_TIMEOUT_MS = 120_000;
const AUDIT_OUT_MAX = 8 * 1024 * 1024;
const FIRST_RUN_DELAY_MS = 10 * MINUTE;
const KEEP_RUNS = 20;
const SEVERITY = ['info', 'low', 'moderate', 'high', 'critical'];
const SERIOUS = new Set(['high', 'critical']);
const GHSA = /\bGHSA(?:-[23456789cfghjmpqrvwx]{4}){3}\b/;
const DAY_MS = 24 * HOUR;

const notRun = (reason) => ({ ran: false, reason, findings: [] });

// The copies in public/vendor/<name>; bin/test-vendored.mjs holds them against their LICENSE file.
export const VENDORED = [{ name: 'mermaid', version: '11.17.2' }];
const OSV_URL = 'https://api.osv.dev/v1/query';
const OSV_TIMEOUT_MS = 30_000;
async function askOsv(fetchFn) {
  const findings = [];
  try {
    for (const v of VENDORED) {
      const res = await fetchFn(OSV_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(OSV_TIMEOUT_MS), body: JSON.stringify({ package: { name: v.name, ecosystem: 'npm' }, version: v.version }) });
      if (!res.ok) return notRun(`vendored libraries: OSV answered ${res.status}`);
      const answer = await res.json();
      if (!answer || typeof answer !== 'object' || (answer.vulns && !Array.isArray(answer.vulns)) || answer.next_page_token) return notRun('vendored libraries: unknown OSV answer');
      findings.push(...(answer.vulns || []).map((x) => osvFinding(v, x)));
    }
  } catch (e) { return notRun(`vendored libraries: OSV not reachable (${e.message})`); }
  return { ran: true, reason: null, findings };
}
function osvFinding(v, x) {
  const severity = String(x?.database_specific?.severity ?? '').toLowerCase();
  const id = String(x?.id ?? '?');
  return { id, package: v.name, severity: SEVERITY.includes(severity) ? severity : 'high', title: String(x?.summary ?? '').slice(0, 200), url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`, range: `vendored ${v.version}` };
}
// npm's report plus the vendored libraries. Without an answer from OSV a clean npm report is no clean scan.
async function withVendored(npm, fetchFn) {
  if (!npm.ran) return npm;
  const osv = await askOsv(fetchFn);
  if (osv.ran) return { ...npm, findings: [...npm.findings, ...osv.findings] };
  return npm.findings.length ? npm : osv;
}

// The JSON of `npm audit --json` (report version 2) → { ran, reason, findings: [{ id, package, severity, title, url, range }] }.
// Anything that is not a complete report (an error object, no JSON, another format) means: not run.
export function parseAudit(stdout) {
  let j;
  try { j = JSON.parse(String(stdout ?? '')); } catch { return notRun('no JSON from npm audit'); }
  const wrong = reportProblem(j);
  if (wrong) return notRun(wrong);
  const found = new Map();
  for (const [pkg, v] of Object.entries(j.vulnerabilities)) {
    for (const f of advisories(pkg, v)) found.set(`${f.id} ${f.package}`, f);
  }
  return { ran: true, reason: null, findings: [...found.values()] };
}
// Why this JSON is not a complete report, or null.
function reportProblem(j) {
  if (!j || typeof j !== 'object') return 'no JSON from npm audit';
  if (j.error) return `npm audit: ${[j.error.code, j.error.summary].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 300) || 'error'}`;
  if (j.auditReportVersion !== 2 || !j.vulnerabilities || typeof j.vulnerabilities !== 'object' || !j.metadata?.vulnerabilities) return 'unknown npm audit report format';
  return null;
}
// The advisories of one vulnerable package; a string in `via` = "through that other package", listed under its own name.
function advisories(pkg, v) {
  return (Array.isArray(v?.via) ? v.via : []).filter((via) => via && typeof via === 'object').map((via) => ({
    id: GHSA.exec(String(via.url ?? ''))?.[0] ?? `npm-${via.source ?? '?'}`,
    package: String(via.name || pkg),
    severity: SEVERITY.includes(via.severity) ? via.severity : 'high', // unknown severity counts as serious
    title: String(via.title ?? '').slice(0, 200), url: String(via.url ?? ''), range: String(via.range ?? ''),
  }));
}

// The ledger: { "accepted": [{ "id": "GHSA-…", "package": "name" (optional), "reason": "…", "expires": "YYYY-MM-DD" }] }.
// An entry without reason or a valid expiry date is ignored (and reported), so nothing is accepted forever by accident.
export function readLedger(file = config.dep_scan.accepted_file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { entries: [], errors: e.code === 'ENOENT' ? [] : [`ledger unreadable: ${e.message}`] }; }
  const entries = [], errors = [];
  for (const [i, x] of (Array.isArray(j?.accepted) ? j.accepted : []).entries()) {
    const expires = Date.parse(`${x?.expires}T23:59:59Z`);
    if (typeof x?.id !== 'string' || !x.id || typeof x.reason !== 'string' || !x.reason.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.expires)) || !Number.isFinite(expires)) {
      errors.push(`ledger entry ${i + 1} needs id, reason and expires (YYYY-MM-DD)`);
      continue;
    }
    entries.push({ id: x.id, package: typeof x.package === 'string' ? x.package : null, reason: x.reason, expires });
  }
  return { entries, errors };
}

// Findings + ledger → { state: 'ok'|'warn'|'error'|'not-run', open, accepted, expired, findings (each with status) }.
export function evaluate(scan, ledger, now = Date.now()) {
  if (!scan.ran) return { state: 'not-run', reason: scan.reason, findings: [], open: 0, accepted: 0, expired: 0, ledgerErrors: ledger.errors };
  const findings = scan.findings.map((f) => {
    // Of several acceptances of one finding the one that lasts longest counts, wherever it stands in the file.
    const entry = ledger.entries.filter((e) => e.id === f.id && (!e.package || e.package === f.package)).sort((a, b) => b.expires - a.expires)[0];
    const status = !entry ? 'open' : entry.expires > now ? 'accepted' : 'expired';
    return { ...f, status, ...(entry ? { expires: entry.expires, why: entry.reason } : {}) };
  });
  const open = findings.filter((f) => f.status !== 'accepted');
  const state = open.some((f) => SERIOUS.has(f.severity)) ? 'error' : open.length || ledger.errors.length ? 'warn' : 'ok';
  return { state, reason: null, findings, open: open.length, accepted: findings.length - open.length, expired: findings.filter((f) => f.status === 'expired').length, ledgerErrors: ledger.errors };
}

// One scan: npm audit on the lock file only (no node_modules needed, dev dependencies left out), plus the vendored copies.
export async function scan({ exec = run, fetchFn = globalThis.fetch, now = Date.now(), ledgerFile = config.dep_scan.accepted_file } = {}) {
  const args = ['audit', '--json', '--omit=dev', '--package-lock-only', '--prefix', APP_DIR];
  let parsed;
  try {
    const r = await exec(config.dep_scan.npm, args, { timeoutMs: AUDIT_TIMEOUT_MS, outMax: AUDIT_OUT_MAX, errMax: 64 * 1024 });
    // npm audit exits 1 when it finds something, so the exit code says nothing; the JSON decides.
    parsed = r.timedOut ? notRun('npm audit timed out') : r.truncated ? notRun('npm audit output larger than the limit') : r.error && !r.stdout ? notRun(`npm not runnable: ${r.error}`) : parseAudit(r.stdout);
  } catch (e) { parsed = notRun(`npm audit failed: ${e.message}`); }
  parsed = await withVendored(parsed, fetchFn);
  const result = { at: now, ...evaluate(parsed, readLedger(ledgerFile), now) };
  store(result);
  return result;
}

const last = () => db.prepare('SELECT * FROM dep_scan_runs ORDER BY id DESC LIMIT 1').get();
// The baseline for "new" findings: a not-run row stores no findings, so comparing with it would re-alert every known
// finding after one registry or network failure (#204).
const lastRan = () => db.prepare('SELECT * FROM dep_scan_runs WHERE ran = 1 ORDER BY id DESC LIMIT 1').get();
const seriousOpen = (findings) => findings.filter((f) => f.status !== 'accepted' && SERIOUS.has(f.severity)).map((f) => `${f.id} ${f.package}`);

function store(result) {
  const before = lastRan();
  db.prepare('INSERT INTO dep_scan_runs (at, ran, reason, state, findings) VALUES (?, ?, ?, ?, ?)').run(result.at, result.state === 'not-run' ? 0 : 1, result.reason, result.state, JSON.stringify(result.findings));
  // The last scan that ran stays, however many failed after it: it is the baseline for what is new.
  db.prepare('DELETE FROM dep_scan_runs WHERE id NOT IN (SELECT id FROM dep_scan_runs ORDER BY id DESC LIMIT ?) AND id IS NOT (SELECT MAX(id) FROM dep_scan_runs WHERE ran = 1)').run(KEEP_RUNS);
  const known = new Set(before ? seriousOpen(JSON.parse(before.findings)) : []);
  const fresh = seriousOpen(result.findings).filter((x) => !known.has(x));
  if (fresh.length) {
    const text = `Dependency scan: ${fresh.length} new open high/critical finding(s): ${fresh.slice(0, 5).join(', ')}`;
    event('security', text, { findings: fresh });
    notify('error', { title: 'Dependency scan', text, urgent: false });
  } else event('maintenance', `Dependency scan: ${result.state}${result.reason ? ` (${result.reason})` : ''}`);
}

// Status line. Off = says off; no run, a failed run or a stale last run is never shown as clean.
export function check(now = Date.now()) {
  const c = (state, text, w = {}) => ({ id: 'dep-scan', name: 'Dependency scan', state, text, w });
  if (!config.dep_scan.enabled) return c('ok', 'off (dep_scan.enabled)');
  const r = last();
  if (!r) return c('warn', 'not run yet');
  const age = Math.round((now - r.at) / DAY_MS);
  if (!r.ran) return c('warn', 'not run: {r} ({d} days ago)', { r: r.reason || '?', d: age });
  if (now - r.at > 2 * config.dep_scan.interval_hours * HOUR) return c('warn', 'last scan {d} days ago', { d: age });
  const f = JSON.parse(r.findings);
  const open = f.filter((x) => x.status !== 'accepted');
  if (r.state === 'ok') return c('ok', f.length ? 'no open findings ({n} accepted, {d} days ago)' : 'no known vulnerabilities ({d} days ago)', { n: f.length, d: age });
  return c(r.state, '{o} open finding(s), {s} high/critical, {e} acceptance(s) expired', { o: open.length, s: seriousOpen(f).length, e: f.filter((x) => x.status === 'expired').length });
}

let timer = null;
const RETRY_MS = 6 * HOUR; // after a scan that did not run (registry or network)
// How long after a run the next one is due.
export const nextAfter = (ran, interval = config.dep_scan.interval_hours * HOUR) => (ran ? interval : Math.min(RETRY_MS, interval));
// The first scan after a start: when the last one is due, not at every restart.
export function firstDelay(now = Date.now()) {
  const l = last(), due = l ? l.at + nextAfter(l.ran) : 0;
  return Math.max(FIRST_RUN_DELAY_MS, due - now);
}
export function start() {
  if (!config.dep_scan.enabled || timer) return;
  const plan = (ms) => { timer = setTimeout(once, ms); timer.unref(); };
  const once = () => scan()
    .then((r) => plan(nextAfter(r.state !== 'not-run')), (err) => { log.error('dependency scan failed', { err }); plan(nextAfter(false)); });
  plan(firstDelay());
}

export function routes(app, { required }) {
  const admin = adminOnly(required);
  app.get('/api/dep-scan', async (req, reply) => {
    if (!admin(req, reply)) return undefined;
    return { check: check(), runs: db.prepare('SELECT id, at, ran, reason, state, findings FROM dep_scan_runs ORDER BY id DESC LIMIT 5').all().map((r) => ({ ...r, findings: JSON.parse(r.findings) })) };
  });
  // Contacting the registry stays off until the admin turned the scan on in the config.
  app.post('/api/dep-scan/run', async (req, reply) => {
    if (!admin(req, reply)) return undefined;
    if (!config.dep_scan.enabled) return reply.code(409).send({ error: 'The dependency scan is off ([dep_scan] enabled = false).' });
    return scan();
  });
}
