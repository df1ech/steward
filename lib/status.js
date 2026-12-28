// Status page (ticks and crosses) and the history of events.
import fs from 'node:fs';
import path from 'node:path';
import { hostname } from 'node:os';
import { run as runProgram } from './exec.js';
import { X509Certificate } from 'node:crypto';
import { db, DATA, setting, event } from './db.js';
import { required } from './auth.js';
import { adminOnly, isAdmin } from './roles.js';
import { busyConversations } from './agent.js';
import { countOpen, SOCKET } from './terminal.js';
import * as backup from './backup.js';
import { verdict as backupVerdict } from './backup-verdict.js';
import { VERSION } from './version.js';
import { versionOnDisk } from './restart.js';
import { config, APP_DIR } from './config.js';
import { utcDay } from './time.js';
import { cliProgramCheck, machinesCheck, trustCheck } from './self-check.js';
import { claudeConfigChecks } from './claude-config-files.js';
import { snapshotCheck } from './claude-json-snapshot.js';
import { check as cliCheck } from './cli-version.js';
import { check as depScanCheck } from './dep-scan.js';
import { CRITICAL_PCT } from '../public/js/shared-values.js';

const CERT = config.server.tls.cert_dir;
const SERVICES = config.server.status_services;
// Values for the {x} placeholders in check names (the page translates the name with them).
const NAMES = { h: config.auth.rp_id, bt: config.backup.target_name || '-', ct: config.self.ct_id, host: hostname() };
const HOUR = 3600 * 1000;

// Runs a short program: { code (exit code, 1 when it was killed), text (trimmed stdout) }.
const runShort = async (cmd, args) => {
  const r = await runProgram(cmd, args, { timeoutMs: 5000 });
  return { code: r.code ?? 1, text: r.stdout.trim() };
};
const roundedSize = (b) => (b < 1048576 ? `${Math.round(b / 1024)} kB` : `${Math.round(b / 1048576)} MB`);
const gb = (b) => `${(b / 1073741824).toFixed(1)} GB`;

// Each check: { id, name, state: 'ok' | 'warn' | 'error', text, w }. text is a template with {x} from w (the page translates it).
const check = (id, name, state, text, w = {}) => ({ id, name, state, text, w: { ...NAMES, ...w } });

// A check that reads something that can fail: an error becomes a failed check.
const attempt = (id, name, make) => {
  try { return make(); } catch (e) { return check(id, name, 'error', '{f}', { f: e.message }); }
};

const attemptAsync = async (id, name, make) => {
  try { return await make(); } catch (e) { return check(id, name, 'error', '{f}', { f: e.message }); }
};

// Traffic light from a free fraction: above `good` fine, above `warn` attention, otherwise failed.
const byFraction = (part, good, warn) => (part > good ? 'ok' : part > warn ? 'warn' : 'error');

async function serviceChecks() {
  const active = await runShort('systemctl', ['is-active', ...SERVICES]);
  const states = active.text.split('\n');
  return SERVICES.map((d, i) => check(`service-${d}`, d, states[i] === 'active' ? 'ok' : 'error', states[i] || 'unknown'));
}

async function terminalChecks() {
  const tmux = await runShort('tmux', ['has-session', '-t', '=claude']); // '=': this name, not claude-old (#873)
  const sock = fs.existsSync(SOCKET);
  return [
    check('tmux', 'tmux session "claude"', tmux.code === 0 ? 'ok' : 'error', tmux.code === 0 ? 'exists' : 'missing (claude-terminal creates it with the next terminal)'),
    check('ttyd', 'Terminal (ttyd socket)', sock ? 'ok' : 'error', sock ? 'ready, {n} open' : 'socket missing', { n: countOpen() }),
  ];
}

