// The rows of a chat: reading them and writing lines (messages) into them.
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { fill as fillText } from '../text.js';
import { emit } from './events.js';
import { isUtf8 } from 'node:buffer';
import { parseOr } from '../util.js';

const DIFF_MAX_BYTES = 100 * 1024;
const TITLE_MAX_CHARS = 120;

export const clipTitle = (title) => String(title).slice(0, TITLE_MAX_CHARS);

export const conversationExists = (id) => !!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id);
export const titleOf = (id) => db.prepare('SELECT title FROM conversations WHERE id = ?').get(id)?.title || 'Steward';

// The newest line of a role in a chat as { id, text, model, effort }, or undefined.
export const lastMessageOf = (id, role) => db.prepare('SELECT id, time, text, model, effort FROM messages WHERE conversation = ? AND role = ? ORDER BY id DESC LIMIT 1').get(id, role);
export const lastAnswer = (id) => lastMessageOf(id, 'assistant')?.text || '';
// The newest assistant answer written AFTER `since` (ms), or ''. A work plan item only counts an answer from its own
// turn: a bundled item in a reused sub-chat must not inherit the RESULT line of the item before it.
export const lastAnswerSince = (id, since = 0) => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'assistant' AND time > ? ORDER BY id DESC LIMIT 1").get(id, Number(since) || 0)?.text || '';

// The details of a line (JSON column) as an object, or null.
export function detailsOf(row) {
  return parseOr(row?.details, null);
}

// A fresh Claude session for the chat (new session id, or none): the context and the task list start over.
export const resetSession = (id, session = null) => db.prepare('UPDATE conversations SET sdk_session = ?, context = 0, context_info = NULL, todos = NULL WHERE id = ?').run(session, id);

// For the diff view on Write: the current content of the file (small text files only; '' = new file).
export function previousContent(tool, input) {
  if (tool !== 'Write' || typeof input?.file_path !== 'string' || !path.isAbsolute(input.file_path)) return undefined;
  try {
    const st = fs.statSync(input.file_path);
    if (!st.isFile() || st.size > DIFF_MAX_BYTES) return undefined;
    const raw = fs.readFileSync(input.file_path);
    const text = raw.toString('utf8');
    return text.includes('\u0000') || !isUtf8(raw) ? undefined : text; // not UTF-8 cannot be written back (#811)
  } catch (e) { return e.code === 'ENOENT' ? '' : undefined; }
}

const CONTEXT_LINES = 10, CONTEXT_LINE_CHARS = 200;
const clipLine = (l) => (l.length > CONTEXT_LINE_CHARS ? l.slice(0, CONTEXT_LINE_CHARS) : l);

// For the diff view on Edit/MultiEdit: where old_string sits in the file ("start" = its first line number) and up to 10
// unchanged lines around it. The renderer only has stored data, never the file, so this must be recorded before the edit
// happens. One entry per edit (null where old_string is not found or the file is unreadable); a MultiEdit applies its
// edits one after the other, so each position is in the file as the earlier edits left it. Undefined = nothing to record.
export function editContext(tool, input) {
  const edits = tool === 'Edit' ? [input] : tool === 'MultiEdit' && Array.isArray(input?.edits) ? input.edits : null;
  if (!edits || typeof input?.file_path !== 'string' || !path.isAbsolute(input.file_path)) return undefined;
  let text;
  try {
    const st = fs.statSync(input.file_path);
    if (!st.isFile() || st.size > DIFF_MAX_BYTES) return undefined;
    text = fs.readFileSync(input.file_path, 'utf8');
  } catch { return undefined; }
  if (text.includes('\u0000')) return undefined;
  const out = edits.map((e) => {
    const old = typeof e?.old_string === 'string' ? e.old_string : '';
    const at = old ? text.indexOf(old) : -1;
    if (at < 0) return null;
    const lines = text.split('\n');
    const start = text.slice(0, at).split('\n').length; // 1-based line of the first changed line
    const last = start + old.split('\n').length - 1; // line holding the end of old_string
    // replaced: how often a replace_all hit, so that undoing it can tell other places with the new text apart (#675).
    const ctx = { ...(e.replace_all ? { replaced: text.split(old).length - 1 } : {}), start, before: lines.slice(Math.max(0, start - 1 - CONTEXT_LINES), start - 1).map(clipLine), after: lines.slice(last, last + CONTEXT_LINES).map(clipLine) };
    text = e.replace_all ? text.split(old).join(e.new_string ?? '') : text.slice(0, at) + (e.new_string ?? '') + text.slice(at + old.length);
    return ctx;
  });
  return tool === 'Edit' ? out[0] || undefined : out;
}

// A line with its text and details in the chat; `model` = { model, effort } of the answer (role 'assistant' only).
export function keep(conversation, role, text, details = null, model = null) {
  const time = Date.now();
  const r = db.prepare('INSERT INTO messages (conversation, time, role, text, details, model, effort) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(conversation, time, role, text, details ? JSON.stringify(details) : null, model?.model || null, model?.effort || null);
  db.prepare('UPDATE conversations SET updated = ? WHERE id = ?').run(time, conversation);
  const b = { id: Number(r.lastInsertRowid), role, text, details, time, ...(model?.model ? { model: model.model, effort: model.effort || null } : {}) };
  emit('message', { conversation, message: b });
  return b;
}

// A line as translation key + values: the database holds the text, details.translate = { s, w } is for the browser.
export const keepV = (conversation, role, v, details = null) => keep(conversation, role, fillText(v), { ...(details || {}), translate: v });
export const reportInConversation = (id, text, details = null) => keep(id, 'system', text, details);
