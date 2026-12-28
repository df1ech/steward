// panel "Wat is er veranderd" per chat.
// - Write actions from the stored 'action' lines of a chat and all its subchats (forks, work plan items), without
//   read-only actions; duplicates (same tool_use_id, e.g. a subagent action in the main chat and in the fork) once.
// - Edit/Write/MultiEdit on a file of this machine (self.name) can be undone: Write with its stored previous content,
//   Edit by reversing the change (new_string → old_string). Before restoring, the current content goes to
//   DATA/restore/ and the restore appears in the chat, in the events and in the change log (paths.helpers.change_log).
// - Calls of the change-log commands (change_log.commands) with their undo text; Undo only puts text into the input
//   field (browser).
import fs from 'node:fs';
import path from 'node:path';
import { execPrivileged } from './privileged.js';
import { db, DATA, event } from './db.js';
import { onlyRead, shellCommand } from './target.js';
import { tk } from './text.js';
import { config } from './config.js';
import { viewable, secret } from './file.js';
import { escapeRe, parseOr, utf8Of, writeAtomic } from './util.js';
import { EDIT_TOOLS } from '../public/js/shared-values.js';

const LOCAL = config.self.name;
const BACK_TOOLS = new Set(EDIT_TOOLS.filter((x) => x !== 'NotebookEdit')); // a cell of a notebook cannot be put back as text
// No change to a system, even though they are not 'read-only' in the sense of doel.js.
export const NO_CHANGE = new Set(['Agent', 'Task', 'WebFetch', 'AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode', 'Skill', 'TaskOutput',
  'TaskGet', 'TaskList', 'TaskStop', 'BashOutput', 'KillShell', 'ScheduleWakeup', 'SendMessage', 'ListAgents', 'ReportFindings',
  'McpTaskCheck', 'CronList', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'EnterWorktree', 'ExitWorktree']);
const MAX_FILE = 1024 * 1024;
const CHANGE_LOG = config.paths.helpers.change_log;

let h = { keepV: null };
export function init(hooks) { h = { ...h, ...hooks }; }

// The chat and all subchats below it (parent chain), main chat first.
function family(id) {
  const out = [], seen = new Set(), row = [id];
  const kind = db.prepare('SELECT id FROM conversations WHERE parent = ? ORDER BY created');
  while (row.length && out.length < 500) {
    const g = row.shift();
    if (seen.has(g)) continue;
    seen.add(g); out.push(g);
    for (const k of kind.all(g)) row.push(k.id);
  }
  return out;
}

const parse = (s) => parseOr(s, null);
const filePath = (inv) => (typeof inv?.file_path === 'string' ? inv.file_path : typeof inv?.notebook_path === 'string' ? inv.notebook_path : null);

// Shell words from position i up to the end of the command (; && || | or newline outside quotes).
function words(s, i) {
  const out = []; let w = null;
  const done = () => { if (w !== null) out.push(w); w = null; };
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return null; w = (w ?? '') + s.slice(i + 1, e); i = e; continue; }
    if (c === '"') {
      let j = i + 1, t = '';
      for (; j < s.length && s[j] !== '"'; j++) { if (s[j] === '\\' && j + 1 < s.length && '"\\$`\n'.includes(s[j + 1])) { if (s[j + 1] !== '\n') t += s[j + 1]; j++; } else t += s[j]; }
      if (j >= s.length) return null;
      w = (w ?? '') + t; i = j; continue;
    }
    if (c === '\\' && i + 1 < s.length) { if (s[i + 1] !== '\n') w = (w ?? '') + s[i + 1]; i++; continue; }
    if (c === '\n' || c === ';' || c === '&' || c === '|' || c === ')') { done(); break; }
    // Redirection (2>&1, > /dev/null): end of the arguments; an attached fd number does not belong to it.
    if (c === '>' || c === '<') { if (w !== null && /^\d+$/.test(w)) w = null; done(); break; }
    if (c === ' ' || c === '\t') { done(); continue; }
    w = (w ?? '') + c;
  }
  done();
  return out;
}

