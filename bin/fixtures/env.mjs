// Imported first by every bin/test-*.mjs: the fixture config and a temporary data folder, so a test never reads
// /etc/steward or touches the live database. A test may set its own STEWARD_DATA afterwards (before importing lib/).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeProblem } from './node-guard.mjs';

const engines = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8')).engines?.node;
const problem = nodeProblem(process.version, engines);
if (problem) { console.error(`FAIL ${problem}`); process.exit(2); }

process.env.STEWARD_CONFIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'config');
// A test must never land on live state: an empty value or one pointing at the live data/runtime folders is replaced by
// a temporary one. An explicit temporary path (e.g. a subprocess test) stays untouched.
const under = (p, ...roots) => roots.some((r) => p === r || p.startsWith(r + '/'));
const d = process.env.STEWARD_DATA;
if (!d || under(path.resolve(d), '/var/lib/steward', '/opt/steward')) process.env.STEWARD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-test-data-'));
// Sockets default to /run/steward (the live ones) when unset, so they always get pinned inside the temporary data folder.
for (const [name, file] of [['STEWARD_INTERN', 'intern.sock'], ['STEWARD_PERMISSION', 'permission.sock'], ['STEWARD_TTYD', 'ttyd.sock']]) {
  const v = process.env[name];
  if (!v || under(path.resolve(v), '/run/steward')) process.env[name] = path.join(process.env.STEWARD_DATA, file);
}
delete process.env.CREDENTIALS_DIRECTORY;
