// Guarded rotating snapshot of ~/.claude.json (MCP servers, project state, account): the CLI rewrites that file often,
// and a crash or a fresh onboarding can leave it empty or reduced to a few onboarding keys. A copy is only kept when the
// file is a real one (regular file, no symlink, at most 32 MB, a JSON object with at least one key worth keeping), so a bad
// version never pushes the good copies out. Copies live in <data>/back-ups/claude-json (0700/0600) and stay on this
// machine (the nightly backup only sends steward-*.tar.gz). The content is never logged: reasons are fixed codes.
// .credentials.json is never touched.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, event } from './db.js';
import { CLAUDE_JSON } from './paths.js';
import { writeAtomic } from './util.js';
import { config } from './config.js';

export const SNAPSHOT_DIR = path.join(DATA, 'back-ups', 'claude-json');
export const KEEP = config.retention.claude_json_copies; // the newest copies; next to those the last copy of each day, KEEP_DAYS days back
export const KEEP_DAYS = config.retention.claude_json_days;
export const MAX_BYTES = 32 * 1024 * 1024; // the file also holds the CLI's project history and grows with it (also lib/mcp-edit.js)
// A file without any of these is a fresh or broken one: nothing in it is worth a copy.
export const CORE_KEYS = ['projects', 'mcpServers', 'oauthAccount'];
// Only these states are repaired by putting a copy back. Too large, a link or unreadable is not a broken file: replacing it
// could throw away good data.
const RESTORABLE = new Set(['missing', 'not-json', 'not-object', 'onboarding-only']);
const INTERVAL_MS = 6 * 3600 * 1000;
const FIRST_MS = 60 * 1000;
const NAME = /^claude-json-(\d{8}-\d{6}-\d{3})\.json$/;

// Reads without following a symlink (O_NOFOLLOW) and checks on the open descriptor, so a swap between check and read
// cannot slip another file in. → { ok, reason, text, size } (reason: missing | symlink | not-file | too-large | not-json |
// not-object | onboarding-only | unreadable). text only when ok.
export function inspect(file = CLAUDE_JSON) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch (e) {
    return { ok: false, reason: e.code === 'ENOENT' ? 'missing' : e.code === 'ELOOP' ? 'symlink' : 'unreadable' };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: 'not-file' };
    if (st.size > MAX_BYTES) return { ok: false, reason: 'too-large', size: st.size };
    const text = fs.readFileSync(fd, 'utf8');
    let j;
    // The parse message can quote part of the file: only the code goes out.
    try { j = JSON.parse(text); } catch { return { ok: false, reason: 'not-json', size: st.size }; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: 'not-object', size: st.size };
    if (!CORE_KEYS.some((k) => Object.hasOwn(j, k))) return { ok: false, reason: 'onboarding-only', size: st.size };
    return { ok: true, reason: null, text, size: st.size };
  } catch { return { ok: false, reason: 'unreadable' }; } finally { fs.closeSync(fd); }
}

// Snapshots, newest first: [{ name, file, time, size }].
export function list(dir = SNAPSHOT_DIR) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => NAME.test(n)).sort().reverse().map((name) => {
    const file = path.join(dir, name);
    let st = null;
    try { st = fs.lstatSync(file); } catch { /* removed meanwhile */ }
    return st?.isFile() ? { name, file, time: st.mtimeMs, size: st.size } : null;
  }).filter(Boolean);
}

const stamp = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.(\d{3})Z$/, '-$1');
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');

// The content that counts is what is worth getting back: the core keys. Everything else (caches, "seen at" stamps, usage
// counters) changes all the time and is rebuilt by the CLI.
function essence(text) {
  const j = JSON.parse(text);
  return hash(JSON.stringify(CORE_KEYS.map((k) => j[k] ?? null)));
}
// The copies that may go: neither among the newest `keep`, nor the last one of a day within KEEP_DAYS.
function superseded(copies, keep, now) {
  const days = new Set();
  return copies.filter((c, i) => {
    const day = NAME.exec(c.name)[1].slice(0, 8);
    const lastOfDay = !days.has(day);
    days.add(day);
    return i >= keep && !(lastOfDay && day > stamp(now - KEEP_DAYS * 86_400_000).slice(0, 8));
  });
}

