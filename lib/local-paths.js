// Read permissions of the local model = allowlist.
// Read, Grep and Glob are only allowed inside ALLOWED, on the resolved path (realpath: symlinks and '..' do not
// count), and never on a secret file. Grep on a folder is only allowed if there is no secret file or
// symlink pointing outside under that folder (otherwise ripgrep would read it too): then refuse with the advice to take a subfolder or a single file.
// Glob only returns names and is therefore allowed in every permitted folder. Used by the PreToolUse hook
// (bin/local-path-hook.mjs) and as a second lock in decide() (lib/agent/approvals.js).
import fs from 'node:fs';
import path from 'node:path';
import { MEMORY_DIR, PLANS_DIR, BACKUPS_DIR, ANALYSIS_DIR, WORKDIR, STEWARD_HOME, isInside } from './paths.js';
import { config, APP_DIR } from './config.js';

export const ALLOWED = [
  MEMORY_DIR,
  PLANS_DIR,
  BACKUPS_DIR,
  APP_DIR,
  ANALYSIS_DIR,
];

// Individual secret files and folders within the permitted trees. The site's own list is paths.secret_globs (relative to
// paths.backups; a trailing * = every name that starts with it); pfsense-config-* are Steward's own fallback copies.
const SITE_SECRETS = config.paths.secret_globs.map((g) => `${BACKUPS_DIR}/${g}`);
const SECRET_PATH = [...SITE_SECRETS.filter((g) => !g.endsWith('*')), path.join(APP_DIR, 'data'), path.join(APP_DIR, '.env')];
const SECRET_PREFIX = [`${BACKUPS_DIR}/pfsense-config-`, ...SITE_SECRETS.filter((g) => g.endsWith('*')).map((g) => g.slice(0, -1))];
// By name (base name or a path component), case-insensitive.
const SECRET_NAME = [
  /^\.env(\..*)?$/i, /\.env$/i, /credential/i, /secret/i, /sleutel/i, /passw/i, /token(s)?\.(json|txt)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)/i, /^authorized_keys/i, /^known_hosts/i, /keystore/i,
  /\.(key|pem|p12|pfx|jks|der|crt|csr|kdbx|gpg|asc|ovpn)$/i,
  /\.(db|sqlite|sqlite3|db-wal|db-shm|db-journal)$/i, // DB copies (chats, possibly with pasted secrets)
  /\.(tar|tgz|gz|zip|7z|xz|bz2|zst|unf|apk|aab)$/i, // archives and backups: content cannot be checked
  /^config\.xml$/i, /^telegraf.*\.conf$/i, /^secrets\.ya?ml$/i,
];
const SECRET_MAP = new Set(['.ssh', '.gnupg', '.storage', 'secrets', '.credentials']);
// npm packages are public, and test keys, archives and words such as "token" are ordinary file names in them: below
// node_modules only the names that always hold someone's own secret count.
const SECRET_IN_PACKAGE = /^(\.env(\..*)?|id_(rsa|ed25519|ecdsa|dsa)(\..*)?|authorized_keys|known_hosts|\.netrc|\.npmrc|\.git-credentials|\.ssh|\.gnupg|\.credentials)$/i;

export const allowed = (real) => ALLOWED.some((w) => isInside(real, w));

// Site-specific secret names and paths (paths.secret_patterns), on the full path.
// nosemgrep: regex_dos — patterns from the root-owned config, validated as regexes when it is loaded
const SITE_PATTERNS = config.paths.secret_patterns.map((p) => new RegExp(p, 'i'));
export function isSecret(real) {
  if (SITE_PATTERNS.some((r) => r.test(real))) return true;
  if (SECRET_PATH.some((g) => isInside(real, g))) return true;
  if (SECRET_PREFIX.some((v) => real.startsWith(v))) return true;
  const share = real.split('/');
  if (share.some((d) => SECRET_MAP.has(d))) return true;
  return SECRET_NAME.some((r) => r.test(share[share.length - 1]));
}

// Resolved path; if it does not exist (yet), resolve the nearest existing parent folder.
export function realPath(p, cwd = WORKDIR) {
  let abs = path.resolve(cwd || WORKDIR, String(p || '.').replace(/^~(?=\/|$)/, STEWARD_HOME));
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(abs), ...rest.reverse()); } catch { /* further up */ }
    const above = path.dirname(abs);
    if (above === abs) return abs;
    rest.push(path.basename(abs));
    abs = above;
  }
}

