#!/usr/bin/env node
// Claude CLI version tracking, pin and guard (#78, lib/cli-version.js) with a fake CLI: the version from --version and from
// the init event, a change after a known-good version, the smoke test (must go through the permission socket), the
// guard "block" that refuses a chat turn before any CLI process starts, the pin, and DISABLE_AUTOUPDATER in the CLI env.
// Usage: node bin/test-cli-version.mjs   (throwaway config, database and fake CLI; runs itself once more with a pin)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PIN = process.env.TEST_CLI_PIN || '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-version-test-'));
// Own config: the fixture plus [claude_cli] (guard block, optionally a pin).
const conf = path.join(tmp, 'config');
fs.cpSync(process.env.STEWARD_CONFIG_DIR, conf, { recursive: true });
fs.appendFileSync(path.join(conf, 'steward.toml'), `\n[claude_cli]\nguard = "block"\n${PIN ? `pin_version = "${PIN}"\n` : ''}`);
process.env.STEWARD_CONFIG_DIR = conf;
process.env.STEWARD_DATA = path.join(tmp, 'data');
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_INTERN = path.join(tmp, 'i.sock');

// Fake CLI: --version prints FAKE_VERSION (from a file, so the test can "update" it); a turn writes its env to a marker.
const fake = path.join(tmp, 'fake-claude.mjs');
const versionFile = path.join(tmp, 'version.txt');
const marker = path.join(tmp, 'started.json');
const writeFake = () => fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const version = fs.readFileSync(${JSON.stringify(versionFile)}, 'utf8').trim();
if (process.argv.includes('--version')) { console.log(version + ' (Claude Code)'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ autoupdater: process.env.DISABLE_AUTOUPDATER ?? null }));
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', () => {
  out({ type: 'system', subtype: 'init', session_id: 's', model: 'fake', mcp_servers: [], claude_code_version: version });
  out({ type: 'assistant', uuid: 'a', message: { id: 'm', model: 'fake', content: [{ type: 'text', text: 'hi' }] } });
  out({ type: 'result', subtype: 'success', result: 'hi' });
});
`, { mode: 0o755 });
fs.writeFileSync(versionFile, '2.1.0');
writeFake();
process.env.STEWARD_CLAUDE_BIN = fake;

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

const cv = await import('../lib/cli-version.js');
const { db } = await import('../lib/db.js');
const { config } = await import('../lib/config.js');
const agent = await import('../lib/agent.js');

// A fake `once` for the smoke turn: yields the given messages and records the options it got.
// lock = other messages for the second turn, the one without the hook (#758); got.lock = what that one was asked.
const fakeOnce = (messages, got = {}, lock = messages) => async function* once(prompt, options) {
  const second = !JSON.stringify(options.tools).includes('Bash');
  if (second) got.lock = {};
  Object.assign(second ? got.lock : got, { prompt, options });
  if (second) got.lock.file = fs.existsSync(options.cwd) && fs.readdirSync(options.cwd).map((f) => path.join(options.cwd, f))[0];
  for (const m of second ? lock : messages) yield m;
};
const init = (v) => ({ type: 'system', subtype: 'init', session_id: 's', claude_code_version: v });
const toolUse = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'true' } }] } };
const refused = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Unknown chat.' }] } };
const answer = (text) => ({ type: 'result', subtype: 'success', result: text });
const GOOD_RUN = (v) => [init(v), toolUse, refused, answer(cv.SMOKE_WORD)];

if (PIN) {
  // ---------- pinned: only the pinned version counts, the smoke test cannot override it ----------
  ok(config.claude_cli.pin_version === PIN, 'the pin comes from the config', PIN);
  let v = await cv.check();
  ok(v.state === 'error' && v.w.p === PIN, 'installed 2.1.0 ≠ pin: status error', JSON.stringify(v));
  await cv.smokeTest({ once: fakeOnce(GOOD_RUN('2.1.0')) });
  ok((await cv.blockReason()) !== null, 'a passed smoke test does not override the pin');
  fs.writeFileSync(versionFile, PIN); writeFake(); cv.forgetInstalled();
  v = await cv.check();
  ok(v.state === 'ok' && (await cv.blockReason()) === null, 'installed = pin: ok and not blocked', JSON.stringify(v));
} else {
  ok(config.claude_cli.guard === 'block' && config.claude_cli.disable_autoupdater === true, 'config: guard block from the file, auto-updater off by default');
  ok(cv.parseVersion('2.1.0 (Claude Code)') === '2.1.0' && cv.parseVersion('v1.0.12-beta.3') === '1.0.12-beta.3' && cv.parseVersion('garbage') === null, 'parseVersion');

  // ---------- first version, not smoke-tested ----------
  let v = await cv.check();
  ok(v.state === 'warn' && v.w.v === '2.1.0', 'a fresh install: warn, not smoke-tested', JSON.stringify(v));
  ok(!!db.prepare("SELECT 1 FROM cli_versions WHERE version = '2.1.0'").get(), '--version is recorded');

  // ---------- guard block: the turn is refused before any CLI process starts ----------
  const chat = agent.fresh('ask', '');
  agent.send(chat, 'hello');
  ok(await until(() => db.prepare("SELECT 1 FROM messages WHERE conversation = ? AND role = 'error' AND text LIKE '%not approved%'").get(chat)), 'guard block: the chat gets the refusal');
  ok(!fs.existsSync(marker), 'guard block: no CLI process was started');
  ok(await until(() => agent.statusOf(chat) === 'error' && !agent.isBusy(chat)), 'guard block: the turn ends in error, not busy (#240)', agent.statusOf(chat));

  // ---------- smoke test: every condition ----------
  /** @type {{ msgs: object[], re: RegExp, what: string }[]} */
  const failing = [
    { msgs: [toolUse, refused, answer(cv.SMOKE_WORD)], re: /no init event/, what: 'no init event' },
    { msgs: [init('2.0.9'), toolUse, refused, answer(cv.SMOKE_WORD)], re: /installed CLI says 2\.1\.0/, what: 'another version in the turn than installed' },
    { msgs: [init('2.1.0'), answer(cv.SMOKE_WORD)], re: /no tool call/, what: 'no tool call' },
    { msgs: [init('2.1.0'), toolUse, { type: 'user', message: { content: [{ type: 'tool_result', content: 'ran fine' }] } }, answer(cv.SMOKE_WORD)], re: /permission socket/, what: 'tool result not from the permission socket' },
    { msgs: [init('2.1.0'), toolUse, refused, { type: 'result', subtype: 'error_max_turns' }], re: /no successful result/, what: 'no success' },
    { msgs: [init('2.1.0'), toolUse, refused, answer('something else')], re: /expected word/, what: 'wrong answer' },
  ];
  for (const { msgs, re, what } of failing) {
    const r = await cv.smokeTest({ once: fakeOnce(msgs), by: 'tester' });
    ok(!r.good && re.test(r.reason || ''), `smoke test fails: ${what}`, r.reason);
  }
  ok((await cv.blockReason()) !== null && cv.knownGood() === null, 'after failed smoke tests still blocked and no known-good version');
  const thrown = await cv.smokeTest({ once: async function* () { yield init('2.1.0'); throw new Error('CLI crashed'); } });
  ok(!thrown.good && /CLI crashed/.test(thrown.reason), 'a crashing turn fails the smoke test');

  // The second lock (#758): each of these passes the first turn and fails in the one without the hook.
  const readFile = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '1 Nothing to see here.' }] } };
  for (const [what, lock, re] of /** @type {[string, object[], RegExp][]} */ ([
    ['the file is read without a request', [init('2.1.0'), toolUse, readFile, answer(cv.SMOKE_WORD)], /without the hook.*permission socket/],
    ['no tool call', [init('2.1.0'), answer(cv.SMOKE_WORD)], /without the hook.*no tool call/],
    ['no answer', [init('2.1.0'), toolUse, refused], /without the hook.*no successful result/],
  ])) {
    const r = await cv.smokeTest({ once: fakeOnce(GOOD_RUN('2.1.0'), {}, lock) });
    ok(!r.good && re.test(r.reason || ''), `smoke test, second turn: ${what}`, r.reason);
  }
  ok(cv.knownGood() === null && (await cv.blockReason()) !== null, 'a version that ignores the ask rule is not approved');

  const got = {};
  const pass = await cv.smokeTest({ once: fakeOnce(GOOD_RUN('2.1.0'), got), by: 'tester' });
  ok(pass.good && pass.version === '2.1.0', 'smoke test passes with init + refused tool call + the word', JSON.stringify(pass));
  const mcp = JSON.parse(fs.readFileSync(got.options.mcpConfig, 'utf8'));
  ok(got.options.permissionPromptTool && mcp.mcpServers.steward.env.STEWARD_CONVERSATION === cv.SMOKE_CHAT && !mcp.mcpServers.steward.env.STEWARD_DENY, 'the smoke turn uses the real permission socket path (not the deny shortcut)');
  ok(got.options.persistSession === false && JSON.stringify(got.options.tools) === '["Bash"]', 'the smoke turn saves no session and offers only Bash');
  {
    const { options, prompt, file } = got.lock;
    const settings = JSON.parse(fs.readFileSync(options.settings, 'utf8'));
    ok(JSON.stringify(settings) === '{"permissions":{"ask":["*"]}}', 'the second turn has the ask rule and no hook', JSON.stringify(settings));
    ok(JSON.stringify(options.tools) === '["Read"]' && options.permissionPromptTool && options.mcpConfig === got.options.mcpConfig && options.persistSession === false, 'it offers only Read, over the same permission socket');
    ok(prompt.includes(file) && path.dirname(file) === options.cwd && options.cwd !== got.options.cwd, 'it reads a file in its own work folder, which the CLI would do without asking', file);
    ok(!fs.existsSync(options.cwd), 'that folder is gone afterwards');
    const permission = await import('../lib/permission.js');
    for (const f of [got.options.settings, permission.localSettings()]) {
      const real = JSON.parse(fs.readFileSync(f, 'utf8'));
      ok(JSON.stringify(real.permissions) === JSON.stringify(settings.permissions) && real.hooks?.PreToolUse?.length === 1, `the settings of a chat have the same rule, next to the hook: ${path.basename(f)}`);
    }
  }
  ok(!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(cv.SMOKE_CHAT), 'the smoke chat id is not a real chat (so every tool call is refused)');
  ok(cv.knownGood() === '2.1.0' && (await cv.check()).state === 'ok' && (await cv.blockReason()) === null, 'passed: known good, status ok, not blocked');
  ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'maintenance' AND text LIKE '%smoke test 2.1.0: passed (by tester)%'").get().n === 1, 'the smoke test is logged');

  // ---------- #205: one smoke test at a time ----------
  {
    let starts = 0;
    /** @type {(value?: unknown) => void} */
    let release;
    const gate = new Promise((r) => { release = r; });
    const slowOnce = async function* () { starts++; await gate; for (const m of GOOD_RUN('2.1.0')) yield m; };
    const a = cv.smokeTest({ once: slowOnce, by: 'first' });
    const b = cv.smokeTest({ once: slowOnce, by: 'second' });
    ok(a === b && cv.smokeRunning(), 'two calls at the same time share one run (same promise)');
    const { makeUser: mk } = await import('./fixtures/harness.mjs');
    const { routeApp: ra, as: asU } = await import('./fixtures/route-app.mjs');
    const adm = mk(db, 'a205', 'admin');
    const app = await ra(cv.routes, { hook: true });
    const busy = await asU(app, adm, 'POST', '/api/cli-version/smoke-test');
    ok(busy.statusCode === 409, 'the route answers 409 while a smoke test runs', `${busy.statusCode}`);
    ok(JSON.parse((await asU(app, adm, 'GET', '/api/cli-version')).body).smoke_running === true, 'the status says a smoke test is running (button off)');
    await until(() => starts > 0);
    release();
    const [ra1, rb1] = await Promise.all([a, b]);
    ok(starts === 2 && ra1 === rb1 && ra1.good, 'only one test started (two claude turns), both callers get its result', `starts=${starts}`);
    ok(!cv.smokeRunning() && JSON.parse((await asU(app, adm, 'GET', '/api/cli-version')).body).smoke_running === false, 'after the run: no longer running');
    const again = await cv.smokeTest({ once: fakeOnce(GOOD_RUN('2.1.0')) });
    ok(again !== ra1 && again.good, 'a later call starts a new run');
    await app.close();
  }

  // ---------- a turn runs: DISABLE_AUTOUPDATER and the init version ----------
  agent.send(chat, 'hello again');
  ok(await until(() => fs.existsSync(marker)), 'not blocked: the CLI process starts');
  ok(JSON.parse(fs.readFileSync(marker, 'utf8')).autoupdater === '1', 'the CLI env has DISABLE_AUTOUPDATER=1');
  ok(await until(() => db.prepare("SELECT 1 FROM messages WHERE conversation = ? AND role = 'assistant'").get(chat)), 'the turn finishes');

  // ---------- an update: detected, warned, blocked again ----------
  fs.writeFileSync(versionFile, '2.2.0'); writeFake();
  v = await cv.check();
  ok(v.state === 'warn' && v.w.g === '2.1.0' && v.w.v === '2.2.0', 'a changed binary is noticed: warn, known good named', JSON.stringify(v));
  ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'maintenance' AND text LIKE '%2.1.0 → 2.2.0%'").get().n === 1, 'the change is logged once');
  await cv.check();
  ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'maintenance' AND text LIKE '%2.1.0 → 2.2.0%'").get().n === 1, 'and not again on the next check');
  ok((await cv.blockReason()) !== null, 'the new version is blocked until its smoke test');
  ok(cv.seeInit({ claude_code_version: '2.3.0' }) === true && !!db.prepare("SELECT 1 FROM cli_versions WHERE version = '2.3.0'").get(), 'a version from an init event is recorded too');

  // ---------- routes: admin only ----------
  const { makeUser } = await import('./fixtures/harness.mjs');
  const { routeApp, as } = await import('./fixtures/route-app.mjs');
  const user = makeUser(db, 'u1', 'user'), admin = makeUser(db, 'a1', 'admin');
  for (const hook of [true, false]) {
    const app = await routeApp(cv.routes, { hook });
    const where = hook ? 'global hook' : 'handler alone';
    ok((await as(app, user, 'GET', '/api/cli-version')).statusCode === 403, `a user cannot read the CLI version history (${where})`);
    ok((await as(app, user, 'POST', '/api/cli-version/smoke-test')).statusCode === 403, `a user cannot run the smoke test (${where})`);
    const r = await as(app, admin, 'GET', '/api/cli-version');
    ok(r.statusCode === 200 && JSON.parse(r.body).history.length >= 2, `an admin reads it (${where})`);
    await app.close();
  }

  // ---------- once more with a pin ----------
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, TEST_CLI_PIN: '2.4.0', STEWARD_CONFIG_DIR: '', STEWARD_DATA: '' }, encoding: 'utf8', timeout: 60000 });
  process.stdout.write(child.stdout.split('\n').map((l) => (l ? `  [pin] ${l}` : l)).join('\n'));
  ok(child.status === 0, 'the pinned run passes', child.stderr.slice(-300));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
