#!/usr/bin/env node
// Dependency vulnerability scan (#82, lib/dep-scan.js) on fixed npm audit outputs (bin/fixtures/npm-audit/): a report is
// parsed into findings, the ledger accepts a finding only until it expires, an unreachable registry or broken output is
// "not run" and never "clean", the status line follows, and the routes are admin-only.
// Usage: node bin/test-dep-scan.mjs   (throwaway config with [dep_scan] on, fake npm, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = (n) => fs.readFileSync(path.join(HERE, 'fixtures', 'npm-audit', `${n}.json`), 'utf8');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
if (process.env.TEST_DEP_OFF) {
  // The fixture config without [dep_scan]: off by default, nothing contacts the registry.
  const ds = await import('../lib/dep-scan.js');
  const { config } = await import('../lib/config.js');
  ok(config.dep_scan.enabled === false, 'off by default');
  ok(ds.check().state === 'ok' && /^off/.test(ds.check().text), 'status line says off (not clean)', JSON.stringify(ds.check()));
  const { makeUser } = await import('./fixtures/harness.mjs');
  const { db } = await import('../lib/db.js');
  const auth = await import('../lib/auth.js');
  const { default: Fastify } = await import('fastify');
  const app = Fastify();
  ds.routes(app, { required: auth.required });
  await app.ready();
  const admin = makeUser(db, 'a0', 'admin');
  const r = await app.inject({ method: 'POST', url: '/api/dep-scan/run', headers: { cookie: admin.cookie }, remoteAddress: '127.0.0.1' });
  ok(r.statusCode === 409 && db.prepare('SELECT COUNT(*) n FROM dep_scan_runs').get().n === 0, 'off: even an admin cannot start a scan (409), nothing ran');
  await app.close();
  console.log(`\n${good} OK, ${bad} FAIL`);
  process.exit(bad ? 1 : 0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-scan-test-'));
const conf = path.join(tmp, 'config');
const ledgerFile = path.join(tmp, 'accepted.json');
fs.cpSync(process.env.STEWARD_CONFIG_DIR, conf, { recursive: true });
fs.appendFileSync(path.join(conf, 'steward.toml'), `\n[dep_scan]\nenabled = true\nnpm = "/nonexistent/npm"\naccepted_file = "${ledgerFile}"\n`);
process.env.STEWARD_CONFIG_DIR = conf;
process.env.STEWARD_DATA = path.join(tmp, 'data');

const ds = await import('../lib/dep-scan.js');
const { db } = await import('../lib/db.js');
const NOW = Date.parse('2027-01-10T12:00:00Z');
const ledger = (accepted) => fs.writeFileSync(ledgerFile, JSON.stringify({ accepted }));
// A fake exec as lib/exec.js run(): npm audit exits 1 when it finds something.
const lastCall = { cmd: '', args: [] };
const exec = (stdout, extra = {}) => async (cmd, args) => { Object.assign(lastCall, { cmd, args }); return { stdout, stderr: '', code: 1, timedOut: false, error: null, ...extra }; };

// A fake OSV: no network in the test.
/** @type {() => any} */
let osv = () => ({ ok: true, status: 200, json: async () => ({}) });
const osvCalls = [];
globalThis.fetch = /** @type {any} */ (async (url, init) => { osvCalls.push({ url, body: JSON.parse(init.body) }); return osv(); });

// ---------- parsing ----------
let p = ds.parseAudit(FIX('findings'));
ok(p.ran && p.findings.length === 2, 'the report gives 2 findings (the "via" string of example-web is not a separate advisory)', JSON.stringify(p.findings.map((f) => f.id)));
const high = p.findings.find((f) => f.package === 'example-parser');
ok(high?.id === 'GHSA-c2r3-4m5p-6q7v' && high.severity === 'high' && high.range === '<2.3.1', 'id from the advisory URL, severity and range', JSON.stringify(high));
p = ds.parseAudit(FIX('clean'));
ok(p.ran && p.findings.length === 0, 'a clean report: ran, no findings');
for (const [what, out] of [['registry unreachable (error object)', FIX('offline')], ['empty output', ''], ['no JSON', 'npm ERR! network'], ['another format', '{"advisories":{}}'], ['report without metadata', '{"auditReportVersion":2,"vulnerabilities":{}}']]) {
  const r = ds.parseAudit(out);
  ok(!r.ran && r.findings.length === 0 && r.reason, `not run: ${what}`, r.reason);
}
ok(/ENOTFOUND/.test(ds.parseAudit(FIX('offline')).reason), 'the reason names the network error');

// ---------- the ledger ----------
ledger([
  { id: 'GHSA-c2r3-4m5p-6q7v', package: 'example-parser', reason: 'not reachable: only parses our own config', expires: '2027-02-01' },
  { id: 'GHSA-g8h9-j2x3-w4f5', reason: 'no fix yet', expires: '2027-01-01' },
  { id: 'GHSA-xxxx', reason: '', expires: '2027-05-01' },
  { id: 'GHSA-yyyy', reason: 'forever?' },
]);
const L = ds.readLedger(ledgerFile);
ok(L.entries.length === 2 && L.errors.length === 2, 'entries without a reason or expiry date are ignored and reported', JSON.stringify(L.errors));
let e = ds.evaluate(ds.parseAudit(FIX('findings')), L, NOW);
ok(e.findings.find((f) => f.package === 'example-parser').status === 'accepted', 'an accepted finding before its expiry date');
ok(e.findings.find((f) => f.package === 'example-log').status === 'expired', 'an acceptance past its date counts as open (expired)');
ok(e.state === 'warn' && e.open === 1 && e.expired === 1, 'high accepted + moderate expired → warn', JSON.stringify({ s: e.state, o: e.open }));
e = ds.evaluate(ds.parseAudit(FIX('findings')), L, Date.parse('2027-02-02T00:00:00Z'));
ok(e.state === 'error', 'after the expiry of the high acceptance → error');
ok(ds.evaluate(ds.parseAudit(FIX('findings')), { entries: [{ id: 'GHSA-c2r3-4m5p-6q7v', package: 'other-package', reason: 'x', expires: Date.parse('2030-01-01') }], errors: [] }, NOW).findings.find((f) => f.package === 'example-parser').status === 'open', 'an acceptance for another package does not count');
ok(ds.evaluate(ds.parseAudit(FIX('clean')), { entries: [], errors: [] }, NOW).state === 'ok', 'clean report, clean ledger → ok');
ok(ds.evaluate(ds.parseAudit(FIX('clean')), L, NOW).state === 'warn', 'a broken ledger entry is a warning even without findings');
ok(ds.evaluate(ds.parseAudit(FIX('offline')), { entries: [], errors: [] }, NOW).state === 'not-run', 'offline → not-run, never ok');
ok(ds.readLedger(path.join(tmp, 'missing.json')).entries.length === 0 && ds.readLedger(path.join(tmp, 'missing.json')).errors.length === 0, 'no ledger file = nothing accepted');

// ---------- scan + status line ----------
ok(ds.check(NOW).state === 'warn' && /not run yet/.test(ds.check(NOW).text), 'enabled but never run: warn "not run yet"');
let r = await ds.scan({ exec: exec(FIX('offline')), now: NOW, ledgerFile });
ok(r.state === 'not-run', 'scan with the registry unreachable: not-run');
let c = ds.check(NOW);
ok(c.state === 'warn' && /^not run/.test(c.text) && !/no known vulnerabilities/.test(c.text), 'status after an offline run: warn "not run", never clean', JSON.stringify(c));
ok(['--package-lock-only', '--omit=dev', '--json'].every((x) => lastCall.args.includes(x)) && lastCall.cmd === '/nonexistent/npm', 'npm audit on the lock file, without dev dependencies, as JSON');
r = await ds.scan({ exec: exec('', { error: 'spawn /nonexistent/npm ENOENT', code: -1 }), now: NOW, ledgerFile });
ok(r.state === 'not-run' && /ENOENT/.test(r.reason), 'npm missing: not-run with the reason');
r = await ds.scan({ exec: exec('', { timedOut: true }), now: NOW, ledgerFile });
ok(r.state === 'not-run' && /timed out/.test(r.reason), 'a timeout: not-run');
r = await ds.scan({ exec: async () => { throw new Error('boom'); }, now: NOW, ledgerFile });
ok(r.state === 'not-run', 'a throwing runner: not-run');

ledger([]);
const eventsBefore = db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'security'").get().n;
r = await ds.scan({ exec: exec(FIX('findings')), now: NOW, ledgerFile });
c = ds.check(NOW);
ok(r.state === 'error' && c.state === 'error' && c.w.s === 1 && c.w.o === 2, 'open high finding: status error with counts', JSON.stringify(c));
ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'security'").get().n === eventsBefore + 1, 'a new open high finding is logged as security event');
await ds.scan({ exec: exec(FIX('findings')), now: NOW + 1000, ledgerFile });
ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'security'").get().n === eventsBefore + 1, 'the same finding again: no second alarm');
// #204: a failed run in between (ran = 0, no findings) is no baseline: the next good run with the same findings is quiet.
await ds.scan({ exec: exec(FIX('offline')), now: NOW + 2000, ledgerFile });
ok(db.prepare('SELECT ran FROM dep_scan_runs ORDER BY id DESC LIMIT 1').get().ran === 0, 'a failed run in between is stored as ran = 0');
await ds.scan({ exec: exec(FIX('findings')), now: NOW + 3000, ledgerFile });
ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'security'").get().n === eventsBefore + 1, 'ran=1, ran=0, ran=1 with the same findings: no second alarm (#204)');
r = await ds.scan({ exec: exec(FIX('clean')), now: NOW, ledgerFile });
c = ds.check(NOW);
ok(c.state === 'ok' && /no known vulnerabilities/.test(c.text), 'a clean run: ok', JSON.stringify(c));
c = ds.check(NOW + 15 * 24 * 3600e3);
ok(c.state === 'warn' && /last scan/.test(c.text), 'a clean run older than twice the interval: warn (stale)', JSON.stringify(c));
for (let i = 0; i < 25; i++) await ds.scan({ exec: exec(FIX('clean')), now: NOW, ledgerFile });
ok(db.prepare('SELECT COUNT(*) n FROM dep_scan_runs').get().n === 20, 'only the last 20 runs are kept');

// ---------- routes: admin only ----------
{
  const { makeUser } = await import('./fixtures/harness.mjs');
  const { routeApp, as } = await import('./fixtures/route-app.mjs');
  const user = makeUser(db, 'u1', 'user'), admin = makeUser(db, 'a1', 'admin');
  for (const hook of [true, false]) {
    const app = await routeApp(ds.routes, { hook });
    const where = hook ? 'global hook' : 'handler alone';
    ok((await as(app, user, 'GET', '/api/dep-scan')).statusCode === 403, `a user cannot read the findings (${where})`);
    ok((await as(app, user, 'POST', '/api/dep-scan/run')).statusCode === 403, `a user cannot start a scan (${where})`);
    ok(JSON.parse((await as(app, admin, 'GET', '/api/dep-scan')).body).runs.length === 5, `an admin reads the last runs (${where})`);
    await app.close();
  }
}

const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, TEST_DEP_OFF: '1', STEWARD_DATA: '' }, encoding: 'utf8', timeout: 60000 });
process.stdout.write(child.stdout.split('\n').map((l) => (l ? `  [off] ${l}` : l)).join('\n'));
ok(child.status === 0, 'the run with the default config passes', child.stderr.slice(-300));