// Is there a secret file or a symlink pointing outside/to a secret under this folder? Cached briefly. The walk runs
// inside a permission decision on the event loop, so it is capped by entries and by time: a folder that is too large
// to check counts as containing a secret (take a subfolder or a single file instead).
const SECRET_CACHE_MS = 60_000;
const SCAN_MAX = 20_000;
const SCAN_MS = 120; // an app folder with its node_modules takes about 40 ms
const cache = new Map();
export function firstSecretBelow(map, { max = SCAN_MAX, ms = SCAN_MS } = {}) {
  const key = max === SCAN_MAX ? map : `${map}\0${max}`;
  const c = cache.get(key);
  if (c && Date.now() - c.t < SECRET_CACHE_MS) return c.v;
  const found = walkForSecret(map, max, Date.now() + ms);
  cache.set(key, { t: Date.now(), v: found });
  return found;
}
// Depth-first over the folder: the first secret entry, '<map> (too large to check)' past max entries or the deadline, or null.
function walkForSecret(map, max, until) {
  let n = 0;
  const stack = [{ d: map, inPackage: map.split('/').includes('node_modules') }];
  while (stack.length) {
    const { d, inPackage } = stack.pop();
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const it of items) {
      if (++n > max || (n % 256 === 0 && Date.now() > until)) return `${map} (too large to check)`;
      const p = `${d}/${it.name}`;
      const found = secretEntry(p, it, inPackage);
      if (found) return found;
      if (!it.isSymbolicLink() && it.isDirectory()) stack.push({ d: p, inPackage: inPackage || it.name === 'node_modules' });
    }
  }
  return null;
}
// A secret, or a symlink to outside the read permissions or to a secret: → the path to report, or null.
function secretEntry(p, it, inPackage) {
  if (inPackage ? SECRET_IN_PACKAGE.test(it.name) || SITE_PATTERNS.some((r) => r.test(p)) : isSecret(p)) return p;
  if (!it.isSymbolicLink()) return null;
  let target;
  try { target = fs.realpathSync(p); } catch { return null; } // dead link: nothing to read
  return !allowed(target) || isSecret(target) ? p : null;
}

const SHORT = `The local model may only read in: ${ALLOWED.join(', ')} (without secret files).`;

// null = allowed; otherwise the reason for the refusal (short, for the model).
export function check(tool, input = {}, cwd = WORKDIR) {
  if (!['Read', 'Grep', 'Glob'].includes(tool)) return null; // other tools: normal permission route
  const raw = tool === 'Read' ? input.file_path : input.path;
  if (tool === 'Read' && !raw) return 'Read without file_path.';
  const pattern = patternProblem(tool, input);
  if (pattern) return pattern;
  const real = realPath(raw || cwd, cwd);
  if (!allowed(real)) return `Denied: ${real} is outside the read permissions. ${SHORT}`;
  if (isSecret(real)) return `Denied: ${real} is a secret file (or lies in a secret directory).`;
  return tool === 'Grep' ? grepSecret(real) : null;
}
// A Glob pattern or Grep glob must stay below the given path: no absolute path, no '..'.
function patternProblem(tool, input) {
  for (const field of tool === 'Glob' ? ['pattern'] : tool === 'Grep' ? ['glob'] : []) {
    const v = String(input[field] || '');
    if (/(^|[/\\])\.\.([/\\]|$)/.test(v) || v.startsWith('/') || v.startsWith('~')) return `${tool}: ${field} must not contain an absolute path or '..'; give the directory via path. ${SHORT}`;
  }
  return null;
}
// Grep over a directory with a secret somewhere below it is refused.
function grepSecret(real) {
  let st;
  try { st = fs.statSync(real); } catch { return null; } // does not exist: the tool reports that itself
  if (!st.isDirectory()) return null;
  const g = firstSecretBelow(real);
  return g ? `Denied: Grep over ${real} would also search secret files (e.g. ${path.relative(real, g) || g}). Grep a subdirectory or a single file.` : null;
}
