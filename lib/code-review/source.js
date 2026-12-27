// Source selection for the Gemini code review: which files of a project go out, as what text, in how many calls.
// Safety first: only text source on an allowlist of extensions (or an extensionless script with a shebang), a fixed
// built-in exclude list plus the project's own, applied BEFORE any diff is asked for; every path is relative, has no
// "..", and is checked with realpath against the project root; symlinks are never followed (lstat + O_NOFOLLOW);
// git refs are resolved to commit ids first and every path goes after "--" as a literal pathspec (no option injection).
// The new file contents stay in memory for the triage fragments; nothing here writes outside the task's temp folder.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { secret } from '../file.js';
import { GIT_SAFE_ENV, GIT_SAFE_OPTIONS } from '../git-safe.js';

export const LINE_MAX = 10_000; // a longer line = minified/generated: the file is skipped
export const FILE_MAX = 512 * 1024;
export const FILES_MAX = 2000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const GIT_TIMEOUT_MS = 60_000;
// before-V is the name; voor-V is still written by the root helper (steward-lever) and by every copy made before 1.70.
export const COPY_DIR = /^(?:before|voor)-([0-9]+(?:\.[0-9]+)+)$/;
// The folder name holding the version before V: before-V when it exists, else voor-V (the default for a missing one is before-V).
export function copyDirFor(copiesDir, v) {
  for (const n of [`before-${v}`, `voor-${v}`]) { try { if (fs.lstatSync(path.join(copiesDir, n)).isDirectory()) return n; } catch { /* next */ } }
  return `before-${v}`;
}
const REF = /^[A-Za-z0-9][A-Za-z0-9._/@{}~^-]{0,199}$/;
// A backup is data; code about backups (lib/backup.js) is code. Whatever a project adds to its extensions, these stay out.
const BACKUP_DATA = ['sql', 'tar', 'tgz', 'gz', 'zip', '7z', 'xz', 'bz2', 'zst', 'db', 'sqlite', 'sqlite3', 'dump', 'json', 'jsonl', 'xml', 'csv', 'txt', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'log', 'ldif', 'reg'];
// Built in; a project can add, never remove. Globs on the relative path: ** = any folders, * = within one segment.
export const BUILTIN_EXCLUDE = [
  '**/node_modules/**', '**/.git/**', 'data/**', '**/backups/**', '**/backup/**', '**/vendor/**', '**/dist/**',
  '**/tests/**/fixtures/**', '**/fixtures/**', '**/.env', '**/.env.*', '**/*.env',
  '**/*.pem', '**/*.key', '**/*.crt', '**/*.cer', '**/*.p12', '**/*.pfx', '**/*.kdbx', '**/*.gpg', '**/*.asc',
  '**/*.db', '**/*.sqlite', '**/*.sqlite3', '**/*.db-*', '**/*.dump', '**/*dump*.sql', ...BACKUP_DATA.flatMap((e) => [`**/*backup*.${e}`, `**/*backup*.${e}.*`]), '**/*.bak', '**/*.bak-*', '**/*.orig', '**/*.min.js', '**/*.min.css', '**/*.map',
  '**/package-lock.json', '**/*.lock', '**/*token*', '**/*secret*', '**/*credential*', '**/*password*',
];
export const DEFAULT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.bash', '.go', '.rs', '.rb',
  '.php', '.java', '.c', '.h', '.cc', '.cpp', '.hpp', '.css', '.html', '.vue', '.svelte', '.sql', '.lua', '.pl'];
const SHEBANG = /^#!\s*\S*\b(?:python[0-9.]*|bash|sh|dash|zsh|node|perl|ruby|env)(?:\s|$)/;
// The opt-out line (in a comment); built in two parts so that this file does not opt itself out.
const SKIP_WORD = ['gemini-review', 'skip'].join(': ');
const SKIP_LINE = new RegExp(`^[^\\S\\n\\r\\u2028\\u2029]*(?:\\/\\/|#|\\/\\*|\\*|<!--|--)\\s*${SKIP_WORD}\\b`, 'm');

export class SourceError extends Error {
  constructor(message, status = 400) { super(message); this.statusCode = status; }
}

