// The command `steward` on a fresh installation: a password from a pipe that is not ready yet (over ssh stdin can be
// non-blocking, and readFileSync(0) then fails with EAGAIN), a backup without a backup target, and the certificate line of
// the status page, which reads the file the server uses. Usage: node bin/test-cli-first-use.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('cli-first-use');
const { ok, done } = counter();
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'steward.js');
const certDir = path.join(tmp, 'tls');
fs.mkdirSync(certDir);
// The configuration of a new installation: no backup target.
const conf = path.join(tmp, 'conf');
fs.mkdirSync(conf);
fs.writeFileSync(path.join(conf, 'steward.toml'), `schema = 1\n[auth]\nrp_id = "steward.example.lan"\n[server]\ntls.cert_dir = "${certDir}"\n`);
const env = { ...process.env, STEWARD_CONFIG_DIR: conf };
/** @param {string[]} args @param {number | 'ignore'} stdin */
function cli(args, stdin = 'ignore') {
  const p = spawn(process.execPath, [CLI, ...args], { env, stdio: [stdin, 'pipe', 'pipe'] });
  let out = '';
  p.stdout?.on('data', (d) => { out += d; });
  p.stderr?.on('data', (d) => { out += d; });
  return new Promise((r) => { p.on('close', (code) => r({ code, out })); });
}

// A named pipe opened non-blocking, with a writer that sends the password later.
const fifo = path.join(tmp, 'fifo');
execFileSync('mkfifo', [fifo]);
const read = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
const write = fs.openSync(fifo, 'w');
const adding = cli(['user', 'add', 'alice', '--admin'], read);
fs.closeSync(read);
setTimeout(() => { fs.writeSync(write, 'a-long-password\n'); fs.closeSync(write); }, 1500);
const added = await adding;
ok(added.code === 0 && /User 'alice' \(admin\) added/.test(added.out), 'a password that arrives later on a non-blocking pipe is accepted', added.out.slice(0, 200));

// The server makes the other tables at its first start; loading its modules does the same here.
process.env.STEWARD_CERT = certDir;
const { config } = await import('../lib/config.js');
const { certificateCheck } = await import('../lib/status.js');
await import('../lib/notifications.js');
const made = await cli(['back-up']);
ok(made.code === 0 && /^Created: steward-/m.test(made.out) && /No backup target configured: it stays in /.test(made.out) && !/fail/i.test(made.out), 'a backup without a target is no failure', made.out);
const status = await cli(['status']);
ok(/^Last backup \(on this machine only, no backup target\): steward-/m.test(status.out) && !/Queue/.test(status.out), 'steward status names the local backup and no queue', status.out);

execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '100', '-subj', '/CN=steward.example.lan',
  '-keyout', path.join(certDir, 'privkey.pem'), '-out', path.join(certDir, 'fullchain.pem')], { stdio: 'ignore' });
const line = await certificateCheck();
ok(config.server.tls.cert_dir === certDir && line.state === 'ok' && [99, 100].includes(line.w.d), 'the certificate line needs only fullchain.pem', JSON.stringify(line));
done();
