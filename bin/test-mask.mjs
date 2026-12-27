// Test of the shared secret masking (lib/mask.js): one table with what must go and one with what must stay, cutting after
// masking (report, bug report), command lines (wait watchdog, MCP event), and that hostile text stays fast.
// Every value below is made up. Usage: node bin/test-mask.mjs
import './fixtures/env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';

tempData('mask');
const { ok, done } = counter();
const { mask, containsSecret, maskArgs, argsLine } = await import('../lib/mask.js');

// ---------- the table ----------
const P = 'hunter2secret1', KEY44 = `oK56DE9Ue9zK76rAc8pBl6opph+1v36lm7cXXsQKrQM${'='}`;
const long = (n) => 'aB3dE5fG7hJ9'.repeat(10).slice(0, n);
/** @type {[string, string][]} text → the part that may not be left */
const GOES = [
  [`password: ${P}`, P], [`DB_PASSWORD=${P}`, P], ['MYSQL_ROOT_PASSWORD=Zx81kkqp', 'Zx81kkqp'], [`TELEGRAM_BOT_TOKEN=123456:${long(20)}`, long(20)],
  ['INFLUX_TOKEN=abc123def456ghi789', 'abc123def'], ['auth_token: abcdef123456', 'abcdef123456'], ['refresh_token: 1//0gAbcdefg12345', '0gAbcdefg'], // gitleaks:allow (made-up value)
  ['SECRET_KEY=abc123def456ghi789', 'abc123def'], [`aws_secret_access_key = ${long(40)}`, long(40)], ['X_API_KEY=abc123def456', 'abc123def'], // gitleaks:allow (made-up value)
  [`PrivateKey = ${KEY44}`, KEY44.slice(0, 20)], [`PresharedKey = ${KEY44}`, KEY44.slice(0, 20)], [`botToken: "${long(16)}"`, long(16)], [`SMTP_PASS=${P}`, P],
  [`'password' => '${P}'`, P], ['password="abc1,def2;ghi3"', 'def2'], [`{"password":"${P}"}`, P], [JSON.stringify({ msg: JSON.stringify({ password: P }) }), P],
  [JSON.stringify({ a: JSON.stringify({ b: JSON.stringify({ token: P }) }) }), P], [`The new password is ${P}, works.`, P], [`Het wachtwoord is ${P}`, P],
  [`https://deploy:${P}@git.example.lan/repo.git`, P], ['https://u:p@ss1@git.example.lan/', 'ss1'], [`redis://:${P}@cache:6379/0`, P], [`https://${long(40)}@git.example.lan/r.git`, long(40)],
  [`machine git.example.lan login deploy password ${P}`, P], ['machine git.example.lan\n  login deploy\n  password onlyletters', 'onlyletters'], [`login deploy password ${P}`, P], [`  password ${P}\n`, P],
  [`//registry.npmjs.org/:_authToken=npm_${long(36)}`, long(20)], [`npm_${long(36)}`, long(20)],
  ['Authorization: Basic ZGVwbG95OnMzY3IzdA==', 'ZGVwbG95'], ['Authorization: Bearer abc12345', 'abc12345'], ['"authorization":"token 0123abcd4567"', '0123abcd'], [`Bearer ${long(24)}`, long(24)], [`bearer ${long(24)}`, long(24)],
  [`Cookie: a=1; __Host-steward=${long(43)}; b=${long(20)}`, long(20)], [`Set-Cookie: sid=${long(30)}; HttpOnly`, long(30)],
  [`sshpass -p ${P} ssh root@host`, P], ["sshpass -p 'two words' ssh host", 'two words'], ['sshpass -pletters ssh host', 'letters'], [`curl -u admin:${P} https://host/`, P], [`curl -sSu "admin:${P}" https://host/`, P], ['curl https://host/ --user admin:letters', 'letters'],
  [`mysql -u root -p${P} db`, P], [`mysqldump --single-transaction -p'${P}' db`, P], [`tool --password ${P}`, P], [`tool --api-key ${P}`, P], [`openssl rsa -passin pass:${P}`, P],
  [`ghp_${long(36)}`, long(36)], [`github_pat_${long(40)}`, long(40)], [`sk-ant-${long(40)}`, long(40)], [`sk-proj-${long(40)}`, long(40)], [`xoxb-${long(30)}`, long(30)], [`glpat-${long(20)}`, long(20)],
  [`AIza${long(35)}`, long(35)], [`AKIA${'ABCD2345'.repeat(2)}`, 'ABCD2345'], [`eyJ${long(20)}.${long(30)}.${long(20)}`, long(20)], [`bot 123456789:${long(35)} x`, long(35)],
  ['-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----', 'abc'], ['-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc\n-----END PGP PRIVATE KEY BLOCK-----', 'abc'], ['-----BEGIN RSA PRIVATE KEY-----\nMIIabc', 'MIIabc'], // gitleaks:allow (made-up value)
];
const left = GOES.filter(([t, s]) => mask(t).includes(s) || !containsSecret(t));
ok(!left.length, `${GOES.length} forms of a secret are masked`, left.map(([t]) => t).join(' | '));
const STAYS = [
  'token: VM.PowerMgmt', 'max_tokens: 4096', '"total_tokens": 123456', 'tokens: 1234567 (5 h)', 'password: see the vault', 'password: ***', 'the password was changed on 2026-12-25', 'secrets (12 files)',
  'Mask DB_PASSWORD=, URLs with a password, Basic, netrc, WireGuard keys, sshpass -p, curl -u.', '`sshpass -p`, `curl -u` and `mysql -p`', 'sshpass -p "$PW" ssh host', 'sshpass -p <password> ssh host', 'curl -u "$USER:$PASS" https://h/', 'curl -u user:<password> https://h/', 'curl -u user:$PASS https://h/',
  'https://user:<password>@host/', 'https://user:$PASS@host/', 'https://user:***@host/', 'https://git.example.lan:3000/a@b', 'ssh://git@host:22/x.git', 'http://[::1]:3000/', 'Basic authentication', 'Basic understanding', 'Authorization: Bearer <token>', 'Authorization: Bearer $TOKEN', 'login with password authentication',
  'docker run --user 1000:1000 image', 'mkdir -p /srv/mysql/data1', 'token_file = "/etc/steward/token1"', 'commit 98f20c5da7742b4546dbce9faba1aca12a8f5368', 'PATCH_SHA256=69bd00c099a06a282c228f52d39c5086aae1e4291d6359e7fe84908a17899a80',
  'task-0123456789-abcdefghijkl', 'disk-steward-audit-long-name-x1', 'Set-Cookie: sid=; Max-Age=0; HttpOnly', 'npm_config_registry', 'chat 8b7a5a50-1c1c-4a8e-9c55-0a1b2c3d4e5f', '192.0.2.1:3000 20261226T101010',
];
const gone = STAYS.filter((t) => mask(t) !== t);
ok(!gone.length, `${STAYS.length} harmless lines stay as they are`, gone.map((t) => `${t} → ${mask(t)}`).join(' | '));
ok(GOES.every(([t]) => mask(mask(t)) === mask(t)), 'a masked text no longer counts as holding a secret');
ok(mask(null) === '' && mask(undefined) === '' && mask(12) === '12', 'mask: no text');