export const certificateCheck = () => attempt('certificate', 'Certificate {h}', () => {
  if (config.server.tls.mode === 'none') return check('certificate', 'Certificate {h}', 'ok', 'none: only this computer can connect');
  // The file the server itself uses; its first certificate is that of Steward.
  const x = new X509Certificate(fs.readFileSync(`${CERT}/fullchain.pem`));
  const days = Math.floor((new Date(x.validTo).getTime() - Date.now()) / (24 * HOUR));
  return check('certificate', 'Certificate {h}', days > config.status.certificate_warn_days ? 'ok' : days > config.status.certificate_error_days ? 'warn' : 'error',
    'valid for {d} more days (until {tot})', { d: days, tot: utcDay(new Date(x.validTo).getTime()) });
});

// The integrity check runs in its own process, at most once per QC_FRESH_MS; the page shows the last result.
const QC_FRESH_MS = 6 * HOUR;
const QC_TIMEOUT_MS = 120_000;
const QC_RETRY_MS = 5 * 60_000; // after a check that could not run
const qc = { at: 0, result: '', running: null };
function quickCheck(now = Date.now()) {
  if (!qc.running && now - qc.at > QC_FRESH_MS) {
    qc.running = runProgram(process.execPath, [path.join(APP_DIR, 'bin/db-check.mjs'), `${DATA}/steward.db`], { timeoutMs: QC_TIMEOUT_MS })
      .then((r) => { qc.result = r.code === 0 ? r.stdout.trim() : `check failed: ${r.error || r.stderr.slice(-200)}`; qc.at = r.code === 0 ? now : now - QC_FRESH_MS + QC_RETRY_MS; })
      .finally(() => { qc.running = null; });
  }
  return qc.at ? Promise.resolve(qc.result) : qc.running; // only the very first call waits
}

const databaseCheck = () => attemptAsync('database', 'Database', async () => {
  await quickCheck();
  const size = fs.statSync(`${DATA}/steward.db`).size;
  return check('database', 'Database', qc.result === 'ok' ? 'ok' : 'error', 'check: {c}, {g}', { c: qc.result, g: roundedSize(size) });
});

function backupCheck() {
  if (!config.backup.active) return check('backup', 'Backup', 'ok', 'not configured');
  const bo = backupVerdict(db, Date.now(), config.backup.target_name);
  return check('backup', 'Backup to {bt}', bo.state, bo.text, bo.w);
}

const diskCheck = () => attempt('disk', 'Disk /', () => {
  const s = fs.statfsSync('/');
  const free = s.bavail * s.bsize, total = s.blocks * s.bsize;
  return check('disk', 'Disk /', byFraction(free / total, 0.15, 0.05), '{v} free of {t}', { v: gb(free), t: gb(total) });
});

// Without a container number the memory line names the host instead of "CT 0".
const MEMORY_NAME = config.self.ct_id ? 'Memory CT {ct}' : 'Memory {host}';
const memoryCheck = () => attempt('memory', MEMORY_NAME, () => {
  const m = Object.fromEntries(fs.readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean)
    .map((r) => { const [k, v] = r.split(':'); return [k, parseInt(v, 10) * 1024]; }));
  return check('memory', MEMORY_NAME, byFraction(m.MemAvailable / m.MemTotal, 0.2, 0.08),
    '{v} available of {t}; Steward itself {a}', { v: roundedSize(m.MemAvailable), t: roundedSize(m.MemTotal), a: roundedSize(process.memoryUsage().rss) });
});

export function limitsCheck(lim = setting('limits'), now = Date.now()) {
  if (!lim) return check('limits', 'Claude subscription', 'warn', 'no limits seen yet (arrive with the first answer)');
  const w = lim.unifiedWindows || {};
  // Without a new measurement (login expired, fetching off) a window whose reset has passed is empty again.
  const past = (at) => !!at && at * 1000 <= now;
  const util = (x) => (past(x?.resetsAt) ? 0 : x?.utilization);
  const pct = (x) => (util(x) != null ? `${Math.round(util(x) * 100)}%` : '?');
  const highest = Math.max(util(w.five_hour) || 0, util(w.seven_day) || 0);
  const resets = Object.values(w).map((x) => x?.resetsAt).filter(Boolean);
  const over = lim.resetsAt ? past(lim.resetsAt) : resets.length > 0 && resets.every(past);
  const status = over ? 'allowed' : lim.status;
  // allowed_warning (past a threshold of the CLI) still works.
  const state = status === 'rejected' ? 'error' : status !== 'allowed' || highest * 100 >= CRITICAL_PCT ? 'warn' : 'ok';
  const text = over || past(w.five_hour?.resetsAt) || past(w.seven_day?.resetsAt)
    ? '5 hours {v}, week {w} (as of {m} min ago; reset since then, no new measurement yet)' : '5 hours {v}, week {w} (as of {m} min ago)';
  return check('limits', 'Claude subscription', state, text, { v: pct(w.five_hour), w: pct(w.seven_day), m: Math.round((now - lim.updated) / 60000) });
}

