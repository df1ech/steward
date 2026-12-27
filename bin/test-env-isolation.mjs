// Proves bin/fixtures/env.mjs never lets a test reach the live data folder or sockets (issue #1).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const env = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'env.mjs');
const run = (extra) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
  `await import(${JSON.stringify(env)}); const e=process.env; console.log(JSON.stringify({d:e.STEWARD_DATA,i:e.STEWARD_INTERN,p:e.STEWARD_PERMISSION,c:e.STEWARD_CONFIG_DIR}))`],
  { env: { PATH: process.env.PATH, TMPDIR: os.tmpdir(), ...extra }, encoding: 'utf8' }));
let bad = 0;
const check = (name, ok) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); };
const tmp = os.tmpdir();
const live = { STEWARD_DATA: '/var/lib/steward', STEWARD_INTERN: '/run/steward/intern.sock', STEWARD_PERMISSION: '/run/steward/permission.sock', STEWARD_CONFIG_DIR: '/etc/steward' };
for (const [name, r] of [['empty env', run({})], ['live paths', run(live)]]) {
  check(`${name}: data under tmp`, r.d.startsWith(tmp + '/steward-test-data-'));
  check(`${name}: sockets inside data`, r.i === path.join(r.d, 'intern.sock') && r.p === path.join(r.d, 'permission.sock'));
  check(`${name}: config is the fixture`, r.c.endsWith('bin/fixtures/config'));
}
const own = run({ STEWARD_DATA: '/tmp/own-x', STEWARD_INTERN: '/tmp/own-x/i.sock', STEWARD_PERMISSION: '/tmp/own-x/p.sock' });
check('explicit tmp paths unchanged', own.d === '/tmp/own-x' && own.i === '/tmp/own-x/i.sock' && own.p === '/tmp/own-x/p.sock');
process.exit(bad ? 1 : 0);
