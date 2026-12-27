// File viewer: clickable paths in the chat open a read-only view of a file or directory on this machine; secret masking.
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_JSON, CLAUDE_DIR, STEWARD_HOME, isInside } from './paths.js';
import { realPath } from './local-paths.js';
import { config } from './config.js';
import { httpError, sendError } from './http-error.js';
import { escapeRe } from './util.js';
import { mask, containsSecret } from './mask.js';
import { adminOnly } from './roles.js';

// Writes nothing, executes nothing. Files with secrets (tokens, keys, passwords, the MCP configuration, the database of
// Steward) it deliberately does not show: those do not belong on a screen.

const MAX_TEXT = 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_ITEMS = 2000;
const NOT_SHOWN = 'This file contains secrets and is not shown here.';
const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
// First lock = allowlist on the resolved path (realpath: symlinks and '..' do not count), as in lib/local-paths.js.
// The roots come from paths.file_view_roots.
// The SECRET blacklist below stays as the second lock.
const realRoot = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
export const VIEW_ROOTS = config.paths.file_view_roots.map(realRoot);
export const viewable = (real) => VIEW_ROOTS.some((r) => isInside(real, r));

const SECRET = [
  // The data folder holds the database, attachments and the delivery copy: never shown, wherever it is configured.
  /\/\.claude\/\.credentials\.json$/, new RegExp('^' + escapeRe(CLAUDE_JSON)), new RegExp(`^${escapeRe(config.paths.data_dir)}(/|$)`), /^\/etc\/(shadow|gshadow)/,
  /\/\.ssh\/(id_|.*_key$)/, /privkey|private[-_]?key|\.key$/i, /token/i, /secret|geheim/i, /wachtwoord|password|passwd$/i,
  // Whole key/credential folders (also ~/.ssh/config, known_hosts, keys with any name), host keys, PEM files.
  /(^|\/)(\.ssh|\.gnupg|\.credentials|secrets)(\/|$)/i, /(^|\/)(known_hosts|authorized_keys)[^/]*$/, /ssh_host_[^/]*_key/, /\.pem$/i,
  /(^|\/)\.env(\.|$)/, /\.(p12|pfx|kdbx)$/i, /api[-_]?key/i,
  // Process environments, kernel interfaces, transcripts (contain tool output with secrets), shell history.
  /^\/(proc|sys)(\/|$)/, new RegExp('^' + escapeRe(CLAUDE_DIR) + '/projects/.*\\.jsonl$'),
  // The same output and pasted text beside the transcripts: the folder of a session (tool-results, subagents; not memory/), and
  // what the CLI keeps in its own folder: prompts, pastes, old file versions, shell environments, copies of .claude.json.
  new RegExp(`^${escapeRe(CLAUDE_DIR)}/projects/[^/]+/(?:[0-9a-f]{8}-[0-9a-f-]{27}/|[^/]+/(?:tool-results|subagents|workflows)(?:/|$))`, 'i'),
  new RegExp(`^${escapeRe(CLAUDE_DIR)}/(?:history\\.jsonl|daemon\\.log|paste-cache|image-cache|file-history|shell-snapshots|session-env|sessions|debug|backups|jobs|tasks|todos|telemetry|statsig)(?:[/.]|$)`),
  /(^|\/)\.(\w+_history|lesshst|viminfo)$/,
  // Files in which programs keep a login: git, netrc, PostgreSQL, MySQL, npm, PyPI, AWS, Kubernetes, Docker, rclone, WireGuard, SSH.
  /(^|\/)\.?(git-credentials|netrc|pgpass|my\.cnf|npmrc|pypirc)$/, /(^|\/)\.aws\/(credentials|config)$/, /(^|\/)\.(kube|docker)\/config(\.json)?$/,
  /(^|\/)rclone\.conf$/, /(^|\/)wg[\w-]*\.conf$/, /(^|\/)wireguard\/[^/]+\.conf$/, /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/,
  // Site-specific names and paths from the config (paths.secret_patterns).
  // nosemgrep: regex_dos — patterns from the root-owned config, validated as regexes when it is loaded
  ...config.paths.secret_patterns.map((p) => new RegExp(p, 'i')),
];
export const secret = (p) => SECRET.some((r) => r.test(p));