// Another version on disk than the one that runs: a delivery whose restart has not happened yet (#718).
export function appCheck(running = VERSION, disk = versionOnDisk(), minutes = Math.round(process.uptime() / 60)) {
  const behind = !!disk && disk !== running;
  return check('app', 'steward', behind ? 'warn' : 'ok', behind ? 'version {v} is running, {d} is installed: a restart is needed' : 'version {v}, running {m} min, Node {n}',
    { v: running, d: disk, m: minutes, n: process.versions.node });
}

function appChecks() {
  const g = busyConversations();
  return [
    check('conversations', 'Conversations', 'ok', '{b} busy, {w} waiting for permission', { b: g.busy, w: g.waiting }),
    appCheck(),
  ];
}

// Self check (lib/self-check.js, lib/claude-config-files.js, lib/claude-json-snapshot.js): paths and rule names only for admins.
function selfChecks(admin) {
  let claude;
  try { claude = claudeConfigChecks({ admin }); } catch (e) { claude = [check('claude-rules', 'Claude permission rules', 'error', '{f}', { f: e.message })]; }
  return [attempt('trust', 'Trust anchors', () => trustCheck({ admin })), attempt('trust-cli', 'Claude CLI program', () => cliProgramCheck({ admin })),
    attempt('machines', 'Machine list', () => machinesCheck({ admin })), ...claude, attempt('claude-json', 'Claude state (~/.claude.json)', () => snapshotCheck({ admin }))];
}

async function checks(admin = false) {
  return [
    ...await serviceChecks(), ...await terminalChecks(),
    certificateCheck(), await databaseCheck(), backupCheck(), diskCheck(), memoryCheck(), limitsCheck(), ...selfChecks(admin), ...appChecks(),
    await attemptAsync('claude-cli', 'Claude CLI', async () => { const c = await cliCheck(); return check(c.id, c.name, c.state, c.text, c.w); }),
    attempt('dep-scan', 'Dependency scan', () => { const c = depScanCheck(); return check(c.id, c.name, c.state === 'not-run' ? 'warn' : c.state, c.text, c.w); }),
  ];
}

export function routes(app) {
  app.get('/api/status', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    return { time: Date.now(), checks: await checks(isAdmin(s)), backup: backup.state() };
  });

  // History, newest first, per page of 100; filter by kind. Admin only: the events name other users, IPs and chats.
  app.get('/api/events', async (req, reply) => {
    if (!adminOnly(required)(req, reply)) return;
    const kind = String(req.query.kind || '');
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const rows = kind
      ? db.prepare('SELECT id, time, kind, text, details FROM events WHERE kind = ? AND id < ? ORDER BY id DESC LIMIT 100').all(kind, before)
      : db.prepare('SELECT id, time, kind, text, details FROM events WHERE id < ? ORDER BY id DESC LIMIT 100').all(before);
    const kinds = db.prepare('SELECT kind, COUNT(*) n FROM events GROUP BY kind ORDER BY kind').all();
    return { rows: rows.map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null })), kinds };
  });

  app.post('/api/back-up', async (req, reply) => {
    const s = adminOnly(required)(req, reply);
    if (!s) return;
    event('backup', `${s.name} started a backup by hand`, { ip: s.ip });
    try { return { ok: true, ...(await backup.now('manual')) }; }
    catch (e) { return reply.code(409).send({ error: e.message }); }
  });
}
