// The address the browser uses (lib/site-origin.js, #920): auth.origin, else that of server.public_url, port
// included, else https://<rp_id>; and the login, a channel link and the CLI use the same one. Usage: node bin/test-site-origin.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter, tempData } from './fixtures/harness.mjs';

const tmp = tempData('site-origin');
const { ok, done } = counter();
const { siteOrigin } = await import('../lib/site-origin.js');
const rp = 'steward.example.lan';
for (const [name, origin, url, want] of /** @type {[string, string | null, string | null, string][]} */ ([
  ['only rp_id', null, null, `https://${rp}`],
  ['public_url on 443', null, `https://${rp}`, `https://${rp}`],
  ['public_url with :443', null, `https://${rp}:443/`, `https://${rp}`],
  ['public_url on another port', null, `https://${rp}:8443`, `https://${rp}:8443`],
  ['public_url with a slash and a path', null, `https://${rp}:8443/steward/`, `https://${rp}:8443`],
  ['public_url in capitals', null, 'https://Steward.Example.LAN:8443', `https://${rp}:8443`],
  ['public_url below rp_id', null, `https://web.${rp}:8443`, `https://web.${rp}:8443`],
  ['auth.origin wins', `https://${rp}:9443`, `https://${rp}:8443`, `https://${rp}:9443`],
  ['public_url with another name', null, 'https://other.example.lan:8443', `https://${rp}`],
  ['public_url that only ends like rp_id', null, `https://evil${rp}:8443`, `https://${rp}`],
  ['public_url without TLS', null, `http://${rp}:8080`, `https://${rp}`],
])) {
  const got = siteOrigin({ auth: { rp_id: rp, origin }, server: { public_url: url } });
  ok(got === want, `#920 ${name}`, `${got}`);
}
ok(siteOrigin({ auth: { rp_id: null, origin: null }, server: { public_url: null } }) === '', '#920 nothing configured: no address');

// The whole of Steward on port 8443, from a configuration file without auth.origin.
const conf = path.join(tmp, 'config');
fs.cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'config'), conf, { recursive: true });
const file = path.join(conf, 'steward.toml');
fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(`public_url = "https://${rp}"`, `public_url = "https://${rp}:8443"`));
const env = { ...process.env, STEWARD_CONFIG_DIR: conf, STEWARD_DATA: path.join(tmp, 'data') };
fs.mkdirSync(env.STEWARD_DATA);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = (...a) => spawnSync(process.execPath, a, { encoding: 'utf8', env, cwd: root, timeout: 30_000 });
const login = node('--input-type=module', '-e', "const { ORIGIN } = await import('./lib/auth.js'); console.log('ORIGIN', ORIGIN); process.exit(0);");
ok(login.stdout.includes(`ORIGIN https://${rp}:8443\n`), '#920 the login accepts the address with the port', login.stdout.slice(-200) + login.stderr.slice(-200));
node('--input-type=module', '-e', "const { db } = await import('./lib/db.js'); await import('./lib/auth.js'); db.prepare(\"INSERT INTO users (name, password, created, role) VALUES ('anna', 'x', 1, 'admin')\").run(); process.exit(0);");
const enrol = node('bin/steward.js', 'user', 'passkey-enroll', 'anna');
ok(enrol.stdout.includes(`at https://${rp}:8443 and`), '#920 steward user passkey-enroll names the address with the port', enrol.stdout.slice(-300) + enrol.stderr.slice(-300));
done();