// After a separator only blanks without a line break: a call after blank lines then starts at the last \n, with the
// same end and name. With \s* every \n of a long run of them was tried as a start (quadratic).
const LOG_NAMES = config.change_log.commands.map(escapeRe).join('|');
// nosemgrep: regex_dos — alternation of configured command names (letters, digits, - and _ only, escaped)
export const LOG_CALL = LOG_NAMES ? new RegExp(`(?:^|[;&|\\n(\`][^\\S\\n]*|\\bsudo\\s+)(?:/usr/local/s?bin/)?(${LOG_NAMES})[ \\t]+`, 'g') : /(?!)/g;
// <command> [options] "system" "what" "undo" in a Bash command; leading options are skipped, -n (dry run) is not a change.
export function logCalls(cmd) {
  const out = [];
  const re = new RegExp(LOG_CALL);
  let m;
  while ((m = re.exec(String(cmd || '')))) {
    const w = words(cmd, m.index + m[0].length);
    if (!w) continue;
    const options = [];
    while (w.length && /^-/.test(w[0])) { const o = w.shift(); if (o === '--') break; options.push(o); }
    if (w.length !== 3 || options.includes('-n')) continue;
    out.push({ command: m[1], system: w[0], what: w[1], undone: w[2] });
  }
  return out;
}

// What can be undone? Only Edit/Write/MultiEdit on an absolute local path; Write only with a stored 'voorheen'.
function backCan(d) {
  if (!BACK_TOOLS.has(d.tool) || d.machine !== LOCAL) return null;
  const p = filePath(d.input);
  if (!p || !path.isAbsolute(p)) return null;
  if (d.tool === 'Write') return typeof d.formerly === 'string' ? (d.formerly === '' ? 'verwijder' : 'inhoud') : null;
  if (d.tool === 'Edit') return typeof d.input.new_string === 'string' && typeof d.input.old_string === 'string' && d.input.new_string !== '' ? 'omkeren' : null;
  if (d.tool === 'MultiEdit') return Array.isArray(d.input.edits) && d.input.edits.length && d.input.edits.every((e) => typeof e?.new_string === 'string' && e.new_string !== '' && typeof e?.old_string === 'string') ? 'omkeren' : null;
  return null;
}

// List for the panel. telling = only the count (button at the top of the chat).
export function list(id, { count = false } = {}) {
  if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id)) throw new Error('Chat not found.');
  const chats = family(id);
  const titles = new Map();
  const tq = db.prepare('SELECT title, parent, plan_point, switches FROM conversations WHERE id = ?');
  for (const c of chats) {
    const g = tq.get(c); const f = parse(g?.switches)?.fork;
    titles.set(c, { title: g?.title || c, kind: c === id ? 'deze' : f ? 'fork' : g?.plan_point != null ? 'workplan' : 'sub', point: g?.plan_point ?? null });
  }
  const q = db.prepare("SELECT id, conversation, time, text, details FROM messages WHERE conversation = ? AND role = 'action' ORDER BY id");
  // Duplicate (same tool_use_id): the line without 'sub' wins (fork subchat above the subagent line in the main chat).
  const rows = [], per = new Map();
  for (const c of chats) {
    for (const b of q.all(c)) {
      const d = parse(b.details);
      if (!d?.tool || onlyRead(d.tool, d.input || {}) || NO_CHANGE.has(d.tool)) continue;
      const r = { c, b, d };
      if (d.tool_use_id) {
        const i = per.get(d.tool_use_id);
        if (i !== undefined) { if (rows[i].d.sub && !d.sub) rows[i] = r; continue; }
        per.set(d.tool_use_id, rows.length);
      }
      rows.push(r);
    }
  }
  if (count) return { count: rows.length };
  rows.sort((x, y) => (y.b.time - x.b.time) || (y.b.id - x.b.id)); // newest first, across all subchats
  const actions = [], logs = [];
  for (const { c, b, d } of rows) {
    const l = logCalls(shellCommand(d.tool, d.input));
    const chat = titles.get(c);
    actions.push({
      id: b.id, conversation: c, chat: chat.title, kind: chat.kind, point: chat.point, time: b.time, tool: d.tool, machine: d.machine || '?',
      text: b.text, translate: d.translate || null, filePath: filePath(d.input), back: backCan(d), restored: d.restored || null, log: l.length > 0,
    });
    for (const x of l) logs.push({ id: b.id, conversation: c, chat: chat.title, kind: chat.kind, time: b.time, machine: d.machine || '?', ...x });
  }
  return { count: actions.length, chats: chats.length, actions, logs };
}

