// Per-turn file checkpoints (#108). Before Claude changes a local file (Write/Edit/MultiEdit/NotebookEdit) the previous content is
// stored once per (chat, turn, path); rewinding the chat can then put those files back as they were before that turn.
// - Only files this chat changed are ever touched; a chat never restores a file it did not write.
// - Restoring is gated like a Write by Claude: plan level and machines on a 'read' rule are refused, and the user must
//   confirm. The path rules of the change panel (viewable roots, no secret files, no symlink swap) apply as well.
// - A file whose path or content looks like a secret gets no stored copy (masked row, never restorable).
// - Content-addressed blobs (sha256) in the database; the content is dropped after RETAIN_DAYS. The row then stays as expired
//   (one per file), so that a point before it is known to be incomplete instead of taking a later state for the first one.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, DATA, event } from './db.js';
import { config } from './config.js';
import { fill, tk } from './text.js';
import { secret, containsSecret } from './file.js';
import { utf8Of, writeAtomic } from './util.js';
import { restorable, readPlain, stillSame } from './changes.js';
import { keepV } from './agent/messages.js';
import { levelOf, rulesOf, fixedFor } from './agent/rules.js';
import { EDIT_TOOLS } from '../public/js/shared-values.js';

const LOCAL = config.self.name;
const TOOLS = new Set(EDIT_TOOLS);
const MAX_FILE = 1024 * 1024;
const RETAIN_DAYS = config.retention.checkpoint_days;
export const EXPIRED = 2; // value of `masked` for a row whose content was cleaned up; 1 = no copy was ever kept
const GC_EVERY_MS = 3600_000;

db.exec(`
CREATE TABLE IF NOT EXISTS ckpt_blobs (hash TEXT PRIMARY KEY, content TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ckpt_files (
  id INTEGER PRIMARY KEY, conversation TEXT NOT NULL, turn INTEGER NOT NULL, time INTEGER NOT NULL,
  machine TEXT NOT NULL, path TEXT NOT NULL, hash TEXT, absent INTEGER NOT NULL DEFAULT 0, masked INTEGER NOT NULL DEFAULT 0,
  UNIQUE (conversation, turn, path));
CREATE INDEX IF NOT EXISTS ckpt_files_conv ON ckpt_files (conversation, turn);
`);
// after = hash of the file as Claude's last write of that turn left it, to see changes made by hand since (#774).
if (!db.prepare("SELECT 1 FROM pragma_table_info('ckpt_files') WHERE name = 'after'").get()) db.exec('ALTER TABLE ckpt_files ADD COLUMN after TEXT');

const pathOf = (input) => {
  const p = input?.file_path ?? input?.notebook_path;
  return typeof p === 'string' ? p : null;
};
const digest = (s) => crypto.createHash('sha256').update(s).digest('hex');
// The turn a write belongs to = the newest user message of the chat (the point you rewind to).
const turnOf = (conversation) => db.prepare("SELECT MAX(id) n FROM messages WHERE conversation = ? AND role = 'user'").get(conversation).n ?? 0;

// What to store of the file now: { text } (stored), { absent } (does not exist yet) or { masked } (no copy may be kept).
function snapshot(p) {
  if (secret(p)) return { masked: true };
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return e.code === 'ENOENT' ? { absent: true } : { masked: true }; }
  if (!st.isFile() || st.size > MAX_FILE) return { masked: true }; // symlink, directory or too large
  try {
    const text = utf8Of(fs.readFileSync(p)); // not UTF-8: no copy, a restore would damage it (#811)
    return text.includes('\u0000') || containsSecret(text) ? { masked: true } : { text };
  } catch { return { masked: true }; }
}

