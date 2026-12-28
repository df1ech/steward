// Imported first by every bin/test-*.mjs: the fixture config and a temporary data folder, so a test never reads
// /etc/steward or touches the live database. A test may set its own STEWARD_DATA afterwards (before importing lib/).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeProblem } from './node-guard.mjs';
import { KEEP_ENV } from './keep-env.mjs';
import { allowFreedoms } from './freedoms.mjs';

const engines = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8')).engines?.node;
const problem = nodeProblem(process.version, engines);
if (problem) { console.error(`FAIL ${problem}`); process.exit(2); }

// A file started on its own gets the same closed environment as under the runner (#888): no STEWARD_* setting of the
// caller and a throwaway home. A process that a test starts itself keeps what that test gave it.
if (!process.env.TEST_ENV_READY) {
  process.env.TEST_ENV_READY = '1';
  const keep = [...KEEP_ENV, 'STEWARD_DATA', 'STEWARD_INTERN', 'STEWARD_PERMISSION', 'STEWARD_TTYD'];
  for (const name of Object.keys(process.env)) if (name.startsWith('STEWARD_') && !keep.includes(name)) delete process.env[name];
  const home = os.userInfo().homedir;
  if (path.resolve(os.homedir()) === path.resolve(home)) {
    process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(home, '.cache', 'ms-playwright');
    const throwaway = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-test-home-'));
    process.env.HOME = throwaway;
    process.on('exit', () => fs.rmSync(throwaway, { recursive: true, force: true }));
  }
}

process.env.STEWARD_CONFIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'config');
// A test must never land on live state: an empty value or one pointing at the live data/runtime folders is replaced by
// a temporary one. An explicit temporary path (e.g. a subprocess test) stays untouched.
const under = (p, ...roots) => roots.some((r) => p === r || p.startsWith(r + '/'));
const d = process.env.STEWARD_DATA;
if (!d || under(path.resolve(d), '/var/lib/steward', '/opt/steward')) process.env.STEWARD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-test-data-'));
{ const dir = process.env.STEWARD_DATA; if (fs.existsSync(dir) && !fs.readdirSync(dir).length) allowFreedoms(dir); }
// Sockets default to /run/steward (the live ones) when unset, so they always get pinned inside the temporary data folder.
for (const [name, file] of [['STEWARD_INTERN', 'intern.sock'], ['STEWARD_PERMISSION', 'permission.sock'], ['STEWARD_TTYD', 'ttyd.sock']]) {
  const v = process.env[name];
  if (!v || under(path.resolve(v), '/run/steward')) process.env[name] = path.join(process.env.STEWARD_DATA, file);
}
delete process.env.CREDENTIALS_DIRECTORY;
