#!/usr/bin/env node
// steward #664: every Bash command of the CLI starts in the work folder, because the target of a relative path is judged from
// there (lib/target/). First what lib/cli.js gives any CLI process (a script stands in for it), then the installed CLI itself
// against a fake API on loopback: a cd, a pushd or a failed command must not move the next one, and no tool may be offered
// that does. No login, no tokens, a home folder of its own.
// Usage: node bin/test-cli-folder.mjs
// optional: devtools
import './fixtures/env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { counter, tempData } from './fixtures/harness.mjs';

const tmp = fs.realpathSync(tempData('cli-folder')), WORK = path.join(tmp, 'work'), OUTSIDE = path.join(tmp, 'outside');
for (const d of [path.join(WORK, 'sub', 'deep'), path.join(WORK, '.git'), OUTSIDE]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { STEWARD_HOME: WORK, STEWARD_WORKDIR: WORK });
const { once } = await import('../lib/cli.js');
const { ok, done } = counter();
const PIN = 'CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR';

// What every process gets, whatever the caller or the service has set.
const fake = path.join(tmp, 'fake.mjs'), said = path.join(tmp, 'said.json');
fs.writeFileSync(fake, `#!${process.execPath}
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(said)}, JSON.stringify({ pin: process.env.${PIN}, args: process.argv.slice(2), cwd: process.cwd() }));
process.stdin.once('data', () => console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'x' })));
`, { mode: 0o755 });
process.env[PIN] = '0';
for (const [name, options] of Object.entries({ plain: {}, 'the caller sets it': { env: { [PIN]: '0' } }, 'the caller removes it': { env: { [PIN]: null } }, 'tools of its own': { tools: ['Bash'], disallowedTools: ['WebSearch'] } })) {
  for await (const _ of once('x', { bin: fake, ...options })) { /* only the start counts */ }
  const { pin, args, cwd } = JSON.parse(fs.readFileSync(said, 'utf8')), off = args[args.indexOf('--disallowed-tools') + 1].split(',');
  ok(pin === '1' && cwd === WORK, `the folder is fixed: ${name}`, `${pin} ${cwd === WORK}`);
  ok(off.includes('EnterWorktree') && (options.disallowedTools ?? []).every((t) => off.includes(t)), `no work tree tool: ${name}`, off.join(','));
}
delete process.env[PIN];

// The CLI of the account that runs the test; its HOME may be a throwaway one (bin/run-tests.mjs).
const CLI = path.join(os.userInfo().homedir, '.local', 'bin', 'claude');
if (!fs.existsSync(CLI)) { console.log('the Claude CLI is not installed here: only the options were checked'); fs.rmSync(tmp, { recursive: true, force: true }); done(); }

const STEPS = ['pwd', 'cd sub && pwd', 'pwd', 'cd sub/deep', 'pwd', 'pushd sub', 'pwd', `cd ${OUTSIDE}`, 'pwd', 'cd sub; false', 'pwd'];
const answers = new Map();
let asked = 0, offered = '';
const event = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
function answer(body, res) {
  const main = body.tools?.some((t) => t.name === 'Bash'), command = main ? STEPS[asked++] : undefined; // other requests: a title and the like
  if (main) offered = JSON.stringify(body);
  for (const x of body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))) if (x.type === 'tool_result') answers.set(x.tool_use_id, typeof x.content === 'string' ? x.content : x.content.map((y) => y.text).join(''));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  event(res, 'message_start', { message: { id: `msg_${asked}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  event(res, 'content_block_start', { index: 0, content_block: command ? { type: 'tool_use', id: `toolu_${asked - 1}`, name: 'Bash', input: {} } : { type: 'text', text: '' } });
  event(res, 'content_block_delta', { index: 0, delta: command ? { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'x' }) } : { type: 'text_delta', text: 'ready' } });
  event(res, 'content_block_stop', { index: 0 });
  event(res, 'message_delta', { delta: { stop_reason: command ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
  event(res, 'message_stop', {});
  res.end();
}
const server = http.createServer((req, res) => {
  let text = '';
  req.on('data', (d) => { text += d; });
  req.on('end', () => {
    if (/^\/v1\/messages(?:\?|$)/.test(req.url)) answer(JSON.parse(text), res);
    else { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}'); }
  });
});
await new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(null)));
const settings = path.join(tmp, 'settings.json');
fs.writeFileSync(settings, JSON.stringify({ permissions: { allow: ['Bash'] } }));
const env = { HOME: path.join(tmp, 'home'), CLAUDE_CONFIG_DIR: path.join(tmp, 'home', '.claude'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`, ANTHROPIC_AUTH_TOKEN: 'dummy', CLAUDE_CODE_OAUTH_TOKEN: null,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ENABLE_TOOL_SEARCH: 'false' };
fs.mkdirSync(env.HOME);
const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 60_000);
let result = null;
try { for await (const m of once('go', { bin: CLI, persistSession: false, settings, env }, { signal: ac.signal })) if (m.type === 'result') result = m; } catch (e) { result = { subtype: e.message }; }
clearTimeout(timer);
server.close();
server.closeAllConnections();
ok(result?.subtype === 'success' && answers.size === STEPS.length, 'the installed CLI ran every command', `${result?.subtype}, ${answers.size} of ${STEPS.length}`);
ok(answers.get('toolu_1')?.trim() === path.join(WORK, 'sub'), 'a cd works inside its own command', answers.get('toolu_1'));
STEPS.forEach((step, i) => { if (step === 'pwd') ok(answers.get(`toolu_${i}`)?.trim() === WORK, `the next command starts in the work folder after: ${STEPS[i - 1]?.replace(tmp, 'TMP') ?? 'the start'}`, answers.get(`toolu_${i}`)?.replace(tmp, 'TMP')); });
ok(offered.includes('"name":"Agent"') && !offered.includes('"name":"EnterWorktree"'), 'the CLI offers no tool that moves the folder');
fs.rmSync(tmp, { recursive: true, force: true });
done();
