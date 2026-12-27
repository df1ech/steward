// Path completion for @-mentions in the composer (#98): names inside the folders the local model may read
// (lib/local-paths.js ALLOWED), never secret files, never anything that resolves outside those folders. Names only, no content.
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED, allowed, isSecret, realPath } from './local-paths.js';
import { adminOnly } from './roles.js';

const MAX_ITEMS = 30;
const MAX_QUERY = 500;

// One entry of a folder as a result, or null when it is secret or resolves outside the allowlist.
function entry(dir, name) {
  const full = path.join(dir, name);
  try {
    const real = fs.realpathSync(full);
    if (!allowed(real) || isSecret(full) || isSecret(real)) return null;
    const isDir = fs.statSync(real).isDirectory();
    return { path: isDir ? `${full}/` : full, dir: isDir };
  } catch { return null; }
}

export function listPaths(query) {
  const q = String(query ?? '').slice(0, MAX_QUERY);
  if (q.includes('\0')) return [];
  if (q === '' || q === '/') return ALLOWED.filter((d) => fs.existsSync(d) && !isSecret(d)).map((p) => ({ path: `${p}/`, dir: true }));
  const slash = q.lastIndexOf('/');
  const base = slash >= 0 ? q.slice(slash + 1).toLowerCase() : '';
  const dir = realPath(slash >= 0 ? q.slice(0, slash + 1) : '/');
  if (!allowed(dir) || isSecret(dir)) return [];
  let names;
  try { names = fs.readdirSync(dir).sort(); } catch { return []; }
  const shown = names.filter((n) => (base ? n.toLowerCase().startsWith(base) : !n.startsWith('.')));
  return shown.map((n) => entry(dir, n)).filter(Boolean).slice(0, MAX_ITEMS);
}

export function routes(app, required) {
  const admin = adminOnly(required);
  app.get('/api/mention/paths', async (req, reply) => (admin(req, reply) ? { items: listPaths(req.query?.q) } : reply));
}