// ---------- command lines ----------
const args = (...a) => maskArgs(a).join(' ');
ok(args('npx', '-y', 'server', '--api-key=abc') === 'npx -y server --api-key=***' && args('x', '--token', 'abc') === 'x --token ***' && args('env', 'API_KEY=abc', 'x') === 'env API_KEY=*** x', 'maskArgs: the name of an argument is enough, whatever the value looks like');
ok(args('sshpass', '-p', 'two words', 'ssh', 'h') === 'sshpass -p *** ssh h' && args('/usr/bin/sshpass', '-pabc', 'ssh') === '/usr/bin/sshpass -p*** ssh' && args('curl', '-u', 'me:abc', 'https://h/') === 'curl -u me:*** https://h/', 'maskArgs: sshpass -p and curl -u');
ok(args('x', '--header', 'X-Api-Key: abc') === 'x --header X-Api-Key: ***' && args('x', 'https://h/mcp?key=abc&a=1') === 'x https://h/mcp?key=***&a=1', 'maskArgs: a header and a key in the address');
ok(args('mkdir', '-p', '/x', '--max-tokens', '4096') === 'mkdir -p /x --max-tokens 4096', 'maskArgs: other arguments stay');
const line = argsLine(['bash', '-c', 'curl -H "Authorization: Bearer abc" https://u:pw@h/ ; sshpass -p abc ssh h ; login password abc']);
ok(!/abc|pw@/.test(line) && line.includes('sshpass -p ***'), 'argsLine: also inside a script argument (Bearer, address, sshpass, password)', line);
const { cleanArgs } = await import('../lib/workplan/wait-proc.js');
ok(!/abc/.test(cleanArgs(['curl', '-H', 'Authorization: Bearer abc'])) && !/abc/.test(cleanArgs(['curl', '-u', 'me:abc'])) && !/abc/.test(cleanArgs(['x', `${'y'.repeat(390)} token=abc`])), 'wait watchdog: Bearer, curl -u, and masked before the cut');

