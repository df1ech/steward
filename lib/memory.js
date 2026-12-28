// View and edit Claude's memory: the notes in the memory folder (MEMORY_DIR in lib/paths.js).
// Before every change the old version goes to <data>/back-ups/memory (the newest KEEP_OLD per note). Secrets do not belong in
// memory: a note in which something looks like a secret is shown masked and read-only by the page, and saving with
// a secret in it is refused. The nightly backups of the home folder take it along.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { event, DATA } from './db.js';
import { secret, mask, containsSecret } from './file.js';
import { MEMORY_DIR } from './paths.js';
import { adminOnly } from './roles.js';
import { utf8Of, writeAtomic } from './util.js';
import { httpError, sendError } from './http-error.js';

export const MAP = MEMORY_DIR;
const BACKUP = path.join(DATA, 'back-ups', 'memory');
const MAX = 200 * 1024;
const KEEP_OLD = config.retention.memory_versions;

function filePath(name) {
  name = String(name || '');
  if (!/^[\w][\w.-]{0,100}\.md$/.test(name)) throw httpError('Invalid name: only letters, digits, - _ . and ending in .md.', 400);
  const p = path.join(MAP, name);
  if (secret(p)) throw httpError('This name looks like a file with secrets; choose another one.', 400);
  return p;
}

// The state of a note on disk without following links: null when it does not exist. A symbolic link (also a dangling
// one, whose realpath would only say ENOENT and look like "new") and anything that is not a regular file is refused;
// the real path must lie inside the folder and not look like a secrets file.
function inspect(p) {
  let st;
  try { st = fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw httpError('This note cannot be read.', 400); }
  if (st.isSymbolicLink()) throw httpError('This note is a symbolic link; links are not followed.', 400);
  if (!st.isFile()) throw httpError('This note is not a regular file.', 400);
  let real;
  try { real = fs.realpathSync(p); } catch { throw httpError('This note cannot be read.', 400); }
  if (path.dirname(real) !== fs.realpathSync(MAP) || secret(real)) throw httpError('This note lies outside the memory folder.', 400);
  return st;
}
const tooLarge = () => httpError('Too large (at most 200 kB).', 400);

function head(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  // Line by line: a ^\s* pattern with the m flag is quadratic on a long run of blank lines (#691).
  const field = (k) => {
    for (const line of (m?.[1] || '').split('\n')) {
      const s = line.trim();
      if (s.startsWith(`${k}:`)) return s.slice(k.length + 1).trim().replace(/^"|"$/g, '');
    }
    return '';
  };
  return { title: mask(field('description')), kind: mask(field('type')) }; // the list shows them, also of a note that is masked itself
}

export function list() {
  let names = [];
  try { names = fs.readdirSync(MAP).filter((n) => n.endsWith('.md')); } catch { return []; }
  const notes = [];
  for (const name of names) {
    try { // one bad entry (link, folder, unreadable, too large) never takes the rest of the list down
      if (!/^[\w][\w.-]{0,100}\.md$/.test(name)) continue;
      const p = filePath(name);
      const st = inspect(p);
      if (!st) continue;
      const text = st.size > MAX ? '' : fs.readFileSync(p, 'utf8');
      notes.push({ name, ...head(text), size: st.size, changed: st.mtimeMs, index: name === 'MEMORY.md' });
    } catch { /* skipped */ }
  }
  return notes.sort((a, b) => (Number(b.index) - Number(a.index)) || a.name.localeCompare(b.name));
}

export function read(name) {
  const p = filePath(name);
  const st = inspect(p);
  if (!st) throw httpError('This note does not exist.', 404);
  if (st.size > MAX) throw tooLarge();
  const text = utf8Of(fs.readFileSync(p));
  const masked = containsSecret(text);
  return { name, text: masked ? mask(text) : text, masked, changed: st.mtimeMs };
}