function loadAction(bid, id) {
  if (!id) throw new Error('The chat is required.');
  const b = db.prepare("SELECT id, conversation, time, details FROM messages WHERE id = ? AND role = 'action'").get(bid);
  if (!b) throw new Error('Action not found.');
  if (!family(id).includes(b.conversation)) throw new Error('This action does not belong to this chat.');
  const d = parse(b.details);
  if (!d?.tool) throw new Error('Action not found.');
  return { b, d };
}

// For the diff in the panel: what the action changed (Write: before → new; Edit: old → new piece).
export function content(bid, id) {
  const { d } = loadAction(bid, id);
  const p = filePath(d.input);
  if (d.tool === 'Write') return { filePath: p, before: typeof d.formerly === 'string' ? d.formerly : null, after: String(d.input?.content ?? '') };
  if (d.tool === 'Edit') return { filePath: p, before: String(d.input?.old_string ?? ''), after: String(d.input?.new_string ?? ''), piece: true };
  if (d.tool === 'MultiEdit' && Array.isArray(d.input?.edits)) return { filePath: p, before: d.input.edits.map((e) => e.old_string).join('\n⋯\n'), after: d.input.edits.map((e) => e.new_string).join('\n⋯\n'), piece: true };
  throw new Error('No content for this action.');
}

const count = (s, part) => { let n = 0, i = 0; while ((i = s.indexOf(part, i)) >= 0) { n++; i += part.length; } return n; };
// replaced = how often the replace_all hit when it ran (undefined: not recorded, the caller then asks to confirm).
function reverse(text, old, fresh, all, replaced) {
  const n = count(text, fresh);
  if (!n) throw new Error('The file has changed since: the new text of this Edit is no longer in it.');
  if (all && replaced !== undefined && n !== replaced) {
    throw new Error('The new text of this Edit (all occurrences) is now in the file more or less often than it was put there; restoring is ambiguous. Rewind to this turn to get the whole file back.');
  }
  if (all) return text.split(fresh).join(old);
  if (n > 1) throw new Error('The new text of this Edit occurs more than once in the file; restoring is ambiguous.');
  const i = text.indexOf(fresh);
  return text.slice(0, i) + old + text.slice(i + fresh.length);
}

// Restoring may only touch files in the configured folders (the same roots as the file viewer), never a secret file.
// The folder is resolved first, so a symlinked folder or '..' cannot lead outside.
export function restorable(p) {
  if (!path.isAbsolute(p)) throw new Error('Only absolute paths can be restored.');
  let dir;
  try { dir = fs.realpathSync(path.dirname(p)); } catch { throw new Error('The folder of this file no longer exists.'); }
  const real = path.join(dir, path.basename(p));
  if (!viewable(real) || secret(real)) throw new Error('This file is outside the folders where restoring is allowed.');
  return real;
}

