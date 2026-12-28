// Versioned writes of text files that change Claude's behaviour (MCP config, commands, skills, agents, CLAUDE.md).
// Every write keeps the previous content as a version (mode 0600: ~/.claude.json holds MCP env values), refuses a
// write when the file changed since the caller read it (the CLI rewrites ~/.claude.json on its own), and only writes
// inside a given root: no '..' segments, no relative or foreign absolute paths, and no symlink at the target or in the
// folders between root and target, so a link planted by a chat cannot steer a write elsewhere.
// Deliberately separate from the write() of lib/memory.js and lib/workplans.js, which keep their own (mtime) rules.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { isInside } from './paths.js';
import { utf8Of, writeAtomic } from './util.js';
import { httpError } from './http-error.js';

const KEEP = config.retention.file_versions; // versions per file; older ones are pruned
const MAX_BYTES = 512 * 1024;

export const versionOf = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

// → the checked absolute path. Throws 400 for a bad path, 403 for one that leaves the root.
function checkSyntax(f, root) {
  if (!f || f.includes('\0')) throw httpError('Invalid path.', 400);
  if (!path.isAbsolute(f) || !path.isAbsolute(String(root))) throw httpError('Only absolute paths.', 400);
  if (f.split('/').includes('..') || path.normalize(f) !== f) throw httpError('The path may not contain .. or empty segments.', 400);
  if (!isInside(f, root) || f === root) throw httpError('This path is outside the allowed folder.', 403);
}

// Every existing step between root and the file must be a real folder (last step: a regular file), never a link.
function checkSteps(f, root) {
  let cur = root;
  const steps = path.relative(root, f).split('/');
  for (const [i, step] of steps.entries()) {
    cur = path.join(cur, step);
    let st;
    try { st = fs.lstatSync(cur); } catch { return; } // does not exist (yet): nothing below it can be a link either
    if (st.isSymbolicLink()) throw httpError('A symbolic link in the path is not followed.', 403);
    const last = i === steps.length - 1;
    if (last ? !st.isFile() : !st.isDirectory()) throw httpError(last ? 'Not a regular file.' : 'A step in the path is not a folder.', 400);
  }
}

export function checkedPath(file, root) {
  const f = String(file ?? '');
  checkSyntax(f, root);
  const realRoot = realOr(root);
  if (!realRoot) throw httpError('The allowed folder does not exist.', 404);
  checkSteps(f, root);
  const realParent = realOr(path.dirname(f));
  if (realParent && !isInside(realParent, realRoot)) throw httpError('This path is outside the allowed folder.', 403);
  return f;
}

// → { text, version, exists }. version = sha256 of the content, null when the file does not exist.
export function readVersioned(file, root) {
  const f = checkedPath(file, root);
  let raw;
  try { raw = fs.readFileSync(f); } catch (e) { if (e.code === 'ENOENT') return { text: '', version: null, exists: false }; throw e; }
  const text = utf8Of(raw);
  return { text, version: versionOf(text), exists: true };
}

// Folder in which the versions of one file live: the path below the root, flattened, plus a short hash of that path, so
// that a/x.md and a_x.md do not share one. Up to 1.91 the hash was missing: those folders are still read, never written.
const flatName = (file, root) => path.relative(root, file).replace(/[^\w.-]/g, '_');
const versionDir = (backupDir, file, root) => path.join(backupDir, `${flatName(file, root)}-${versionOf(path.relative(root, file)).slice(0, 8)}`);
const versionDirs = (backupDir, file, root) => [versionDir(backupDir, file, root), path.join(backupDir, flatName(file, root))];
// The flattened names that have a version folder, without the hash (see flatName).
export function versionedNames(backupDir) {
  let names = [];
  try { names = fs.readdirSync(backupDir); } catch { return []; }
  return [...new Set(names.map((n) => n.replace(/-[0-9a-f]{8}$/, '')))];
}

function keepVersion(backupDir, file, root, text) {
  const dir = versionDir(backupDir, file, root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}.${versionOf(text).slice(0, 12)}`;
  writeAtomic(path.join(dir, name), text, { mode: 0o600 });
  const all = fs.readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(dir, old), { force: true });
}

// expected: the version the caller read (null = the file must not exist yet). mkdir: create missing folders below the
// root (mode 0700). maxBytes: size limit of the new text. → { version }. 409 when the file changed or appeared in the meantime.
export function writeVersioned(file, text, { root, expected, backupDir, mode = undefined, mkdir = false, maxBytes = MAX_BYTES }) {
  const f = checkedPath(file, root);
  text = String(text ?? '');
  if (Buffer.byteLength(text) > maxBytes) throw httpError(`Too large (at most ${Math.round(maxBytes / 1024)} kB).`, 400);
  const current = () => {
    const now = readVersioned(f, root);
    if (expected === null && now.exists) throw httpError('This file already exists; reload it first.', 409);
    if (expected !== null && now.version !== expected) throw httpError(now.exists ? 'Changed in the meantime; reload and make your change again.' : 'This file no longer exists.', 409);
    return now;
  };
  const now = current();
  if (mkdir) fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  checkedPath(f, root); // again: a folder created just now must still not be a link
  if (now.exists) keepVersion(backupDir, f, root, now.text);
  // Again right before the rename: keeping the version and the fsyncs take tens of milliseconds, in which the CLI can write.
  writeAtomic(f, text, { mode: mode ?? (now.exists ? fs.statSync(f).mode & 0o777 : 0o644), check: current });
  return { version: versionOf(text) };
}

// Removes the file after keeping its last content as a version.
export function removeVersioned(file, { root, expected, backupDir }) {
  const f = checkedPath(file, root);
  const now = readVersioned(f, root);
  if (!now.exists) throw httpError('This file does not exist.', 404);
  if (expected !== now.version) throw httpError('Changed in the meantime; reload first.', 409);
  keepVersion(backupDir, f, root, now.text);
  if (readVersioned(f, root).version !== expected) throw httpError('Changed in the meantime; reload first.', 409);
  fs.unlinkSync(f);
}

// → [{ id, time }] newest first.
export function listVersions(file, { root, backupDir }) {
  const f = checkedPath(file, root);
  const names = new Set();
  for (const dir of versionDirs(backupDir, f, root)) {
    try { for (const n of fs.readdirSync(dir)) if (/^\d{4}-.*\.[0-9a-f]{12}$/.test(n)) names.add(n); } catch { /* no versions there */ }
  }
  return [...names].sort().reverse().slice(0, KEEP).map((id) => ({ id, time: Date.parse(id.slice(0, 24).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/, 'T$1:$2:$3.$4Z')) || null }));
}

// The content of one kept version (id from listVersions).
export function readKeptVersion(file, id, { root, backupDir }) {
  const f = checkedPath(file, root);
  if (!/^\d{4}-[\dT-]+Z\.[0-9a-f]{12}$/.test(String(id))) throw httpError('Unknown version.', 400);
  for (const dir of versionDirs(backupDir, f, root)) {
    try { return fs.readFileSync(path.join(dir, String(id)), 'utf8'); } catch { /* the other folder */ }
  }
  throw httpError('Unknown version.', 404);
}

