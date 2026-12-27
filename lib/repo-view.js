// Read-only git view (#113): the working tree, staged and committed changes of the repo folders that the admin listed in
// repo_view.dirs, so a delivery copy can be reviewed before it is committed or delivered.
// Safety, in layers: admin only (roles.js ADMIN_ONLY); `dir` must be one of the configured folders (never a sub folder or
// anything the caller invents) and lie inside paths.file_view_roots; only a fixed list of read-only git sub commands with
// fixed arguments is ever run (nothing from the request goes into the argument list except two revisions that are verified
// first); the repo's own config cannot run programs (lib/git-safe.js, plus no external diff or textconv); files that the
// file viewer would not show (secret paths) are dropped from the output and secrets in the text are masked.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { filtersOff, safeGit } from './git-safe.js';
import { viewable, secret, mask } from './file.js';
import { sendError, httpError } from './http-error.js';
import { adminOnly } from './roles.js';

const MAX_OUT = 600 * 1024;
const MAX_DIFF = 400 * 1024;
const TIMEOUT_MS = 15000;
// A revision: a name, a short or full hash, HEAD~2, v1.2^ … never an option (leading '-') and nothing with spaces or '..'.
const REV = /^(?!-)[A-Za-z0-9][A-Za-z0-9._/@~^-]{0,99}$/;
export const validRev = (r) => typeof r === 'string' && REV.test(r) && !r.includes('..') && !r.includes('@{');
export const MODES = ['working', 'staged', 'range'];

const realOf = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

// The configured folders that exist and are allowed: [{ dir, real }]. Everything else is ignored.
export function repoDirs() {
  const out = [];
  for (const d of config.repo_view.dirs) {
    const real = realOf(d);
    if (real && viewable(real) && !secret(real)) out.push({ dir: d, real });
  }
  return out;
}

const git = (cwd, args, env = {}) => safeGit(cwd, ['-c', 'core.quotepath=false', ...args], { timeoutMs: TIMEOUT_MS, outMax: MAX_OUT, errMax: 4000, env });
// Not looking inside submodules: that starts a git there, which follows the config of that repo.
const NO_SUBMODULES = '--ignore-submodules=dirty';

// `git status --porcelain=v2 -z` → [{ xy, path, from? }]. Ordinary (1), renamed/copied (2), unmerged (u) and untracked (?) entries.
export function parseStatus(text) {
  const parts = String(text).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const k = e[0];
    if (k === '1') { const f = e.split(' '); out.push({ xy: f[1], path: f.slice(8).join(' ') }); }
    else if (k === '2') { const f = e.split(' '); out.push({ xy: f[1], path: f.slice(9).join(' '), from: parts[++i] }); }
    else if (k === 'u') { const f = e.split(' '); out.push({ xy: f[1], path: f.slice(10).join(' ') }); }
    else if (k === '?') out.push({ xy: '??', path: e.slice(2) });
  }
  return out;
}

// A unified diff in per-file sections: [{ path, text }]; path from the `+++`/`---` or `diff --git` line.
export function splitDiff(text) {
  const out = [];
  let cur = null;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      cur = { path: m ? m[2] : line.slice(11), lines: [line] };
      out.push(cur);
    } else if (cur) cur.lines.push(line);
  }
  return out.map((f) => ({ path: f.path, text: f.lines.join('\n') }));
}

// Without the files whose path the file viewer refuses; `hidden` counts them. Secrets inside the remaining text are masked.
export function clean(dirReal, files) {
  let hidden = 0;
  const kept = [];
  for (const f of files) {
    if (secret(path.join(dirReal, f.path))) { hidden++; continue; }
    kept.push({ ...f, ...(f.text !== undefined ? { text: mask(f.text) } : {}) });
  }
  return { files: kept, hidden };
}

const diffArgs = (mode, a, b) => (mode === 'staged' ? ['--cached'] : mode === 'range' ? [`${a}..${b}`] : []);

// → { dir, mode, status, files: [{ path, text }], hidden, truncated }  (throws an httpError for a bad request)
export async function changes({ dir, mode = 'working', a = undefined, b = undefined }) {
  const known = repoDirs().find((r) => r.dir === dir);
  if (!known) throw httpError('That folder is not configured for the git view.', 403);
  if (!MODES.includes(mode)) throw httpError('Unknown mode.', 400);
  if (mode === 'range' && !(validRev(a) && validRev(b))) throw httpError('Give two valid revisions (a and b).', 400);
  const cwd = known.real;
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (inside.code !== 0) throw httpError(`Not a git work tree: ${inside.stderr.trim().split('\n').pop() || 'git failed'}`, 400);
  if (mode === 'range') for (const r of [a, b]) {
    const v = await git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${r}^{commit}`]);
    if (v.code !== 0) throw httpError(`Unknown revision: ${r}`, 400);
  }
  const off = await filtersOff(cwd, TIMEOUT_MS);
  if (!off) throw httpError('The git config of that folder could not be read.', 400);
  const st = mode === 'range' ? { stdout: '' } : await git(cwd, ['status', '--porcelain=v2', '-z', '--untracked-files=normal', NO_SUBMODULES], off);
  const d = await git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', NO_SUBMODULES, ...diffArgs(mode, a, b), '--'], off);
  if (d.code !== 0) throw httpError(`git diff failed: ${d.stderr.trim().split('\n').pop()}`, 400);
  const status = clean(cwd, parseStatus(st.stdout));
  const files = clean(cwd, splitDiff(d.stdout));
  let size = 0;
  const shown = [];
  let truncated = Boolean(d.truncated || st.truncated);
  for (const f of files.files) {
    if (size + f.text.length > MAX_DIFF) { truncated = true; break; }
    size += f.text.length; shown.push(f);
  }
  return { dir, mode, status: status.files, files: shown, hidden: status.hidden + files.hidden, truncated };
}

export function routes(app, required) {
  const admin = adminOnly(required);
  // The folders the admin may look at; empty = feature off (the UI shows nothing).
  app.get('/api/git/repos', async (req, reply) => {
    if (!admin(req, reply)) return;
    return { dirs: repoDirs().map((r) => r.dir) };
  });
  app.get('/api/git/changes', async (req, reply) => {
    if (!admin(req, reply)) return;
    try { return await changes({ dir: String(req.query.dir ?? ''), mode: req.query.mode || 'working', a: req.query.a, b: req.query.b }); } catch (e) { return sendError(reply, e); }
  });
}
