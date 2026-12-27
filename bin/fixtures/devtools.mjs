// Finds a developer tool that is not a dependency of the app. The gate starts with a bare PATH (no /usr/local/bin), so
// the usual install places are tried too (#467). → the real path, or null.
import fs from 'node:fs';
import path from 'node:path';

const PLACES = ['/usr/local/bin', '/opt/devtools/node_modules/.bin'];

export function findTool(name, variable) {
  if (process.env[variable]) return fs.existsSync(process.env[variable]) ? fs.realpathSync(process.env[variable]) : null;
  for (const dir of [...String(process.env.PATH || '').split(path.delimiter).filter(Boolean), ...PLACES]) {
    const p = path.join(dir, name);
    try { fs.accessSync(p, fs.constants.X_OK); return fs.realpathSync(p); } catch { /* not here */ }
  }
  return null;
}
