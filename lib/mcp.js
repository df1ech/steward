// Managing MCP servers overview, on/off for Steward and a connection test.
// The servers themselves are in CLAUDE_JSON (lib/paths.js) (adding or removing: `claude mcp add/remove` in the terminal).
// Turning one off only applies to Steward; Claude Code in the terminal reads the file itself and does not notice anything.
// Secrets (env, headers) never go to the page; in error messages their values are masked.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setting, setSetting, event } from './db.js';
import { CLAUDE_JSON, WORKDIR } from './paths.js';
import { onJsonLines, parseOr, readJsonOr } from './util.js';
import { withoutServiceEnv } from './service-env.js';
import { mask, maskArgs } from './mask.js';
import { holdGroup, NO_PIPES, withoutPipes } from './exec.js';
import { BROWSER_SERVER, serverEntry as browserEntry } from './browser-tool.js';

export function allServers() {
  return readJsonOr(CLAUDE_JSON, {}).mcpServers || {};
}
const off = () => { const u = setting('mcp_off'); return Array.isArray(u) ? u : []; };

// What Claude gets in Steward: everything except what is turned off.
export function activeServers() {
  const u = off();
  const active = Object.fromEntries(Object.entries(allServers()).filter(([n]) => !u.includes(n)));
  const browser = browserEntry(); // #129: only when [browser_tool] is on and its server is installed
  return browser && !Object.hasOwn(active, BROWSER_SERVER) ? { ...active, [BROWSER_SERVER]: browser } : active;
}

const kind = (c) => c.type || (c.url ? 'http' : 'stdio');
function where(c) {
  if (kind(c) !== 'stdio') { try { return new URL(c.url).host; } catch { return '?'; } }
  return shownCommand([c.command || '?', ...(c.args || [])]).slice(0, 80);
}
// The command of a server as names only: the program, the package or file, the host of an address. No flags, and nothing that
// is or can be a secret (#692): the value of a flag goes too, except behind the flags that take none.
const NO_VALUE = /^(?:-[ytiqm]+|--(?:yes|rm|init|interactive|tty|quiet|silent|stdio|no-install|isolated|offline|no-cache)|--[^=]*=.*)$/;
const ADDRESS = /[a-z][a-z0-9+.-]{0,20}:\/\/\S+/i;
const LOOKS_LIKE_KEY = /(?=[\w+/=~]*\d)(?=[\w+/=~]*[a-z])[\w+/=~]{12,}/i;
const FILE_ENDING = /\.[a-z]\w{0,4}$/i;
function shownName(arg, masked) {
  if (/\s/.test(arg)) return '***'; // a script (sh -c "...") or a header
  const address = ADDRESS.exec(arg)?.[0];
  if (address) { try { return new URL(address).host || '***'; } catch { return '***'; } }
  if (masked.includes('***')) return '***';
  const name = path.basename(arg);
  return LOOKS_LIKE_KEY.test(name) && !FILE_ENDING.test(name) ? '***' : name;
}
function shownCommand(argv) {
  const args = argv.map(String), masked = maskArgs(args);
  return args.flatMap((a, i) => {
    if (i && a.startsWith('-')) return [];
    const before = args[i - 1] ?? '';
    return [before.startsWith('-') && !NO_VALUE.test(before) ? '***' : shownName(a, masked[i])];
  }).join(' ');
}

// For whoever is no admin: what the chat page needs to switch the servers of a chat. The file itself is for admins only.
export const names = () => overview().map(({ name, on }) => ({ name, on }));
export function overview() {
  const st = setting('mcp_status') || {};
  const u = off();
  return Object.entries(allServers()).map(([name, c]) => ({ name, kind: kind(c), where: where(c), on: !u.includes(name), ...(st[name] || {}) }));
}

function keepStatus(name, part) {
  const st = setting('mcp_status') || {};
  st[name] = { ...(st[name] || {}), ...part };
  setSetting('mcp_status', st);
}

export function setOn(name, on, who) {
  if (!Object.hasOwn(allServers(), name)) throw new Error('Unknown MCP server.');
  const now = off();
  const fresh = on ? now.filter((x) => x !== name) : [...new Set([...now, name])];
  setSetting('mcp_off', fresh);
  event('settings', `${who} turned MCP server ${name} ${on ? 'on' : 'off'}`);
}

// Status from the init message of a conversation (connected, failed, needs-auth, pending).
export function statusOffConversation(list) {
  if (!Array.isArray(list) || !list.length) return;
  const st = setting('mcp_status') || {};
  for (const s of list) st[s.name] = { ...(st[s.name] || {}), conversation: { status: s.status, time: Date.now() } };
  setSetting('mcp_status', st);
}

// ---------- connection test without Claude (no tokens): initialize + tools/list ----------
function withoutSecrets(text, c) { // the values of this server's own configuration, and everything that looks like a secret
  let t = String(text || '');
  for (const v of [...Object.values(c.env || {}), ...Object.values(c.headers || {})]) {
    if (typeof v === 'string' && v.length >= 4) t = t.split(v).join('***');
  }
  return mask(t).replace(/\s+/g, ' ').trim().slice(-300);
}

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'steward', version: '0.13' } };

