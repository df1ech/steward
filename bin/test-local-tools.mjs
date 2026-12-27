// The local model's tools: one register for the MCP list, the permission rules and the prompt; memory() uses its own
// key and names its own host; fetchIntern speaks https and has a total deadline. Usage: node bin/test-local-tools.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'local-tools-test-'));
const results = { good: 0, bad: 0 };
const ok = (c, name, extra = '') => {
  results[c ? 'good' : 'bad']++;
  console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
};

// Own config dir: the memory service gets its own key folder, different from the playground's.
const here = path.dirname(fileURLToPath(import.meta.url));
const conf = path.join(tmp, 'config');
fs.cpSync(path.join(here, 'fixtures', 'config'), conf, { recursive: true });
const main = path.join(conf, 'steward.toml');
fs.writeFileSync(main, fs.readFileSync(main, 'utf8').replace('[memory]\ntarget = "playground"', `[memory]\ntarget = "playground"\nkey_dir = "${tmp}/memory-keys"`) + `\n[prompts]\ninstructions_dir = "${tmp}/no-site-text"\n`);
process.env.STEWARD_CONFIG_DIR = conf;
process.env.STEWARD_MEMORY = `${tmp}/no-memory`;
process.env.STEWARD_PLAYGROUND = `${tmp}/playground-keys`;
// A fake ssh that records its arguments and fails like an unreachable host.
const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\necho "$@" > ${tmp}/ssh-args\ncat > /dev/null\nexit 255\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;

const { TOOL, WEB_TOOLS, MEMORY_TOOLS, full } = await import('../lib/local-tools.js');
const web = await import('../lib/web-mcp.mjs');
const { config } = await import('../lib/config.js');
const permission = await import('../lib/permission.js');
const { instructionsLocal } = await import('../lib/agent/prompts.js');

// --- one register ---
const names = Object.values(TOOL);
const offered = web.TOOLS.map((t) => t.name);
ok(offered.length === names.length && names.every((n) => offered.includes(n)), 'the MCP server offers exactly the registered tools', offered.join(','));
const prompt = instructionsLocal();
ok(names.every((n) => prompt.includes(n)), 'the local prompt names every offered tool', names.filter((n) => !prompt.includes(n)).join(','));
const stale = ['web_zoek', 'web_haal', 'speeltuin', 'zoek_geheugen', 'onthoud', 'vergeet', 'koppel'].filter((n) => prompt.includes(n));
ok(!stale.length, 'the local prompt has no tool name the server does not offer', stale.join(','));
ok(permission.WEB_TOOLS === WEB_TOOLS && permission.MEMORY_TOOLS === MEMORY_TOOLS, 'permission.js uses the register');
ok(WEB_TOOLS.has(full(TOOL.search)) && WEB_TOOLS.has(full(TOOL.fetch)) && MEMORY_TOOLS.has(full(TOOL.link)) && MEMORY_TOOLS.size === 4, 'permission sets hold the full MCP names');
const unknown = await web.callOn('web_zoek', {});
ok(unknown.error && /Unknown tool/.test(unknown.text), 'an old name is an unknown tool');

// --- memory(): own key, own host, own name in errors ---
ok(config.memory.key_dir === `${tmp}/memory-keys` && config.playground.key_dir === `${tmp}/playground-keys`, 'memory has its own key folder, the playground keeps its own');
const r = await web.memory({ action: 'zoek', question: 'x' });
const args = fs.readFileSync(`${tmp}/ssh-args`, 'utf8');
ok(args.includes(`${tmp}/memory-keys/id_ed25519`) && !args.includes('playground-keys'), 'memory() connects with the memory key', args.slice(0, 120));
ok(args.includes(config.memory.host), 'memory() connects to the memory host');
ok(r.error && r.text.includes(config.memory.target_name) && !/undefined|null/.test(r.text), 'the error names the memory host', r.text);

// --- fetchIntern: http, https, total deadline ---
const json = '{"results":[]}';
const port = (server) => /** @type {import('node:net').AddressInfo} */ (server.address()).port;
const plain = http.createServer((_q, s) => s.end(json));
await new Promise((d) => plain.listen(0, '127.0.0.1', () => d()));
ok((await web.fetchIntern(`http://127.0.0.1:${port(plain)}/`, 2000)) === json, 'fetchIntern reads http');
let secure = null;
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${tmp}/k.pem`, '-out', `${tmp}/c.pem`, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  secure = https.createServer({ key: fs.readFileSync(`${tmp}/k.pem`), cert: fs.readFileSync(`${tmp}/c.pem`) }, (_q, s) => s.end(json));
  await new Promise((d) => secure.listen(0, '127.0.0.1', () => d()));
} catch { console.log('SKIP https test: openssl not available'); }
if (secure) {
  https.globalAgent.options.ca = fs.readFileSync(`${tmp}/c.pem`); // trust the test certificate only
  ok((await web.fetchIntern(`https://127.0.0.1:${port(secure)}/`, 2000)) === json, 'fetchIntern reads https');
  secure.close();
}
const slow = http.createServer((_q, s) => { s.writeHead(200); const t = setInterval(() => s.write(' '), 100); s.on('close', () => clearInterval(t)); });
await new Promise((d) => slow.listen(0, '127.0.0.1', () => d()));
const t0 = Date.now();
let message = '';
try { await web.fetchIntern(`http://127.0.0.1:${port(slow)}/`, 600); } catch (e) { message = e.message; }
ok(/timeout/.test(message) && Date.now() - t0 < 2500, 'a server that trickles bytes is cut off at the total deadline', `${message} after ${Date.now() - t0} ms`);
plain.close(); slow.close(); slow.closeAllConnections();

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.good} ok, ${results.bad} failed`);
process.exit(results.bad ? 1 : 0);