// One round: → { state: 'saved' | 'unchanged' | 'rejected', reason?, file? }. Never deletes a copy unless a new good one
// was written, so the good copies always survive a run of bad versions.
export function snapshot({ src = CLAUDE_JSON, dir = SNAPSHOT_DIR, keep = KEEP, now = Date.now() } = {}) {
  const r = inspect(src);
  if (!r.ok) return { state: 'rejected', reason: r.reason };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const newest = list(dir)[0];
  if (newest) {
    try { if (essence(fs.readFileSync(newest.file, 'utf8')) === essence(r.text)) return { state: 'unchanged', file: newest.file }; } catch { /* unreadable copy: write a new one */ }
  }
  let file = path.join(dir, `claude-json-${stamp(now)}.json`);
  if (fs.existsSync(file)) file = path.join(dir, `claude-json-${stamp(now + 1)}.json`);
  writeAtomic(file, r.text, { mode: 0o600 });
  for (const old of superseded(list(dir), keep, now)) fs.rmSync(old.file, { force: true });
  return { state: 'saved', file };
}

// The newest copy that still passes inspect() (a copy could have been damaged on disk).
export function lastGood(dir = SNAPSHOT_DIR) {
  for (const s of list(dir)) if (inspect(s.file).ok) return s;
  return null;
}

// Admin action "restore last good": only while the live file is bad (a good one may be newer than every copy). The bad
// file is kept as rejected-<stamp>.json (0600) next to the copies, then the last good copy is written in its place.
export function restore({ src = CLAUDE_JSON, dir = SNAPSHOT_DIR, now = Date.now() } = {}) {
  const cur = inspect(src);
  if (cur.ok) throw new Error('the current file is valid; nothing to restore');
  if (!RESTORABLE.has(cur.reason)) throw new Error(`the current file is not replaced (${cur.reason}); look at it by hand`);
  const good = lastGood(dir);
  if (!good) throw new Error('no good copy available');
  if (cur.reason !== 'missing') {
    const kept = path.join(dir, `rejected-${stamp(now)}.json`);
    try { fs.copyFileSync(src, kept, fs.constants.COPYFILE_EXCL); fs.chmodSync(kept, 0o600); } catch { /* keeping the bad file is a courtesy */ }
  }
  // Looked at once more just before the rename: a file that was repaired meanwhile is newer than the copy.
  const check = () => { if (inspect(src).ok) throw new Error('the current file is valid again; nothing to restore'); };
  writeAtomic(src, fs.readFileSync(good.file, 'utf8'), { mode: 0o600, check });
  return { restored: good.name };
}

// Status line: the live file and the newest good copy.
export function snapshotCheck({ admin = true, src = CLAUDE_JSON, dir = SNAPSHOT_DIR } = {}) {
  const name = 'Claude state (~/.claude.json)';
  const cur = inspect(src);
  const good = lastGood(dir);
  const w = { k: list(dir).length, t: good ? new Date(good.time).toISOString().slice(0, 16).replace('T', ' ') : '-' };
  if (cur.ok) return { id: 'claude-json', name, state: good ? 'ok' : 'warn', text: good ? 'valid; last copy {t} UTC, {k} kept' : 'valid; no copy yet (the first follows within a minute after the start)', w };
  if (cur.reason === 'too-large') return { id: 'claude-json', name, state: 'warn', text: 'larger than {m} MB: no more copies are made; last copy {t} UTC', w: { ...w, m: MAX_BYTES / 1024 / 1024 } };
  const check = { id: 'claude-json', name, state: 'error', text: good ? 'not usable ({r}); last good copy {t} UTC' : 'not usable ({r}); no good copy', w: { ...w, r: cur.reason } };
  if (admin && good && RESTORABLE.has(cur.reason)) check.action = { url: '/api/self-check/claude-json-restore', label: 'Restore last good copy', confirm: 'Replace ~/.claude.json by the last good copy?' };
  return check;
}

let lastReason = null;
function round() {
  try {
    const r = snapshot();
    // One event per change of reason, not every six hours.
    if (r.state === 'rejected' && r.reason !== lastReason) event('error', `~/.claude.json not copied: ${r.reason}`);
    lastReason = r.state === 'rejected' ? r.reason : null;
  } catch (e) { event('error', `Snapshot of ~/.claude.json failed: ${e.code || e.message}`); }
}

export function start() {
  setTimeout(round, FIRST_MS).unref();
  setInterval(round, INTERVAL_MS).unref();
}