// Reads the file without following a symlink at the end; null = does not exist. The fd identifies the file for the later swap check.
export function readPlain(p) {
  let fd;
  try { fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch (e) {
    if (e.code === 'ENOENT') return null;
    if (e.code === 'ELOOP') throw new Error('Not a regular file (symlink or directory); cannot restore.');
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('Not a regular file (symlink or directory); cannot restore.');
    if (st.size > MAX_FILE) throw new Error('File too large to restore (max 1 MB).');
    return { text: utf8Of(fs.readFileSync(fd)), dev: st.dev, ino: st.ino, mode: st.mode & 0o777 };
  } finally { fs.closeSync(fd); }
}

// The target must still be the file we read (not swapped for a symlink or another file in between).
export function stillSame(p, was) {
  let st = null;
  try { st = fs.lstatSync(p); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!was) return st === null;
  return Boolean(st?.isFile() && st.dev === was.dev && st.ino === was.ino);
}


// Restore. proef = only say what would happen (and whether the file changed since).
// Write whose file is now different from what Claude wrote: only with forceer.
export function restore(bid, { conversation = null, test = false, force = false, by = null } = {}) {
  const { b, d } = loadAction(bid, conversation);
  const kind = backCan(d);
  if (!kind) throw new Error(d.machine !== LOCAL ? 'Restoring only works for files on this machine.' : 'This action cannot be restored.');
  const p = restorable(filePath(d.input) || '');
  const was = readPlain(p);
  const now = was ? was.text : null;
  let fresh, changed = false, unsure = false;
  if (d.tool === 'Write') {
    changed = now !== String(d.input.content ?? '');
    fresh = kind === 'verwijder' ? null : d.formerly;
  } else {
    if (now === null) throw new Error('The file no longer exists.');
    const edits = d.tool === 'Edit' ? [d.input] : d.input.edits;
    const context = d.tool === 'Edit' ? [d.context] : d.context; // one entry per edit; an Edit stores its one directly
    fresh = now;
    for (let i = edits.length - 1; i >= 0; i--) {
      const e = edits[i], replaced = context?.[i]?.replaced;
      if (e.replace_all && replaced === undefined) unsure = true;
      fresh = reverse(fresh, e.old_string, e.new_string, !!e.replace_all, replaced);
    }
  }
  const plan = { filePath: p, kind, exists: now !== null, changed, unsure };
  if (test) return plan;
  if (unsure && !force) throw Object.assign(new Error('How often this text was replaced is not known. Confirm again to restore anyway.'), { changed: true });
  if (changed && !force) throw Object.assign(new Error('The file has changed since. Confirm again to restore anyway.'), { changed: true });
  // Save the current content first (not in the backups folder: that folder goes to the backup target).
  let copy = null;
  if (now !== null) {
    const map = path.join(DATA, fs.existsSync(path.join(DATA, 'terugzetten')) ? 'terugzetten' : 'restore');
    fs.mkdirSync(map, { recursive: true, mode: 0o700 });
    copy = path.join(map, `${new Date().toISOString().replace(/[:.]/g, '-')}-${bid}-${path.basename(p)}`);
    fs.writeFileSync(copy, now, { mode: 0o600 });
  }
  if (!stillSame(p, was)) throw new Error('The file changed while restoring. Try again.');
  if (fresh === null) { if (now !== null) fs.unlinkSync(p); } else writeAtomic(p, fresh, { mode: was ? was.mode : 0o644 });
  const time = Date.now();
  db.prepare("UPDATE messages SET details = json_set(details, '$.restored', json(?)) WHERE id = ?").run(JSON.stringify({ time, copy }), bid);
  const chat = conversation || b.conversation;
  const v = fresh === null
    ? tk('↩ Restored: {p} deleted (Claude had created it). Copy of the content: {k}', { p, k: copy || '-' })
    : tk('↩ Restored: {p} is back as before the {t}. Copy of the later content: {k}', { p, t: d.tool, k: copy || '-' });
  try { h.keepV?.(chat, 'system', v, { restored: { action: bid, filePath: p, copy } }); } catch { /* chat gone */ }
  event('change', `Restore ${p} (action ${bid}, chat ${b.conversation})${by ? ` by ${by}` : ''}`, { action: bid, filePath: p, copy, ...(by ? { user: by } : {}) });
  if (fs.existsSync(CHANGE_LOG)) try {
    const c = execPrivileged(CHANGE_LOG, ['Steward', `Restore ${p} to the state before ${d.tool} (panel What has changed, chat ${b.conversation}, action ${bid})${by ? ` [web user: ${by}]` : ''}`,
      copy ? `content from before the restore: ${copy}` : 'file did not exist'], { timeout: 10000 }, (e) => { if (e) event('error', `change log after restore: ${e.message}`); });
    c.stdin?.on('error', () => {});
  } catch (e) { event('error', `change log after restore: ${e.message}`); }
  return { ...plan, ok: true, copy };
}