// ---------- paths and globs ----------

function globRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}
export function excluder(extra = []) {
  const res = [...BUILTIN_EXCLUDE, ...extra].map(globRe);
  // A folder glob "x/**" also matches the folder itself, so a walk can skip it whole.
  return (rel, isDir = false) => res.some((r) => r.test(rel) || (isDir && r.test(`${rel}/`)) || (isDir && r.test(`${rel}/x`)));
}

export const hasControl = (s) => [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
// A relative path from outside (the UI, Gemini): normalised, no absolute, no "..", no empty or control characters.
export function cleanRel(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > 400 || hasControl(p)) return null;
  const s = p.replace(/^\.\/+/, '');
  if (s.startsWith('/') || s.startsWith('-')) return null;
  const n = path.posix.normalize(s);
  if (n === '.' || n.startsWith('../') || n === '..' || n.split('/').includes('..')) return null;
  return n.replace(/\/+$/, '');
}

// realpath of root + rel must stay inside the real root (catches symlinked folders on the way).
export function inside(rootReal, rel) {
  let real;
  try { real = fs.realpathSync(path.join(rootReal, rel)); } catch { return null; }
  return real === rootReal || real.startsWith(`${rootReal}/`) ? real : null;
}

// ---------- reading one file safely ----------

const decoder = new TextDecoder('utf-8', { fatal: true });
// → { text } or { skip: reason }. Opened with O_NOFOLLOW, must be a regular file under the real root.
export function readSafe(rootReal, rel) {
  const real = inside(rootReal, path.dirname(rel) === '.' ? '' : path.dirname(rel));
  if (!real) return { skip: 'outside-project' };
  const file = path.join(real, path.basename(rel));
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
    return { skip: e.code === 'ELOOP' ? 'symlink' : e.code === 'EACCES' ? 'not-readable' : 'unreadable' };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { skip: 'not-a-file' };
    if (st.size > FILE_MAX) return { skip: 'too-large' };
    return checkText(fs.readFileSync(fd));
  } finally { fs.closeSync(fd); }
}

export function checkText(buf) {
  if (buf.length > FILE_MAX) return { skip: 'too-large' };
  if (buf.includes(0)) return { skip: 'binary' };
  let text;
  try { text = decoder.decode(buf); } catch { return { skip: 'not-utf8' }; }
  if (text.split('\n').some((l) => l.length > LINE_MAX)) return { skip: 'long-lines' };
  if (SKIP_LINE.test(text)) return { skip: 'opt-out' };
  return { text };
}

// Is this a file kind we review at all (before reading it)?
// An extensionless file passes here; the caller keeps it only when its first line is a script shebang.
export function wanted(rel, exclude, extensions) {
  if (exclude(rel)) return 'excluded';
  if (secret(`/${rel}`)) return 'excluded';
  const ext = path.posix.extname(rel).toLowerCase();
  if (ext) return extensions.includes(ext) ? null : 'extension';
  return null;
}

// ---------- walking a folder (whole-file review, copy diffs) ----------

