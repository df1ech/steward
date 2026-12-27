#!/usr/bin/env node
// Proof script for #129: the browser tool (lib/browser-tool.js). Off by default and off when the server is not
// installed; when on, the server is in the MCP set for the CLI, browser actions beyond viewing are refused before
// any level or rule (also on Everything free), a page visit targets the host of its URL (machine rules, internet),
// reading the open page is free on the read-only level, and screenshots of browser results become chat attachments.
// Usage: node bin/test-browser-tool.mjs   (throwaway database and config, own permission socket, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = tempData('browser-tool');
const SOCKET = path.join(tmp, 'run', 'perm.sock');
process.env.STEWARD_PERMISSION = SOCKET;
// A fake installed server: an executable file is all the availability check needs.
const server = path.join(tmp, 'mcp-server-playwright');
fs.writeFileSync(server, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
// Never the real ~/.claude.json: it holds the MCP servers with their secrets.
process.env.STEWARD_CLAUDE_JSON = path.join(tmp, 'claude.json');
fs.writeFileSync(process.env.STEWARD_CLAUDE_JSON, JSON.stringify({ mcpServers: { other: { type: 'stdio', command: '/bin/true' } } }));
process.env.STEWARD_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-cfg-'));
for (const f of ['steward.toml', 'targets.toml']) fs.copyFileSync(path.join(ROOT, 'bin/fixtures/config', f), path.join(process.env.STEWARD_CONFIG_DIR, f));
fs.appendFileSync(path.join(process.env.STEWARD_CONFIG_DIR, 'steward.toml'), `\n[browser_tool]\nenabled = true\ncommand = "${server}"\nargs = ["--headless"]\n`);
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const { setRules } = await import('../lib/agent/rules.js');
const browser = await import('../lib/browser-tool.js');
const { activeServers } = await import('../lib/mcp.js');
const { targetMachine, isUncertain } = await import('../lib/target.js');
const attachments = await import('../lib/attachments.js');
const B = (a) => `mcp__${browser.BROWSER_SERVER}__${a}`;

// ---- on/off ----
ok(!browser.available({}) && !browser.available({ enabled: false, command: server }), 'off by default and when not enabled');
ok(!browser.available({ enabled: true, command: path.join(tmp, 'missing') }), 'off when the server is not installed');
ok(!browser.available({ enabled: true, command: tmp }), 'off when the command is a folder');
ok(/off/.test(browser.browserRefusal(B('browser_navigate'), { enabled: false })), 'every browser call is refused when the tool is off');
ok(browser.browserRefusal('mcp__other__click', { enabled: false }) === null && browser.browserRefusal('Bash') === null, 'other tools are not touched');
const active = activeServers();
ok(active[browser.BROWSER_SERVER]?.command === server && active[browser.BROWSER_SERVER].args[0] === '--headless' && active.other, 'when on and installed, the server is in the MCP set for the CLI next to the others', Object.keys(active).join(','));

// ---- the allow-list without allow_actions ----
for (const a of ['browser_navigate', 'browser_snapshot', 'browser_take_screenshot']) ok(browser.browserRefusal(B(a)) === null, `${a} is allowed to go on to the permission check`);
for (const a of ['browser_click', 'browser_type', 'browser_evaluate', 'browser_file_upload', 'browser_fill_form', 'browser_run_code', 'browser_new_thing']) {
  ok(/not allowed/.test(browser.browserRefusal(B(a)) || ''), `${a} is refused without allow_actions`);
}
ok(browser.browserRefusal(B('browser_click'), { enabled: true, command: server, allow_actions: true }) === null, 'allow_actions lets actions go on to the permission check');

// ---- target from the URL ----
ok(targetMachine(B('browser_navigate'), { url: 'http://homeassistant:8123/lovelace' }) === 'HomeAssistant', 'a visit to a known host targets that machine');
const ext = targetMachine(B('browser_navigate'), { url: 'https://evil.example.com/x' });
ok(/evil\.example\.com/.test(ext) && isUncertain(ext), 'a visit to an internet host is an uncertain target', ext);
ok(isUncertain(targetMachine(B('browser_navigate'), { url: 'not a url' })), 'an unreadable URL is an uncertain target');

// ---- through the real permission socket ----
const srv = await agent.startPermission({ socket: SOCKET });
// Answers every dialog with deny, so 'ask' shows up as a dialog that was opened.
let dialogs = 0;
agent.subscribe((e) => { if (e.kind !== 'permission') return; dialogs++; setImmediate(() => agent.decision(e.data.id, false, null, 'test')); });
let nextId = 0;
// One request over the permission socket → 'allow' | 'deny' | 'ask'.
async function verdict(conversation, tool_name, input) {
  const before = dialogs;
  const socket = net.connect(SOCKET);
  socket.setEncoding('utf8');
  socket.write(`${JSON.stringify({ id: ++nextId, conversation, tool_name, input })}\n`);
  let text = '';
  for await (const piece of socket) { text += piece; if (text.includes('\n')) break; }
  socket.destroy();
  return dialogs > before ? 'ask' : JSON.parse(text).answer.behavior;
}
const all = agent.fresh('all', '', '');
ok(await verdict(all, B('browser_click'), { element: 'Delete', ref: 'e1' }) === 'deny', 'Everything free: a click is still refused');
ok(await verdict(all, B('browser_evaluate'), { function: '() => 1' }) === 'deny', 'Everything free: running code in the page is refused');
ok(await verdict(all, B('browser_navigate'), { url: 'http://homeassistant:8123/' }) === 'allow', 'Everything free: opening a page is allowed');
const read = agent.fresh('read', '', '');
ok(await verdict(read, B('browser_take_screenshot'), {}) === 'allow', 'read-only level: a screenshot of the open page is free');
ok(await verdict(read, B('browser_navigate'), { url: 'http://homeassistant:8123/' }) === 'ask', 'read-only level: opening a page is asked');
setRules(read, { HomeAssistant: 'free' });
ok(await verdict(read, B('browser_navigate'), { url: 'http://homeassistant:8123/' }) === 'allow', 'a free rule for the machine of the URL allows the visit');
ok(await verdict(read, B('browser_navigate'), { url: 'https://evil.example.com/' }) === 'ask', 'the same rule does not cover an internet host');
ok(await verdict(read, B('browser_click'), { ref: 'e1' }) === 'deny', 'a machine rule does not open actions either');

// ---- screenshots ----
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
browser.noteToolUse({ id: 'tu1', name: B('browser_take_screenshot') });
const shots = browser.keepShots(read, { tool_use_id: 'tu1', content: [{ type: 'text', text: 'Took a screenshot' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] });
ok(shots.length === 1 && shots[0].type === 'image/png' && fs.existsSync(attachments.pathOf(read, shots[0].file)), 'a screenshot in a browser result is kept as a chat attachment', JSON.stringify(shots));
ok(browser.keepShots(read, { tool_use_id: 'tu1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] }).length === 0, 'the same result is not kept twice');
ok(browser.keepShots(read, { tool_use_id: 'other', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] }).length === 0, 'images of other tools are not kept');
browser.noteToolUse({ id: 'tu2', name: B('browser_take_screenshot') });
ok(browser.keepShots(read, { tool_use_id: 'tu2', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: png } }] }).length === 0, 'only png, jpeg and webp are kept (no svg)');
srv.close?.();
void db;
done();
