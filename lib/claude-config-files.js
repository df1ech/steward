// Claude configuration files the CLI reads (settings, skills, commands, agents), judged by checkClaudeConfig(), for the
// status page and `steward config check`, plus the admin action that sets cleanupPeriodDays. Checks have the shape of
// lib/status.js: { id, name, state, text, w, action? } (text is a template the page translates).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAUDE_DIR, WORKDIR } from './paths.js';
import { checkClaudeConfig, listed, MIN_CLEANUP_DAYS, CLAUDE_DEFAULT_CLEANUP_DAYS, FIX_CLEANUP_DAYS } from './claude-config-check.js';
import { writeAtomic } from './util.js';

const MAX_FILES = 300; // skills/commands/agents read per check; more is reported, not read
const MAX_BYTES = 256 * 1024;
const MAX_LISTED = 4;
// Claude Code's fixed location for managed (policy) settings on Linux; not a site setting.
export const MANAGED_SETTINGS = '/etc/claude-code/managed-settings.json';
// The managed settings file and the drop-ins next to it (managed-settings.d/*.json), in the order they are merged.
export function managedFiles(managed = MANAGED_SETTINGS) {
  const dir = managed.replace(/\.json$/, '.d');
  return [managed, ...entries(dir).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort().map((n) => path.join(dir, n))].map((p) => path.resolve(p));
}

// Settings files in the order the CLI lets them win (last wins): user, project, project-local, managed.
export function settingsFiles({ claudeDir = CLAUDE_DIR, workdir = WORKDIR, managed = MANAGED_SETTINGS } = {}) {
  const list = [path.join(claudeDir, 'settings.json'), path.join(workdir, '.claude', 'settings.json'), path.join(workdir, '.claude', 'settings.local.json'), ...managedFiles(managed)];
  return [...new Set(list.map((p) => path.resolve(p)))];
}

// Skills, commands and agents of the user and of the working folder: [{ file, kind }].
export function definitionFiles({ claudeDir = CLAUDE_DIR, workdir = WORKDIR } = {}) {
  const out = [];
  const roots = [...new Set([claudeDir, path.join(workdir, '.claude')].map((p) => path.resolve(p)))];
  for (const root of roots) {
    for (const d of entries(path.join(root, 'skills'))) out.push({ file: path.join(root, 'skills', d, 'SKILL.md'), kind: 'skill' });
    for (const f of entries(path.join(root, 'commands'), true)) if (f.endsWith('.md')) out.push({ file: path.join(root, 'commands', f), kind: 'command' });
    for (const f of entries(path.join(root, 'agents'), true)) if (f.endsWith('.md')) out.push({ file: path.join(root, 'agents', f), kind: 'agent' });
  }
  return out;
}
function entries(dir, recursive = false) {
  try { return fs.readdirSync(dir, { recursive, encoding: 'utf8' }); } catch { return []; }
}

// A regular file, not through a symlink trick into something huge: null when absent or unreadable; too large → a finding.
function readSmall(file, findings) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    if (st.size > MAX_BYTES) { findings.push({ file, rule: 'too-large', level: 'warn', message: `larger than ${MAX_BYTES / 1024} kB: not checked` }); return null; }
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}

// cleanupPeriodDays of one settings text; undefined when absent or unreadable (the parse error is its own finding).
function cleanupOf(text) {
  try { return /** @type {{ cleanupPeriodDays?: unknown }} */ (JSON.parse(text))?.cleanupPeriodDays; } catch { return undefined; }
}

// → { files, findings: [{ file, rule, level, message }], cleanup: { days, source, managed, finding }, skipped }
export function claudeConfigState(opt = {}) {
  const findings = [];
  const files = [];
  let days, source = null;
  for (const file of settingsFiles(opt)) {
    const text = readSmall(file, findings);
    if (text === null) continue;
    files.push(file);
    // cleanupPeriodDays counts once, for the file that wins; the other rules count per file.
    findings.push(...checkClaudeConfig(text, 'settings').filter((f) => f.rule !== 'cleanup-period').map((f) => ({ file, ...f })));
    const v = cleanupOf(text);
    if (v !== undefined) { days = v; source = file; }
  }
  const defs = definitionFiles(opt);
  for (const { file, kind } of defs.slice(0, MAX_FILES)) {
    const text = readSmall(file, findings);
    if (text === null) continue;
    files.push(file);
    findings.push(...checkClaudeConfig(text, kind).map((f) => ({ file, ...f })));
  }
  const cleanup = checkClaudeConfig(JSON.stringify(days === undefined ? {} : { cleanupPeriodDays: days }), 'settings').filter((f) => f.rule === 'cleanup-period');
  const managed = Boolean(source && managedFiles(opt.managed).includes(source));
  return { files: files.length, findings, cleanup: { days, source, managed, finding: cleanup[0] || null }, skipped: Math.max(0, defs.length - MAX_FILES) };
}