const isScript = (text) => SHEBANG.test(text.split('\n', 1)[0]);
// A file that passed wanted(): read it, and keep an extensionless one only when it is a script.
function readKept(rootReal, rel) {
  const got = readSafe(rootReal, rel);
  if (got.text !== undefined && !path.posix.extname(rel) && !isScript(got.text)) return { skip: 'extension' };
  return got;
}
// What a rule leaves out is said, or the user takes it for reviewed (#574 left out lib/backup.js without a word): a file of a
// kind we do review, and a folder by its own name. Not the folders nobody expects in a review.
const NOT_OURS = /(?:^|\/)(?:node_modules|\.git|vendor|dist|fixtures|data)$/i;
function visit(rootReal, rel, e, rules, out, dirs) {
  const reviewable = () => rules.extensions.includes(path.posix.extname(rel).toLowerCase());
  if (e.isSymbolicLink()) { if (!rules.exclude(rel) || reviewable()) out.set(rel, { skip: 'symlink' }); return; }
  if (e.isDirectory()) {
    if (!rules.exclude(rel, true)) dirs.push(rel);
    else if (!NOT_OURS.test(rel)) out.set(`${rel}/`, { skip: 'excluded' });
    return;
  }
  if (!e.isFile()) return;
  const why = wanted(rel, rules.exclude, rules.extensions);
  if (why === 'excluded') { if (reviewable()) out.set(rel, { skip: why }); return; }
  if (why) { out.set(rel, { skip: why }); return; }
  if (out.size >= FILES_MAX) throw new SourceError(`More than ${FILES_MAX} files; pick a smaller folder.`, 413);
  out.set(rel, readKept(rootReal, rel));
}
// → Map rel → { text } | { skip }. Symlinks are listed as skipped, never followed; excluded folders are listed, not entered.
export function walk(rootReal, startRel, exclude, extensions, out = new Map()) {
  const rules = { exclude, extensions };
  const dirs = [startRel];
  while (dirs.length) {
    const rel = dirs.pop();
    const real = inside(rootReal, rel);
    if (!real) continue;
    let entries;
    try { entries = fs.readdirSync(real, { withFileTypes: true }); } catch { out.set(rel || '.', { skip: 'not-readable' }); continue; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) visit(rootReal, rel ? `${rel}/${e.name}` : e.name, e, rules, out, dirs);
  }
  return out;
}

// ---------- git ----------

/** @param {string} root @param {string[]} args @param {{ input?: string }} [stdin] */
export function git(root, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...GIT_SAFE_OPTIONS, '-C', root, '-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', ...args],
      { maxBuffer: GIT_MAX_BUFFER, timeout: GIT_TIMEOUT_MS, encoding: 'buffer', env: { ...process.env, ...GIT_SAFE_ENV, LC_ALL: 'C' } },
      (err, stdout) => {
        // `git diff --no-index` exits 1 when the files differ: that is an answer, not a failure.
        if (err && !(err.code === 1 && args.includes('--no-index'))) { reject(new SourceError('git refused the request (unknown ref or not a repository?).', 400)); return; }
        resolve(stdout);
      });
    if (input !== undefined) child.stdin.end(input);
  });
}
// A ref from outside → a full commit id (or a SourceError). Never passed to git as is when it starts with "-".
export async function commitOf(root, ref) {
  if (typeof ref !== 'string' || !REF.test(ref) || ref.includes('..')) throw new SourceError('Invalid git ref.');
  const out = (await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).toString('utf8').trim();
  if (!/^[0-9a-f]{40,64}$/.test(out)) throw new SourceError('Unknown git ref.');
  return out;
}

// `git diff --raw -z -M A B` → [{ status, path, old, mode }]
async function changedFiles(root, a, b) {
  const raw = (await git(root, ['diff', '--raw', '-z', '-M', '--no-ext-diff', '--no-textconv', a, b, '--'])).toString('utf8');
  const parts = raw.split('\0');
  const out = [];
  for (let i = 0; i < parts.length - 1;) {
    const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])(\d*)$/.exec(parts[i++]);
    if (!m) break;
    const status = m[3];
    const p1 = parts[i++];
    const p2 = status === 'R' || status === 'C' ? parts[i++] : null;
    out.push({ status, path: p2 ?? p1, old: p2 ? p1 : null, mode: status === 'D' ? m[1] : m[2] });
  }
  return out;
}

