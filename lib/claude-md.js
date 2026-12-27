// Finder and editor for CLAUDE.md instruction files: the user file in CLAUDE_DIR, the project files in WORKDIR (and its
// .claude folder), CLAUDE.local.md, and nested ones up to two folders below WORKDIR. Only files inside the file viewer's
// allowlist (paths.file_view_roots) and not on its secret list; never inside Steward's data or config folder.
// The list shows the order in which Claude Code loads them, and whether Steward's own chats load them at all.
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, WORKDIR, STEWARD_HOME, isInside } from './paths.js';
import { config } from './config.js';
import { DATA, event } from './db.js';
import { VIEW_ROOTS, secret, containsSecret, mask } from './file.js';
import { httpError } from './http-error.js';
import { readVersioned, writeVersioned, listVersions } from './versioned-file.js';
import { stewardLoadsUserFiles } from './hooks-view.js';

const BACKUP_DIR = path.join(DATA, 'back-ups', 'claude-md');
const NAMES = new Set(['CLAUDE.md', 'CLAUDE.local.md']);
const SCAN_DEPTH = 2;
const SCAN_MAX = 2000; // folders read, so a huge home folder cannot stall the request
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build']);
const realOrResolved = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const FORBIDDEN_ROOTS = [config.paths.data_dir, config.dir].filter(Boolean).map(realOrResolved);

// The allowlist root a path lies in (longest match), or null.
const rootOf = (p) => VIEW_ROOTS.filter((r) => isInside(p, r) && p !== r).sort((a, b) => b.length - a.length)[0] || null;

// → the absolute path, or throws: 400 bad name/path, 403 outside the allowlist or on the secret list.
export function checkPath(p) {
  p = String(p ?? '').trim();
  if (p.startsWith('~/')) p = path.join(STEWARD_HOME, p.slice(2));
  if (!path.isAbsolute(p) || path.normalize(p) !== p || p.split('/').includes('..')) throw httpError('Only full, normalised paths (no ..).', 400);
  if (!NAMES.has(path.basename(p))) throw httpError('Only files named CLAUDE.md or CLAUDE.local.md.', 400);
  const real = realOrResolved(path.dirname(p));
  if (!rootOf(p) || !isInside(real, rootOf(p))) throw httpError('This path is outside the allowed folders.', 403);
  if (FORBIDDEN_ROOTS.some((r) => isInside(real, r) || isInside(p, r))) throw httpError('Not in Steward\'s data or config folder.', 403);
  if (secret(p)) throw httpError('This path is on the secret list.', 403);
  return p;
}

// The fixed places, in Claude Code's load order (user first, then the project, local last).
function fixed() {
  const all = [
    { path: path.join(CLAUDE_DIR, 'CLAUDE.md'), scope: 'user' },
    { path: path.join(WORKDIR, 'CLAUDE.md'), scope: 'project' },
    { path: path.join(WORKDIR, '.claude', 'CLAUDE.md'), scope: 'project' },
    { path: path.join(WORKDIR, 'CLAUDE.local.md'), scope: 'local' },
  ];
  // With the home folder as working folder ~/.claude/CLAUDE.md is both: it counts once, as the user file.
  return all.filter((x, i) => all.findIndex((y) => y.path === x.path) === i);
}

// The CLAUDE.md files of one folder go to `out`, its folders to look into next to `next`.
function lookIn(dir, depth, out, next) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of entries) {
    const p = path.join(dir, d.name);
    // A link is listed too (read-only), so a CLAUDE.md that points elsewhere is visible rather than hidden.
    if ((d.isFile() || d.isSymbolicLink()) && depth > 0 && NAMES.has(d.name)) out.push({ path: p, scope: 'nested' });
    else if (d.isDirectory() && depth < SCAN_DEPTH && !d.name.startsWith('.') && !SKIP.has(d.name)) next.push(p);
  }
}

// Level by level, so one big folder cannot hide the files of its neighbours. A folder that is read shows all its files
// (their names are there anyway); what is limited is the number of folders read. → { files, truncated }
function nested() {
  const out = [];
  let read = 0, level = [WORKDIR];
  for (let depth = 0; depth <= SCAN_DEPTH && level.length; depth++) {
    const next = [];
    for (const dir of level.sort((a, b) => a.localeCompare(b))) {
      if (++read > SCAN_MAX) break;
      lookIn(dir, depth, out, next);
    }
    level = next;
  }
  return { files: out.sort((a, b) => a.path.localeCompare(b.path)), truncated: read > SCAN_MAX };
}

// → { stewardLoads, files: [{ path, scope, order, exists, size, changed, editable, reason }], truncated }
export function list() {
  const below = nested();
  const all = [...fixed(), ...below.files];
  const files = [];
  for (const [i, f] of all.entries()) {
    let editable = true, reason = '';
    try { checkPath(f.path); } catch (e) { editable = false; reason = e.message; }
    let st = null;
    try { st = fs.lstatSync(f.path); } catch { /* not there */ }
    if (st?.isSymbolicLink()) { editable = false; reason = 'A symbolic link is not followed.'; }
    if (!st && f.scope === 'nested') continue;
    files.push({ path: f.path, scope: f.scope, order: f.scope === 'nested' ? null : i + 1, exists: Boolean(st), size: st?.size ?? 0, changed: st?.mtimeMs ?? null, editable, reason });
  }
  return { stewardLoads: stewardLoadsUserFiles(), files, truncated: below.truncated };
}

export function read(p) {
  p = checkPath(p);
  const r = readVersioned(p, rootOf(p));
  const masked = containsSecret(r.text);
  return { path: p, exists: r.exists, text: masked ? mask(r.text) : r.text, masked, version: r.version, versions: listVersions(p, { root: rootOf(p), backupDir: BACKUP_DIR }) };
}

// version: what the page read; null for a new file (only at the fixed places, never a new nested one).
export function save(p, text, version, who) {
  p = checkPath(p);
  text = String(text ?? '').replace(/\r\n/g, '\n');
  if (containsSecret(text)) throw httpError('It contains something that looks like a secret (password, token, key); instructions are no place for it.', 400);
  if (version == null && !fixed().some((f) => f.path === p)) throw httpError('A new CLAUDE.md can only be created at one of the listed places.', 400);
  const old = readVersioned(p, rootOf(p));
  if (old.exists && containsSecret(old.text)) throw httpError('This file is shown masked and cannot be edited here.', 403);
  const r = writeVersioned(p, text, { root: rootOf(p), expected: version ?? null, backupDir: BACKUP_DIR, mkdir: path.basename(path.dirname(p)) === '.claude' });
  event('settings', `${who} ${version == null ? 'created' : 'changed'} ${p}`);
  return { path: p, version: r.version };
}
