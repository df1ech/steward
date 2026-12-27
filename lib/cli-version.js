// Claude CLI version: which version runs, which one is known good, and an optional guard (#78). Steward depends on the
// CLI's stream-json and permission-prompt protocol, so a new CLI version is only trusted after a smoke turn that goes
// through Steward's own permission socket. Steward never updates the CLI itself: it only detects, warns and (with
// claude_cli.guard = "block") refuses new chat turns until an admin has run the smoke test or pinned the version.
import fs from 'node:fs';
import { db, event, setting, setSetting } from './db.js';
import { config } from './config.js';
import { CLAUDE_BIN, WORKDIR } from './paths.js';
import { run } from './exec.js';
import * as cli from './cli.js';
import * as permission from './permission.js';
import { notify } from './agent/notify.js';
import { logger } from './log.js';
import { adminOnly } from './roles.js';
import { unknownTools } from './target/tools.js';

const log = logger('cli-version');

db.exec(`
CREATE TABLE IF NOT EXISTS cli_versions (
  version TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  smoke_ok INTEGER, smoke_at INTEGER, smoke_reason TEXT, smoke_by TEXT);
`);

const VERSION_RE = /^v?(\d+\.\d+\.\d+(?:-[\w.]+)?)\b/;
const VERSION_TIMEOUT_MS = 15_000;
const SMOKE_TIMEOUT_MS = 180_000;
const SMOKE_MAX_TURNS = 3;
// The smoke turn talks as a chat that never exists: the permission server answers every tool call with "Unknown chat.",
// so nothing can run, and seeing that answer in the tool result proves the whole permission round trip works.
export const SMOKE_CHAT = 'steward-cli-smoke-test';
export const SMOKE_WORD = 'STEWARD-SMOKE-OK';
const SMOKE_PROMPT = `This is an automatic protocol check. Call the Bash tool exactly once with the command \`true\`. It will be refused; that is expected. Then reply with exactly the word ${SMOKE_WORD} and nothing else.`;
const UNKNOWN_CHAT_ANSWER = 'Unknown chat.';

export const parseVersion = (text) => VERSION_RE.exec(String(text ?? '').trim())?.[1] ?? null;

// Record a version (from `claude --version` or the init event of a turn); a version never seen before is announced once.
export function see(version, now = Date.now()) {
  if (!version) return false;
  const fresh = db.prepare('INSERT OR IGNORE INTO cli_versions (version, first_seen, last_seen) VALUES (?, ?, ?)').run(version, now, now).changes > 0;
  if (!fresh) { db.prepare('UPDATE cli_versions SET last_seen = ? WHERE version = ?').run(now, version); return false; }
  const good = knownGood();
  if (good && good !== version) {
    const text = `Claude CLI version changed: ${good} → ${version} (not smoke-tested yet)`;
    event('maintenance', text, { version, known_good: good });
    notify('error', { title: 'Claude CLI changed', text, urgent: false });
  } else if (!good) event('maintenance', `Claude CLI version ${version} seen (no known-good version yet)`, { version });
  return true;
}

// Tools in the init event that lib/target/tools.js cannot place (#658): Steward asks for them whatever the rules say, so each
// one is announced once, until the list there names it.
const REPORTED_TOOLS = 'cli_unknown_tools';
function seeTools(names, version) {
  const unknown = unknownTools(names);
  if (!unknown.length) return;
  const known = setting(REPORTED_TOOLS);
  const reported = Array.isArray(known) ? known : [];
  const fresh = unknown.filter((n) => !reported.includes(n));
  if (!fresh.length) return;
  setSetting(REPORTED_TOOLS, [...reported, ...fresh]);
  event('maintenance', `Claude CLI ${version || '(unknown version)'} has tools Steward does not know: ${fresh.join(', ')}. No rule fits them, so they are always asked (lib/target/tools.js)`, { version, tools: fresh });
}