// One line of a hunk → a numbered line (st.n is the next new-file line number).
function hunkLine(st, line) {
  if (line.startsWith('\\')) return;
  if (line.startsWith('+')) st.cur.lines.push({ n: st.n++, op: '+', text: line.slice(1) });
  else if (line.startsWith('-')) st.cur.lines.push({ n: null, op: '-', text: line.slice(1) });
  else if (line.startsWith(' ')) st.cur.lines.push({ n: st.n++, op: ' ', text: line.slice(1) });
}
// The "+++" header: a new block (or a deleted file without lines).
function fileHeader(st, line, labelOf) {
  const p = line.slice(4).replace(/\t.*$/, '');
  if (p === '/dev/null') {
    const rel = labelOf(String(st.oldPath).replace(/^a\//, ''));
    st.blocks.set(rel, { path: rel, status: 'deleted', lines: [] });
    st.cur = { deleted: true };
    return;
  }
  const rel = labelOf(p.replace(/^b\//, ''));
  st.cur = { path: rel, status: st.oldPath === '/dev/null' ? 'added' : 'modified', lines: [] };
  st.blocks.set(rel, st.cur);
}
// Unified diff output → blocks keyed by the new path (deleted: the old path).
export function parseDiff(text, labelOf = (p) => p) {
  const st = { blocks: new Map(), cur: null, n: 0, oldPath: null };
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) { st.cur = null; st.oldPath = null; continue; }
    if (!st.cur && line.startsWith('--- ')) { st.oldPath = line.slice(4).replace(/\t.*$/, ''); continue; }
    if (!st.cur && line.startsWith('+++ ')) { fileHeader(st, line, labelOf); continue; }
    if (!st.cur || st.cur.deleted) continue;
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) { st.n = Number(h[1]); st.cur.lines.push({ hunk: true }); continue; }
    hunkLine(st, line);
  }
  return st.blocks;
}

// ---------- the three sources ----------

const wholeBlock = (rel, text) => ({ path: rel, status: 'whole', lines: text.split('\n').map((t, i, all) => (i === all.length - 1 && t === '' ? null : { n: i + 1, op: ' ', text: t })).filter(Boolean) });

// Whole file or folder from the project on disk.
export function selectPath(rootReal, rel, exclude, extensions) {
  const clean = rel === '' || rel === '.' ? '' : cleanRel(rel);
  if (clean === null) throw new SourceError('Invalid path.');
  if (!(clean ? inside(rootReal, clean) : rootReal)) throw new SourceError('That path is not inside the project.', 404);
  let st;
  try { st = fs.lstatSync(path.join(rootReal, clean)); } catch { throw new SourceError('That path does not exist.', 404); }
  if (st.isSymbolicLink()) throw new SourceError('That path is a symbolic link.');
  const files = new Map();
  if (st.isDirectory()) walk(rootReal, clean, exclude, extensions, files);
  else {
    const why = wanted(clean, exclude, extensions);
    files.set(clean, why ? { skip: why } : readKept(rootReal, clean));
  }
  const blocks = new Map(), contents = new Map(), skipped = [];
  for (const [r, f] of files) {
    if (f.skip) { skipped.push({ path: r, reason: f.skip }); continue; }
    blocks.set(r, wholeBlock(r, f.text)); contents.set(r, f.text);
  }
  return { blocks, contents, skipped };
}

// One changed file of a git range → null (allowed; its new text in `contents`) or the reason it is skipped.
async function gitFileCheck(rootReal, b, c, rules, contents) {
  if (cleanRel(c.path) !== c.path) return 'bad-path';
  const why = wanted(c.path, rules.exclude, rules.extensions);
  if (why) return why;
  if (c.mode === '120000') return 'symlink';
  if (c.mode === '160000') return 'submodule';
  if (c.status === 'D') return null;
  const got = checkText(await git(rootReal, ['cat-file', 'blob', `${b}:${c.path}`]));
  if (got.skip) return got.skip;
  if (!path.posix.extname(c.path) && !isScript(got.text)) return 'extension';
  contents.set(c.path, got.text);
  return null;
}
// A pure rename (same content) has no hunks, so no block either: that is nothing left out.
async function sameBlob(rootReal, a, b, c) {
  const id = async (commit, p) => (await git(rootReal, ['rev-parse', '--verify', '--end-of-options', `${commit}:${p}`])).toString('utf8').trim();
  try { return await id(a, c.old) === await id(b, c.path); } catch { return false; }
}
// A git range: only allowed files are diffed (explicit literal pathspecs after "--"); contents from the end commit.
export async function selectGit(rootReal, fromRef, toRef, exclude, extensions) {
  const a = await commitOf(rootReal, fromRef), b = await commitOf(rootReal, toRef);
  const changed = await changedFiles(rootReal, a, b);
  if (changed.length > FILES_MAX) throw new SourceError(`More than ${FILES_MAX} changed files; pick a smaller range.`, 413);
  const rules = { exclude, extensions };
  const skipped = [], allowed = [], contents = new Map();
  for (const c of changed) {
    const why = await gitFileCheck(rootReal, b, c, rules, contents);
    if (why) skipped.push({ path: String(c.path).slice(0, 200), reason: why }); else allowed.push(c);
  }
  const blocks = new Map();
  if (!allowed.length) return { blocks, contents, skipped, from: a, to: b };
  const specs = [];
  for (const c of allowed) {
    specs.push(`:(literal)${c.path}`);
    if (c.old && !exclude(c.old) && cleanRel(c.old) === c.old) specs.push(`:(literal)${c.old}`); // lets -M see the rename
  }
  const out = (await git(rootReal, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '-U5', '--src-prefix=a/', '--dst-prefix=b/', a, b, '--', ...specs])).toString('utf8');
  const names = new Set(allowed.map((c) => c.path));
  for (const [rel, blk] of parseDiff(out)) if (names.has(rel)) blocks.set(rel, blk);
  // git quotes a name with a quote or backslash in the diff headers, so it gets no block: say so instead of dropping it (#573).
  for (const c of allowed) if (!blocks.has(c.path) && !(c.status === 'R' && contents.has(c.path) && await sameBlob(rootReal, a, b, c))) skipped.push({ path: String(c.path).slice(0, 200), reason: 'no-diff' });
  return { blocks, contents, skipped, from: a, to: b };
}