// ---------- vendored libraries (#863) ----------
const answer = (body, status = 200) => () => ({ ok: status === 200, status, json: async () => body });
ledger([]);
osvCalls.length = 0;
r = await ds.scan({ exec: exec(FIX('clean')), now: NOW, ledgerFile });
ok(r.state === 'ok' && osvCalls.length === ds.VENDORED.length && osvCalls[0].body.package.name === 'mermaid' && osvCalls[0].body.package.ecosystem === 'npm' && osvCalls[0].body.version === ds.VENDORED[0].version, 'every vendored library is asked at OSV by name and version', JSON.stringify(osvCalls));
osv = answer({ vulns: [{ id: 'GHSA-aaaa-bbbb-cccc', summary: 'bad', database_specific: { severity: 'HIGH' } }, { id: 'GHSA-dddd-eeee-ffff' }] });
r = await ds.scan({ exec: exec(FIX('clean')), now: NOW, ledgerFile });
ok(r.state === 'error' && r.findings.length === 2 && r.findings.every((f) => f.package === 'mermaid' && f.severity === 'high'), 'a finding of OSV raises the status; unknown severity counts as serious', JSON.stringify(r.findings));
for (const [what, bad] of [['an HTTP error', answer({}, 500)], ['no object', answer(null)], ['another format', answer({ vulns: 'x' })], ['a cut-off list', answer({ vulns: [], next_page_token: 'x' })], ['no network', () => { throw new Error('ENOTFOUND'); }]]) {
  osv = /** @type {() => any} */ (bad);
  r = await ds.scan({ exec: exec(FIX('clean')), now: NOW, ledgerFile });
  ok(r.state === 'not-run' && /OSV/.test(r.reason), `OSV with ${what}: not run, never clean`, JSON.stringify(r));
  r = await ds.scan({ exec: exec(FIX('findings')), now: NOW, ledgerFile });
  ok(r.state === 'error' && r.findings.length === 2, `OSV with ${what}: the findings of npm are kept`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