const FIX_URL = '/api/self-check/cleanup-period';

export function claudeConfigChecks({ admin = true, state = claudeConfigState() } = {}) {
  const c = state.cleanup;
  const fix = admin && c.finding && !c.managed ? { url: FIX_URL, label: 'Set to {d} days', w: { d: FIX_CLEANUP_DAYS } } : undefined;
  const cleanup = !c.finding ? { id: 'claude-cleanup', name: 'Claude transcripts', state: 'ok', text: 'kept {d} days', w: { d: c.days } }
    : c.days === undefined ? { id: 'claude-cleanup', name: 'Claude transcripts', state: 'warn', text: 'cleanupPeriodDays not set: Claude deletes transcripts after {d} days; rewind, fork and import need at least {m}', w: { d: CLAUDE_DEFAULT_CLEANUP_DAYS, m: MIN_CLEANUP_DAYS } }
      : { id: 'claude-cleanup', name: 'Claude transcripts', state: c.finding.level, text: 'deleted after {d} days; rewind, fork and import need at least {m}', w: { d: c.days, m: MIN_CLEANUP_DAYS } };
  if (fix) cleanup.action = fix;
  const f = state.findings;
  const level = f.some((x) => x.level === 'error') ? 'error' : f.length ? 'warn' : 'ok';
  const home = os.homedir();
  const short = (p) => (p.startsWith(`${home}/`) ? `~/${p.slice(home.length + 1)}` : p);
  const rules = level === 'ok' ? null : admin ? listed(f.map((x) => `${short(x.file)}: ${x.rule}`), MAX_LISTED) : '-';
  const bypass = level === 'ok'
    ? { id: 'claude-rules', name: 'Claude permission rules', state: 'ok', text: '{n} files checked, nothing pre-approves tools outside Steward', w: { n: state.files } }
    : { id: 'claude-rules', name: 'Claude permission rules', state: level, text: '{n} finding(s) that approve tools outside Steward: {l}', w: { n: f.length, l: rules } };
  return [cleanup, bypass];
}

// Lines for `steward config check` (always warnings: a weak installation still starts, but the admin sees it).
export function claudeConfigLines(c = claudeConfigState()) {
  const lines = [];
  if (c.cleanup.finding) lines.push(`warning: claude: ${c.cleanup.source || 'settings'}: ${c.cleanup.finding.message}`);
  for (const f of c.findings) lines.push(`warning: claude: ${f.file}: ${f.message}`);
  return lines;
}

// One-click fix (admin): cleanupPeriodDays in the settings file that decides it today, else the user settings.
// Refuses a symlink (writeAtomic would replace a linked dotfile by a copy) and the root-owned managed settings.
export function fixCleanupPeriod({ claudeDir = CLAUDE_DIR, workdir = WORKDIR, managed = MANAGED_SETTINGS, days = FIX_CLEANUP_DAYS } = {}) {
  const { cleanup } = claudeConfigState({ claudeDir, workdir, managed });
  const file = cleanup.source || path.join(claudeDir, 'settings.json');
  if (cleanup.managed) throw new Error('the managed settings decide this; only root can change them');
  /** @type {Record<string, unknown>} */
  let current = {};
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error(`${file} is a symlink; change it by hand`);
    current = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(e instanceof SyntaxError ? `${file} is not valid JSON; change it by hand` : e.message);
  }
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error(`${file} is not a JSON object; change it by hand`);
  if (typeof current.cleanupPeriodDays === 'number' && current.cleanupPeriodDays >= days) return { file, days: current.cleanupPeriodDays, changed: false };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeAtomic(file, `${JSON.stringify({ ...current, cleanupPeriodDays: days }, null, 2)}\n`);
  return { file, days, changed: true };
}