// One file of a copy diff, both sides already read with the same rules → a block or null (unchanged).
async function copyBlock(rel, o, n, tmpDir) {
  if (!o || o.skip) { const b = wholeBlock(rel, n.text); b.status = 'added'; for (const l of b.lines) l.op = '+'; return b; }
  const dir = fs.mkdtempSync(path.join(tmpDir, 'f-'));
  try {
    fs.writeFileSync(path.join(dir, 'a'), o.text, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'b'), n.text, { mode: 0o600 });
    const out = (await git(dir, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '-U5', '--src-prefix=a/', '--dst-prefix=b/', '--', 'a', 'b'])).toString('utf8');
    const blk = [...parseDiff(out, () => rel).values()][0];
    if (blk) blk.status = 'modified';
    return blk || null;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Is a file that is not reviewed another one than in the old copy? Compared on this machine only, a block at a time. What
// cannot be compared (a folder, a link, unreadable) counts as changed.
function differs(oldReal, newReal, rel) {
  const fds = [];
  try {
    for (const root of [oldReal, newReal]) {
      const dir = inside(root, path.dirname(rel));
      if (!dir) return true;
      fds.push(fs.openSync(path.join(dir, path.basename(rel)), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK));
    }
    const [a, b] = fds.map((fd) => fs.fstatSync(fd));
    if (!a.isFile() || !b.isFile() || a.size !== b.size) return true;
    const x = Buffer.alloc(FILE_MAX), y = Buffer.alloc(FILE_MAX);
    for (;;) {
      const n = fs.readSync(fds[0], x), m = fs.readSync(fds[1], y);
      if (n !== m || !x.subarray(0, n).equals(y.subarray(0, m))) return true;
      if (!n) return false;
    }
  } catch { return true; } finally { for (const fd of fds) fs.closeSync(fd); }
}
// Two copies on disk (old = before-V/voor-V, new = project or a later copy): own walker with the same rules, then
// `git diff --no-index` on private temp copies of the two texts (never on the originals, which could change).
export async function selectCopy(oldReal, newReal, tmpDir, exclude, extensions) {
  const oldFiles = walk(oldReal, '', exclude, extensions), newFiles = walk(newReal, '', exclude, extensions);
  const blocks = new Map(), contents = new Map(), skipped = [];
  for (const rel of [...new Set([...oldFiles.keys(), ...newFiles.keys()])].sort()) {
    const o = oldFiles.get(rel), n = newFiles.get(rel);
    if (n?.skip) { if (!o || differs(oldReal, newReal, rel)) skipped.push({ path: rel, reason: n.skip }); continue; }
    if (!n) { if (o?.text !== undefined) blocks.set(rel, { path: rel, status: 'deleted', lines: [] }); continue; }
    if (o?.text === n.text) continue;
    contents.set(rel, n.text);
    const blk = await copyBlock(rel, o, n, tmpDir);
    if (blk) blocks.set(rel, blk);
  }
  return { blocks, contents, skipped };
}