function keepOld(p, name) {
  if (!fs.existsSync(p)) return;
  fs.mkdirSync(BACKUP, { recursive: true, mode: 0o700 });
  fs.copyFileSync(p, path.join(BACKUP, `${name}.${new Date().toISOString().replace(/[:.]/g, '-')}`));
  const stamped = /^\d{4}-[\dT-]+Z$/; // of this note only: "a.md.<stamp>", not "a.md.b.md.<stamp>"
  const old = fs.readdirSync(BACKUP).filter((n) => n.startsWith(`${name}.`) && stamped.test(n.slice(name.length + 1))).sort();
  for (const n of old.slice(0, -KEEP_OLD)) fs.rmSync(path.join(BACKUP, n), { force: true });
}

// gewijzigd = the time of the version the page showed (null for a new note): that way you do not silently
// overwrite what Claude wrote in the meantime.
export function write(name, text, changed, who) {
  const p = filePath(name);
  text = String(text ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) throw httpError('An empty note cannot be saved; delete it instead.', 400);
  if (Buffer.byteLength(text) > MAX) throw tooLarge();
  if (containsSecret(text)) throw httpError('It contains something that looks like a secret (password, token, key). Secrets do not belong in the memory; remove it.', 400);
  const old = inspect(p); // refuses a link (also a dangling one) before anything is written
  const exists = old !== null;
  if (changed == null && exists) throw httpError('A note with that name already exists.', 409);
  if (changed != null) {
    if (!exists) throw httpError('This note no longer exists.', 409);
    if (old.size > MAX) throw tooLarge();
    if (!(Math.abs(old.mtimeMs - Number(changed)) <= 1)) throw httpError('Changed in the meantime (by Claude?). Reload the note and make your change again.', 409);
    if (containsSecret(utf8Of(fs.readFileSync(p)))) throw httpError('This note is shown masked and cannot be edited here.', 403);
  }
  const mode = exists ? old.mode & 0o777 : 0o644;
  keepOld(p, name);
  // Again right before the rename: Claude may write while the copy is made and the new file is synced (#810).
  const same = () => {
    if (inspect(p)?.mtimeMs !== old?.mtimeMs) throw httpError('Changed in the meantime (by Claude?). Reload the note and make your change again.', 409);
  };
  writeAtomic(p, text, { mode, check: same });
  event('memory', `${who} ${exists ? 'changed' : 'created'} memory note ${name}`);
  return { name, changed: fs.statSync(p).mtimeMs };
}

export function remove(name, who) {
  const p = filePath(name);
  if (name === 'MEMORY.md') throw httpError('The index (MEMORY.md) cannot be removed.', 400);
  let st;
  try { st = fs.lstatSync(p); } catch { throw httpError('This note does not exist.', 404); }
  if (!st.isSymbolicLink()) { inspect(p); keepOld(p, name); } // a stray link can be removed, but its target is never copied into the backup
  fs.unlinkSync(p);
  event('memory', `${who} deleted memory note ${name} (copy in ${BACKUP})`);
}

export function routes(app, required) {
  const admin = adminOnly(required);
  // A file error (EACCES, ENOSPC) has a text as code and a message with the full path: the page gets neither.
  const error = (reply, e) => {
    if (e.statusCode) return sendError(reply, e);
    event('error', `Memory note: ${e.message}`);
    return sendError(reply, httpError('This note cannot be read or written.', 500));
  };
  app.get('/api/memory', async (req, reply) => required(req, reply) ? ({ map: MAP, notes: list() }) : reply);
  app.get('/api/memory/:name', async (req, reply) => {
    if (!required(req, reply)) return;
    try { return read(req.params.name); } catch (e) { return error(reply, e); }
  });
  app.put('/api/memory/:name', async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    try { return write(req.params.name, req.body?.text, req.body?.changed ?? null, s.name); } catch (e) { return error(reply, e); }
  });
  app.delete('/api/memory/:name', async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    try { remove(req.params.name, s.name); return { ok: true }; } catch (e) { return error(reply, e); }
  });
}