const TEST_LINE_MAX = 4 * 1024 * 1024; // initialize and tools/list answers only
function testStdio(c, ms) {
  return new Promise((ready) => {
    let error = '', done = false, server = null;
    const p = spawn(c.command, c.args || [], { cwd: WORKDIR, env: { ...withoutServiceEnv(process.env), ...(c.env || {}) }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    if (withoutPipes(p)) { ready({ ok: false, error: NO_PIPES }); return; }
    const stopGroup = holdGroup(p.pid); // also what the server itself started (npx, a shell wrapper)
    const stop = (r) => { if (done) return; done = true; clearTimeout(tm); stopGroup(); ready(r); };
    const tm = setTimeout(() => stop({ ok: false, error: `no answer within ${ms / 1000} s ${error ? '· ' + error : ''}` }), ms);
    const send = (x) => { try { p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...x }) + '\n'); } catch { /* closed */ } };
    p.on('error', (e) => stop({ ok: false, error: e.message }));
    p.stdin.on('error', () => { /* server already gone (EPIPE): 'close' reports the error; otherwise all of Steward falls over */ });
    p.on('close', (code) => stop({ ok: false, error: `server stopped (code ${code}) ${error}` }));
    p.stderr.on('data', (d) => { error = (error + d).slice(-2000); });
    onJsonLines(p.stdout, (m) => {
      if (m.id === 1) {
        if (m.error) return stop({ ok: false, error: m.error.message });
        server = m.result?.serverInfo;
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/list', params: {} });
      } else if (m.id === 2) {
        if (m.error) return stop({ ok: false, error: m.error.message, server });
        return stop({ ok: true, server, tools: (m.result?.tools || []).length });
      }
    }, undefined, { maxLine: TEST_LINE_MAX, onOverflow: () => stop({ ok: false, error: 'a line from the server was too long' }) });
    send({ id: 1, method: 'initialize', params: INIT });
  });
}

// The events of a text/event-stream body: { event, data }.
async function* sseEvents(body) {
  let buf = '';
  for await (const part of body.pipeThrough(new TextDecoderStream())) {
    buf = (buf + part).replace(/\r\n?/g, '\n');
    if (buf.length > TEST_LINE_MAX) throw new Error('an event from the server was too long');
    for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
      const lines = buf.slice(0, i).split('\n');
      buf = buf.slice(i + 2);
      const field = (name) => lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).replace(/^ /, '')).join('\n');
      yield { event: field('event') || 'message', data: field('data') };
    }
  }
}

// The older transport (type sse): a GET opens the stream, its first event names the address for the questions, and the
// answers come back over the stream.
async function testSse(c, ms) {
  const end = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(ms), end.signal]);
  try {
    const r = await fetch(c.url, { signal, headers: { accept: 'text/event-stream', ...(c.headers || {}) } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (!r.body || !(r.headers.get('content-type') || '').includes('event-stream')) throw new Error('the server does not answer with an event stream');
    const events = sseEvents(r.body);
    const wait = async (fits) => {
      for (;;) {
        const { value, done } = await events.next();
        if (done) throw new Error('the server closed the stream');
        const hit = fits(value);
        if (hit) return hit;
      }
    };
    const address = new URL(await wait((e) => e.event === 'endpoint' && e.data), c.url);
    if (address.origin !== new URL(c.url).origin) throw new Error('the server points to another host'); // the headers can hold a token
    const post = async (x) => {
      const a = await fetch(address, { method: 'POST', signal, headers: { 'content-type': 'application/json', ...(c.headers || {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...x }) });
      if (!a.ok) throw new Error(`HTTP ${a.status}`);
      await a.body?.cancel();
    };
    const question = async (x) => {
      await post(x);
      const m = await wait((e) => { const v = e.event === 'message' ? parseOr(e.data, null) : null; return v?.id === x.id ? v : null; });
      if (m.error) throw new Error(m.error.message);
      return m.result;
    };
    const init = await question({ id: 1, method: 'initialize', params: INIT });
    await post({ method: 'notifications/initialized' });
    const list = await question({ id: 2, method: 'tools/list', params: {} });
    return { ok: true, server: init?.serverInfo, tools: (list?.tools || []).length };
  } catch (e) { return { ok: false, error: e.name === 'TimeoutError' ? `no answer within ${ms / 1000} s` : e.message }; } finally { end.abort(); }
}

const TESTS = { stdio: testStdio, sse: testSse };

async function testHttp(c, ms) {
  const signal = AbortSignal.timeout(ms);
  let session = null;
  const question = async (x) => {
    const r = await fetch(c.url, { method: 'POST', signal, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(c.headers || {}), ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...x }) });
    session = r.headers.get('mcp-session-id') || session;
    if (!r.ok && r.status !== 202) throw new Error(`HTTP ${r.status}`);
    const t = await r.text();
    if (!t) return null;
    const json = (r.headers.get('content-type') || '').includes('event-stream') ? t.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop() : t;
    const m = JSON.parse(json);
    if (m.error) throw new Error(m.error.message);
    return m.result;
  };
  try {
    const init = await question({ id: 1, method: 'initialize', params: INIT });
    await question({ method: 'notifications/initialized' }).catch(() => {});
    const list = await question({ id: 2, method: 'tools/list', params: {} });
    return { ok: true, server: init?.serverInfo, tools: (list?.tools || []).length };
  } catch (e) { return { ok: false, error: e.name === 'TimeoutError' ? `no answer within ${ms / 1000} s` : e.message }; }
}

export async function test(name) {
  const servers = allServers();
  // Own keys only: a name from the URL like "constructor" must not find Object.prototype.
  if (!Object.hasOwn(servers, name)) throw new Error('Unknown MCP server.');
  const c = servers[name];
  const start = Date.now();
  const r = await (Object.hasOwn(TESTS, kind(c)) ? TESTS[kind(c)] : testHttp)(c, 30000);
  const result = {
    ok: r.ok, tools: r.tools ?? null, error: r.ok ? null : withoutSecrets(r.error, c) || 'unknown error',
    server: r.server ? `${r.server.name || ''} ${r.server.version || ''}`.trim().slice(0, 80) : null,
    ms: Date.now() - start, time: Date.now(),
  };
  keepStatus(name, { test: result });
  if (!r.ok) event('error', `MCP server ${name} fails the test: ${result.error}`);
  return result;
}