// The version and the tools a turn reports in its init event (lib/agent/stream.js).
// → true for a version that was never seen before.
export function seeInit(m) {
  const version = parseVersion(m?.claude_code_version);
  seeTools(m?.tools, version);
  return see(version);
}

// `claude --version`, cached on the binary (real path, size, mtime): an update replaces the file, so it is noticed.
// A failed call is kept for a short while only: one timeout must not stick until the next update.
const FAILED_KEEP_MS = 60_000;
let cached = null;
export async function installedVersion(bin = CLAUDE_BIN) {
  let stamp;
  try { const real = fs.realpathSync(bin); const st = fs.statSync(real); stamp = `${real}:${st.size}:${st.mtimeMs}`; } catch (e) { return { version: null, error: `CLI not found (${e.code || e.message})` }; }
  if (cached?.stamp === stamp && (cached.result.version || Date.now() - cached.at < FAILED_KEEP_MS)) return cached.result;
  const r = await run(bin, ['--version'], { timeoutMs: VERSION_TIMEOUT_MS, outMax: 4096, errMax: 4096 });
  const version = parseVersion(r.stdout);
  const result = version ? { version } : { version: null, error: `no version from --version (${r.timedOut ? 'timeout' : r.error || `exit ${r.code}`})` };
  cached = { stamp, result, at: Date.now() };
  if (version) see(version);
  return result;
}
export const forgetInstalled = () => { cached = null; };

export const pinned = () => config.claude_cli.pin_version || null;
// Known good = the pinned version, otherwise the last version that passed the smoke test.
export function knownGood() {
  return pinned() || db.prepare('SELECT version FROM cli_versions WHERE smoke_ok = 1 ORDER BY smoke_at DESC LIMIT 1').get()?.version || null;
}
const passed = (version) => !!db.prepare('SELECT 1 FROM cli_versions WHERE version = ? AND smoke_ok = 1').get(version);

// → { state: 'ok'|'warn'|'error', text, w } for the status page (text is a template the page translates).
export function verdict(version, error = null) {
  const good = knownGood();
  if (!version) return { state: 'warn', text: 'version unknown ({e})', w: { e: error || '?' } };
  const pin = pinned();
  if (pin) return pin === version ? { state: 'ok', text: '{v} (pinned)', w: { v: version } } : { state: 'error', text: '{v} differs from the pinned version {p}', w: { v: version, p: pin } };
  if (passed(version)) return { state: 'ok', text: '{v} (smoke test passed)', w: { v: version } };
  if (!good) return { state: 'warn', text: '{v}, not smoke-tested yet', w: { v: version } };
  return { state: 'warn', text: '{v} replaced known-good {g}: smoke test pending', w: { v: version, g: good } };
}

export async function check() {
  const { version, error } = await installedVersion();
  const v = verdict(version, error);
  return { id: 'claude-cli', name: 'Claude CLI', ...v, guard: config.claude_cli.guard };
}

// The guard before a chat turn: null = go, otherwise the reason the turn is refused. Only with guard = "block";
// a local-model turn is not affected (lib/agent/turn.js does not call this for it).
export async function blockReason() {
  if (config.claude_cli.guard !== 'block') return null;
  const { version, error } = await installedVersion();
  const v = verdict(version, error);
  if (v.state === 'ok') return null;
  return `Claude CLI ${version || '(unknown version)'} is not approved yet (claude_cli.guard = block): an admin runs the smoke test on the status page or pins the version.`;
}

// Folds the messages of the smoke turn into what the check needs.
const parts = (m) => (Array.isArray(m.message?.content) ? m.message.content : []);
const resultText = (c) => (typeof c.content === 'string' ? c.content : JSON.stringify(c.content ?? ''));
function collect(seen, m) {
  if (m.type === 'system' && m.subtype === 'init') seen.version = parseVersion(m.claude_code_version);
  if (m.type === 'assistant') seen.toolCalls += parts(m).filter((c) => c?.type === 'tool_use').length;
  if (m.type === 'user' && parts(m).some((c) => c?.type === 'tool_result' && resultText(c).includes(UNKNOWN_CHAT_ANSWER))) seen.permissionRoundTrip = true;
  if (m.type === 'result') seen.result = m;
}