// The copies folder: version → folder name that CONTAINS that version (before-V, or the older voor-V, holds the version before V).
export function copyVersions(copiesDir, liveVersion) {
  const map = new Map(); // version contained → dir
  let names = [];
  try { names = fs.readdirSync(copiesDir); } catch { return { list: [], contains: map }; }
  for (const name of names) {
    if (!COPY_DIR.test(name)) continue;
    try {
      const st = fs.lstatSync(path.join(copiesDir, name));
      if (!st.isDirectory()) continue;
      const v = fs.readFileSync(path.join(copiesDir, name, 'VERSION'), 'utf8').trim();
      if (/^[0-9]+(\.[0-9]+)+$/.test(v)) map.set(v, name);
    } catch { /* not a usable copy */ }
  }
  // Version V can be reviewed when before-V or voor-V exists (the old side) and V itself exists (live or a later copy).
  const list = [];
  for (const name of names) {
    const m = COPY_DIR.exec(name);
    if (m && (m[1] === liveVersion || map.has(m[1])) && !list.includes(m[1])) list.push(m[1]);
  }
  list.sort((x, y) => y.localeCompare(x, 'en', { numeric: true }));
  return { list, contains: map };
}

// ---------- text for Gemini and splitting ----------

const lineText = (l) => (l.hunk ? null : `${l.n == null ? '     ' : String(l.n).padStart(5)}${l.op}|${l.text}`);
export function blockLines(b) {
  if (b.status === 'deleted') return ['(deleted)'];
  return b.lines.map(lineText).filter((x) => x !== null);
}
const utf8Size = (s) => Buffer.byteLength(s, 'utf8');

// → [{ text, files: [rel], bytes }]; a file larger than one call is split at line boundaries (its marker repeated).
export function split(blocks, callBytes) {
  const parts = [];
  let cur = { lines: [], files: new Set(), bytes: 0 };
  const flush = () => { if (cur.lines.length) parts.push({ text: `${cur.lines.join('\n')}\n`, files: [...cur.files], bytes: cur.bytes }); cur = { lines: [], files: new Set(), bytes: 0 }; };
  const sorted = [...blocks.values()].sort((a, b) => a.path.localeCompare(b.path));
  for (const b of sorted) {
    const marker = `=== file: ${b.path} ===`;
    const body = blockLines(b);
    if (!body.length) continue;
    const size = utf8Size(marker) + 1 + body.reduce((s, l) => s + utf8Size(l) + 1, 0);
    if (cur.bytes + size > callBytes) flush();
    if (size <= callBytes) { cur.lines.push(marker, ...body); cur.files.add(b.path); cur.bytes += size; continue; }
    // One file over the limit: pieces of it, each with its own marker, each in its own call.
    let piece = [marker], ps = utf8Size(marker) + 1;
    for (const l of body) {
      const ls = utf8Size(l) + 1;
      if (ps + ls > callBytes && piece.length > 1) { parts.push({ text: `${piece.join('\n')}\n`, files: [b.path], bytes: ps }); piece = [marker]; ps = utf8Size(marker) + 1; }
      piece.push(l); ps += ls;
    }
    cur = { lines: piece, files: new Set([b.path]), bytes: ps };
  }
  flush();
  return parts;
}

// Rough estimate from the measurements of the wrapper (homelab-tools, gemini-code-review): ~13.6k fixed tokens per call + 1 token per ~2.56 bytes;
// ~1% of the 5-hour Gemini quota per ~55k tokens.
export function estimate(parts) {
  const tokens = parts.reduce((s, p) => s + 13_600 + Math.round(p.bytes / 2.56), 0);
  return { calls: parts.length, bytes: parts.reduce((s, p) => s + p.bytes, 0), tokens, quotaPercent: Math.round((tokens / 55_000) * 10) / 10 };
}