// Secrets IN a text: lib/mask.js; exported here too, next to the rules for paths.
export { mask, containsSecret };

function resolve(filePath) {
  filePath = String(filePath || '').trim();
  if (filePath.startsWith('~/')) filePath = STEWARD_HOME + '/' + filePath.slice(2);
  if (!path.isAbsolute(filePath)) throw httpError('Only full paths (starting with /).', 400);
  let real;
  const refused = () => httpError(`Outside the viewable folders (${VIEW_ROOTS.join(', ')}).`, 403);
  if (secret(filePath)) throw httpError(NOT_SHOWN, 403);
  // Outside the allowlist: 403 even if the path does not exist, so the viewer is no existence oracle for the whole disk.
  // A missing file is judged on its nearest existing parent folder, resolved (a symlink to ~/.ssh does not leak either).
  try { real = fs.realpathSync(filePath); } catch {
    const near = realPath(filePath);
    if (!viewable(near)) throw refused();
    if (secret(near)) throw httpError(NOT_SHOWN, 403);
    throw httpError(`Does not exist: ${filePath}`, 404);
  }
  if (!viewable(real)) throw refused();
  if (secret(filePath) || secret(real)) throw httpError(NOT_SHOWN, 403);
  return { filePath, real, st: fs.statSync(real) };
}

// A directory: its entries (directories first), at most MAX_ITEMS.
function listing(real, base, reply) {
  let names = [];
  try { names = fs.readdirSync(real, { withFileTypes: true }); } catch (e) { return reply.code(403).send({ error: e.message }); }
  const items = names.slice(0, MAX_ITEMS).map((d) => {
    let size = null;
    try { if (d.isFile()) size = fs.statSync(path.join(real, d.name)).size; } catch { /* gone */ }
    return { name: d.name, map: d.isDirectory(), link: d.isSymbolicLink(), size };
  }).sort((a, b) => (Number(b.map) - Number(a.map)) || a.name.localeCompare(b.name));
  return { ...base, kind: 'map', items, more: names.length > MAX_ITEMS };
}
// A regular file: an image (raw on request), binary, or masked text up to MAX_TEXT.
function content(real, st, base, req, reply) {
  const ext = path.extname(real).toLowerCase();
  if (IMAGE[ext]) {
    if (st.size > MAX_IMAGE) return reply.code(413).send({ error: 'Image larger than 8 MB.' });
    if (req.query.raw === '1') return reply.type(IMAGE[ext]).header('Cache-Control', 'private, no-store').send(fs.readFileSync(real));
    return { ...base, kind: 'image' };
  }
  const fd = fs.openSync(real, 'r');
  const buf = Buffer.alloc(Math.min(st.size, MAX_TEXT));
  try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
  if (buf.includes(0)) return { ...base, kind: 'binary' };
  const shortened = st.size > MAX_TEXT;
  // Cut at the limit: without the last, half line, in which a secret may be too short to be recognised.
  const end = shortened ? buf.lastIndexOf('\n') : -1;
  return { ...base, kind: 'text', text: mask((end > 0 ? buf.subarray(0, end + 1) : buf).toString('utf8')), shortened, language: ext.slice(1) || path.basename(real) };
}

// Admin only: the view roots include the home directory with the handoffs, reports and backups of every chat.
// A user reaches their own files through the attachment and export routes of their chats.
export function routes(app, required) {
  const admin = adminOnly(required);
  app.get('/api/file', async (req, reply) => {
    if (!admin(req, reply)) return;
    let r;
    try { r = resolve(req.query.filePath); } catch (e) { return sendError(reply, e); }
    const { filePath, real, st } = r;
    const base = { filePath, real: real !== filePath ? real : undefined, size: st.size, changed: st.mtimeMs };
    if (st.isDirectory()) return listing(real, base, reply);
    if (!st.isFile()) return reply.code(400).send({ error: 'Not a regular file.' });
    return content(real, st, base, req, reply);
  });
}