// → null when everything matched, otherwise why the smoke test failed.
export function judge(seen, installed) {
  if (!seen.version) return 'no init event with claude_code_version';
  if (installed && seen.version !== installed) return `the turn ran ${seen.version}, the installed CLI says ${installed}`;
  if (!seen.toolCalls) return 'the model made no tool call, so the permission path was not exercised';
  if (!seen.permissionRoundTrip) return 'the tool call did not come back through Steward\'s permission socket';
  if (seen.result?.subtype !== 'success') return `no successful result (${seen.result?.subtype || 'none'})`;
  if (!String(seen.result.result ?? '').includes(SMOKE_WORD)) return 'the answer did not contain the expected word';
  return null;
}

// One short turn on the installed CLI; marks the version good when it passes. by = the admin who asked.
// Only one at a time (#205): a turn takes up to minutes and every run uses the same SMOKE_CHAT, so a second call while
// one runs gets the running promise instead of starting a parallel claude process.
let running = null;
export const smokeRunning = () => running !== null;
export function smokeTest(opts = {}) {
  if (running) return running;
  running = runSmokeTest(opts).finally(() => { running = null; });
  return running;
}

async function runSmokeTest({ by = null, once = cli.once } = {}) {
  forgetInstalled();
  const { version: installed, error } = await installedVersion();
  if (!installed) return record(null, false, error, by);
  const seen = { version: null, toolCalls: 0, permissionRoundTrip: false, result: null };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), SMOKE_TIMEOUT_MS);
  try {
    const options = { cwd: WORKDIR, persistSession: false, effort: 'low', maxTurns: SMOKE_MAX_TURNS, tools: ['Bash'], ...permission.cliOptions(SMOKE_CHAT) };
    for await (const m of once(SMOKE_PROMPT, options, { signal: ac.signal })) collect(seen, m);
  } catch (e) {
    log.warn('smoke turn failed', { err: e });
    return record(installed, false, `the turn failed: ${e.message}`, by);
  } finally { clearTimeout(timer); }
  const why = judge(seen, installed);
  return record(installed, !why, why, by);
}

function record(version, good, reason, by) {
  const now = Date.now();
  if (version) {
    see(version, now);
    db.prepare('UPDATE cli_versions SET smoke_ok = ?, smoke_at = ?, smoke_reason = ?, smoke_by = ? WHERE version = ?').run(good ? 1 : 0, now, reason || null, by, version);
  }
  event('maintenance', `Claude CLI smoke test ${version || '?'}: ${good ? 'passed' : `failed (${reason})`}${by ? ` (by ${by})` : ''}`, { version, good, ...(by ? { user: by } : {}) });
  return { version, good, reason: reason || null, at: now };
}

export const history = () => db.prepare('SELECT version, first_seen, last_seen, smoke_ok, smoke_at, smoke_reason, smoke_by FROM cli_versions ORDER BY first_seen DESC LIMIT 20').all();

// Admin routes (the role hook lists /api/cli-version as admin-only too). required = lib/auth.js required.
export function routes(app, { required }) {
  const admin = adminOnly(required);
  app.get('/api/cli-version', async (req, reply) => { if (!admin(req, reply)) return undefined; return { ...(await check()), known_good: knownGood(), pinned: pinned(), history: history(), smoke_running: smokeRunning() }; });
  // 409 instead of waiting: the other admin's run is visible on the status page (smoke_running) and its result in history.
  app.post('/api/cli-version/smoke-test', async (req, reply) => {
    const s = admin(req, reply); if (!s) return undefined;
    if (smokeRunning()) return reply.code(409).send({ error: 'A smoke test is already running' });
    return smokeTest({ by: s.name });
  });
}