// Called right before the action line is kept (the tool has not run yet). Never throws: a checkpoint must not break the chat.
export function capture(conversation, tool, input, machine, callId = null) {
  try {
    if (!TOOLS.has(tool) || machine !== LOCAL) return false;
    const p = pathOf(input);
    if (!p || !path.isAbsolute(p)) return false;
    const turn = turnOf(conversation);
    if (callId) expect(callId, conversation, turn, p);
    if (db.prepare('SELECT 1 FROM ckpt_files WHERE conversation = ? AND turn = ? AND path = ?').get(conversation, turn, p)) return false;
    const snap = snapshot(p);
    const hash = snap.text === undefined ? null : digest(snap.text);
    if (hash) db.prepare('INSERT OR IGNORE INTO ckpt_blobs (hash, content) VALUES (?, ?)').run(hash, snap.text);
    db.prepare('INSERT INTO ckpt_files (conversation, turn, time, machine, path, hash, absent, masked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(conversation, turn, Date.now(), machine, p, hash, snap.absent ? 1 : 0, snap.masked ? 1 : 0);
    maybeGc();
    return true;
  } catch (e) { try { event('error', `checkpoint ${conversation}: ${e.message}`); } catch { /* ignore */ } return false; }
}

// Writes under way: tool call id → the row that gets the state after it.
const writing = new Map();
const MAX_WRITING = 500;
function expect(callId, conversation, turn, p) {
  writing.set(callId, { conversation, turn, path: p });
  if (writing.size > MAX_WRITING) writing.delete(writing.keys().next().value);
}
// The result of a tool call is in: remember what the file looks like now. Never throws.
export function written(callId, failed = false) {
  const w = writing.get(callId);
  if (!w) return;
  writing.delete(callId);
  if (failed) return;
  try {
    const snap = snapshot(w.path); // { masked } for a secret: then nothing is remembered about its content
    db.prepare('UPDATE ckpt_files SET after = ? WHERE conversation = ? AND turn = ? AND path = ?')
      .run(snap.text === undefined ? null : digest(snap.text), w.conversation, w.turn, w.path);
  } catch (e) { try { event('error', `checkpoint ${w.conversation}: ${e.message}`); } catch { /* ignore */ } }
}
// Is the file (now = its text, null = gone) something else than Claude's last write in this chat left? Not known: no.
function changedSince(conversation, p, now) {
  const last = db.prepare('SELECT after FROM ckpt_files WHERE conversation = ? AND path = ? ORDER BY turn DESC, id DESC LIMIT 1').get(conversation, p)?.after;
  return Boolean(last) && (now === null || digest(now) !== last);
}

let lastGc = 0;
function maybeGc() {
  if (Date.now() - lastGc < GC_EVERY_MS) return;
  lastGc = Date.now();
  gc();
}
export function gc(retainDays = RETAIN_DAYS) {
  const cut = Date.now() - retainDays * 86400_000;
  db.prepare('DELETE FROM ckpt_files WHERE conversation NOT IN (SELECT id FROM conversations)').run();
  db.prepare('UPDATE ckpt_files SET hash = NULL, masked = ? WHERE time < ? AND hash IS NOT NULL').run(EXPIRED, cut);
  // Of the expired rows of a file only the last one says something: every point up to there has lost its state.
  db.prepare(`DELETE FROM ckpt_files WHERE masked = ? AND EXISTS (SELECT 1 FROM ckpt_files n
    WHERE n.conversation = ckpt_files.conversation AND n.path = ckpt_files.path AND n.masked = ckpt_files.masked AND n.turn > ckpt_files.turn)`).run(EXPIRED);
  db.prepare('DELETE FROM ckpt_blobs WHERE hash NOT IN (SELECT hash FROM ckpt_files WHERE hash IS NOT NULL)').run();
}

// The earliest stored state per path from turn `from` on (= the state before that turn) up to (excluding) `until`.
export function earliest(conversation, from, until = Number.MAX_SAFE_INTEGER) {
  const rows = db.prepare('SELECT * FROM ckpt_files WHERE conversation = ? AND turn >= ? AND turn < ? ORDER BY turn, id').all(conversation, from, until);
  const per = new Map();
  for (const r of rows) if (!per.has(r.path)) per.set(r.path, r);
  return [...per.values()];
}
export const blob = (hash) => db.prepare('SELECT content FROM ckpt_blobs WHERE hash = ?').get(hash)?.content ?? null;

// May a restore of this file go ahead? Same gate as a Write by Claude, minus the dialog (the confirmation is the user's).
export function gate(conversation, machine) {
  const level = levelOf(conversation);
  if (!level) return 'Unknown chat.';
  if (machine !== LOCAL) return 'Restoring only works for files on this machine.';
  if (level === 'plan') return 'Plan mode: nothing may be changed.';
  if (rulesOf(conversation)[machine] === 'read' && !fixedFor(conversation).includes(machine)) return `Machine ${machine} is read-only for this chat.`;
  return null;
}

// → { info, real, now }: info is what the browser sees; real/now (resolved path, current content) only when allowed.
function judge(conversation, r) {
  const info = { path: r.path, machine: r.machine, masked: !!r.masked, action: r.absent ? 'delete' : 'restore', allowed: false, unchanged: false, reason: '' };
  const refuse = (reason, extra = {}) => ({ info: { ...info, reason, ...extra } });
  if (r.masked === EXPIRED) return refuse(fill(tk('The copy from this point was cleaned up after {n} days.', { n: RETAIN_DAYS })), { masked: false, expired: true });
  if (r.masked) return refuse('No copy was kept (secret or unreadable file).');
  const denied = gate(conversation, r.machine);
  if (denied) return refuse(denied);
  try {
    const real = restorable(r.path);
    const now = readPlain(real);
    const same = r.absent ? now === null : now?.text === blob(r.hash);
    if (same) return refuse('Already as before.', { unchanged: true });
    return { info: { ...info, allowed: true, changed: changedSince(conversation, r.path, now ? now.text : null) }, real, now };
  } catch (e) { return refuse(e.message); }
}

// Message numbers run across all chats: a number of another chat must not select "everything of this chat from there" (#705).
function ownMessage(conversation, bid) {
  if (!db.prepare('SELECT 1 FROM messages WHERE id = ? AND conversation = ?').get(Number(bid), conversation)) {
    throw Object.assign(new Error('This message does not belong to this chat.'), { status: 404 });
  }
}

// What a rewind to before user message `bid` would do to the files; nothing is touched.
export function plan(conversation, bid) {
  ownMessage(conversation, bid);
  return earliest(conversation, Number(bid)).map((r) => judge(conversation, r).info);
}

// One file back: the current content is saved first (outside the backups folder), the swap check guards a race.
function restoreOne(conversation, r, real, now, by) {
  let copy = null;
  if (now) {
    const map = path.join(DATA, 'restore');
    fs.mkdirSync(map, { recursive: true, mode: 0o700 });
    copy = path.join(map, `${new Date().toISOString().replace(/[:.]/g, '-')}-ckpt-${path.basename(real)}`);
    fs.writeFileSync(copy, now.text, { mode: 0o600 });
  }
  if (!stillSame(real, now)) throw new Error('The file changed while restoring.');
  if (r.absent) fs.unlinkSync(real); else writeAtomic(real, blob(r.hash), { mode: now ? now.mode : 0o644 });
  keepV(conversation, 'system', r.absent
    ? tk('↩ Checkpoint: {p} deleted (Claude had created it). Copy: {k}', { p: real, k: copy || '-' })
    : tk('↩ Checkpoint: {p} is back as before this turn. Copy of the later content: {k}', { p: real, k: copy || '-' }), { checkpoint: { path: real, copy } });
  event('change', `Checkpoint restore ${real} (chat ${conversation})${by ? ` by ${by}` : ''}`, { filePath: real, copy, ...(by ? { user: by } : {}) });
  return copy;
}

// Puts the files back. confirm must be true (the user's explicit yes). → { restored, skipped }
export function restoreFiles(conversation, bid, { confirm = false, by = null } = {}) {
  if (confirm !== true) throw new Error('Restoring files needs a confirmation.');
  ownMessage(conversation, bid);
  const restored = [], skipped = [];
  for (const r of earliest(conversation, Number(bid))) {
    const { info, real, now } = judge(conversation, r);
    if (!info.allowed) { skipped.push(info); continue; }
    try { restored.push({ ...info, copy: restoreOne(conversation, r, real, now, by) }); } catch (e) { skipped.push({ ...info, allowed: false, reason: e.message }); }
  }
  return { restored, skipped };
}

// After a rewind the points from `bid` on no longer exist.
export function forget(conversation, bid) {
  db.prepare('DELETE FROM ckpt_files WHERE conversation = ? AND turn >= ?').run(conversation, Number(bid));
}