// ---------- mask first, then cut ----------
const { short } = await import('../lib/report.js');
const tok = long(40);
const cutAt = (n) => short(`${'x'.repeat(n)} token=${tok}`, n + 17); // the cut falls 10 characters into the token
ok(!cutAt(583).includes(tok.slice(0, 4)), 'report: a token on the cut is masked, not left half', cutAt(583).slice(-40));
ok(!short({ data: JSON.stringify({ password: P }) }, 400).includes(P), 'report: a secret in JSON inside an event');
const issues = await import('../lib/issues.js');
const context = await issues.bugContext({ errors: [`${'x'.repeat(483)} token=${tok}`] });
ok(!context.includes(tok.slice(0, 4)) && context.includes('token=***'), 'bug report: the same', context.slice(-60));
const { sanitizeBashEditDiff } = await import('../lib/bash-edit-diff.js');
const [d] = sanitizeBashEditDiff({ file_path: '/x/a.txt', old_string: `${'x'.repeat(19983)} token=${tok}`, new_string: '' });
ok(!d.old_string.includes(tok.slice(0, 4)), 'diff of a Bash edit: the same');

// ---------- what leaves the machine: Home Assistant (phone, Telegram) ----------
const got = [];
const ha = http.createServer((req, res) => { let b = ''; req.on('data', (x) => { b += x; }); req.on('end', () => { got.push(JSON.parse(b)); res.end('{}'); }); });
await new Promise((r) => ha.listen(0, '127.0.0.1', () => r(null)));
const { config } = await import('../lib/config.js');
const tokenFile = path.join(String(process.env.STEWARD_DATA), 'ha');
fs.writeFileSync(tokenFile, 'x');
Object.assign(config.notify.ha, { active: true, url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (ha.address()).port}`, script: 's', token_file: tokenFile });
const notifications = await import('../lib/notifications.js');
await notifications.reportHA(`Nightly password: ${P}`, `Done. The new password: ${P} works. ${'x'.repeat(820)} token=${tok}`);
ha.close();
ok(got.length === 1 && got[0].title === 'Nightly password: ***' && got[0].text.startsWith('Done. The new password: *** works.') && !JSON.stringify(got).includes(tok.slice(0, 4)) && got[0].text.length <= 900, 'Home Assistant: title and text are masked before they are cut', JSON.stringify(got).slice(0, 120));

// ---------- hostile text ----------
const units = ['token', 'token=', 'token=.', 'token = "', 'password is ', '-eyJ', 'eyJaaaaaaaaa.', '-sk-', 'curl ', 'curl -u ', 'mysql ', 'mysql -', 'login a password ', 'machine a login b password ', 'a://', 'http://a:', 'Basic aaaa', 'cookie:a=', ' ', '\n', '--a-a-a-', '-----BEGIN ', 'authorization: basic ', "sshpass -p '", '123456789:', '\\', '\0'];
const slow = units.map((u) => { const s = u.repeat(Math.ceil(100000 / u.length)); const t = performance.now(); mask(s); return { u, ms: performance.now() - t }; }).sort((a, b) => b.ms - a.ms)[0];
ok(slow.ms < 500, 'every pattern stays linear on 100 kB of its own beginnings', `${slow.ms.toFixed(0)} ms for ${JSON.stringify(slow.u)}`);
done();
