// Adding, importing and removing MCP servers from the web UI. The one target is CLAUDE_JSON (lib/paths.js, key
// mcpServers = Claude Code's user scope), the file lib/mcp.js reads for every chat; the mcp-*.json files in the data
// folder are per-turn copies and are never edited. Nothing is executed: the JSON is checked against a strict schema
// and only the mcpServers key is changed, with a version of the old file kept (lib/versioned-file.js, mode 0600).
// Adding takes two steps: preview shows the full command a chat will start (env and header values masked) with a
// confirmation code; add only accepts that exact server with that code, so what runs is what the admin saw.
import path from 'node:path';
import crypto from 'node:crypto';
import { CLAUDE_JSON, isInside } from './paths.js';
import { config } from './config.js';
import { DATA, event } from './db.js';
import { httpError } from './http-error.js';
import { shq } from './shell-quote.js';
import { mask, maskArgs } from './mask.js';
import { MCP_SERVER as LOCAL_WEB_SERVER } from './local-tools.js';
import { readVersioned, writeVersioned } from './versioned-file.js';
import { MAX_BYTES as CLAUDE_JSON_MAX } from './claude-json-snapshot.js';

const BACKUP_DIR = path.join(DATA, 'back-ups', 'claude-json');
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
// Names Steward gives its own servers in every chat (permission server, web tools of the local model).
const RESERVED = new Set(['steward', LOCAL_WEB_SERVER]);
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;
const MAX_ARGS = 64, MAX_ITEMS = 64, MAX_VALUE = 4096, MAX_JSON = 64 * 1024, MAX_IMPORT = 50;
const RETRIES = 3; // the CLI rewrites CLAUDE_JSON on its own; a write that loses that race reads again
// Per process: a confirmation code from before a restart is simply asked again.
const CONFIRM_KEY = crypto.randomBytes(32);

const root = () => path.dirname(CLAUDE_JSON);
function target() {
  // Never in Steward's config folder (root-owned site settings) or its data folder.
  for (const r of [config.dir, config.paths.data_dir].filter(Boolean)) {
    if (isInside(CLAUDE_JSON, r)) throw httpError('The MCP configuration may not live in Steward\'s config or data folder.', 403);
  }
  return CLAUDE_JSON;
}

// NUL or a line break: a command or argument with one would show up differently than it runs.
const breaksLine = (v) => ['\0', '\r', '\n'].some((c) => v.includes(c));
const plainString = (v, what, max = MAX_VALUE) => {
  if (typeof v !== 'string' || !v || v.length > max || breaksLine(v)) throw httpError(`${what}: a non-empty single-line text of at most ${max} characters.`, 400);
  return v;
};
function stringMap(v, what, keyRe) {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw httpError(`${what}: an object of texts.`, 400);
  const e = Object.entries(v);
  if (e.length > MAX_ITEMS) throw httpError(`${what}: at most ${MAX_ITEMS} entries.`, 400);
  for (const [k, x] of e) {
    if (!keyRe.test(k)) throw httpError(`${what}: invalid name '${k.slice(0, 40)}'.`, 400);
    if (typeof x !== 'string' || x.length > MAX_VALUE || x.includes('\0')) throw httpError(`${what}.${k}: a text of at most ${MAX_VALUE} characters.`, 400);
  }
  return Object.fromEntries(e);
}

// → the server config in its canonical form, or throws 400. Unknown keys are refused, not dropped: a typo must not
// silently start something other than what was meant.
export function normalise(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw httpError('The server must be a JSON object.', 400);
  const type = c.type ?? (c.url !== undefined ? 'http' : 'stdio');
  if (type === 'stdio') return normaliseStdio(c);
  if (type === 'http' || type === 'sse') return normaliseRemote(c, type);
  throw httpError('type: stdio, http or sse.', 400);
}

function onlyKeys(c, allowed, what) {
  const extra = Object.keys(c).filter((k) => !allowed.includes(k));
  if (extra.length) throw httpError(`Unknown keys for ${what} server: ${extra.join(', ')}.`, 400);
}

function normaliseStdio(c) {
  onlyKeys(c, ['type', 'command', 'args', 'env'], 'a stdio');
  const args = c.args ?? [];
  if (!Array.isArray(args) || args.length > MAX_ARGS) throw httpError(`args: a list of at most ${MAX_ARGS} texts.`, 400);
  args.forEach((a, i) => { if (typeof a !== 'string' || a.length > MAX_VALUE || breaksLine(a)) throw httpError(`args[${i}]: a single-line text.`, 400); });
  const env = stringMap(c.env, 'env', ENV_KEY);
  return { type: 'stdio', command: plainString(c.command, 'command'), args: [...args], ...(env && Object.keys(env).length ? { env } : {}) };
}

function normaliseRemote(c, type) {
  onlyKeys(c, ['type', 'url', 'headers'], `an ${type}`);
  let u;
  try { u = new URL(plainString(c.url, 'url')); } catch (e) { throw e.statusCode ? e : httpError('url: not a valid URL.', 400); }
  if (!['http:', 'https:'].includes(u.protocol)) throw httpError('url: only http or https.', 400);
  if (u.username || u.password) throw httpError('url: no user or password in the URL; use a header.', 400);
  const headers = stringMap(c.headers, 'headers', HEADER);
  return { type, url: u.href, ...(headers && Object.keys(headers).length ? { headers } : {}) };
}

function checkName(name) {
  name = String(name ?? '');
  if (!NAME.test(name)) throw httpError('Invalid name: letters, digits, - _ . (at most 64).', 400);
  if (RESERVED.has(name.toLowerCase())) throw httpError(`The name '${name}' is used by Steward itself.`, 400);
  return name;
}

// What a chat will start, as one line: env and header values masked, the command and every argument in full.
export function commandLine(c) {
  if (c.type === 'stdio') {
    const env = Object.keys(c.env || {}).map((k) => `${k}=***`);
    return [...env, shq(c.command), ...c.args.map(shq)].join(' ');
  }
  const headers = Object.keys(c.headers || {}).map((k) => `${k}: ***`);
  return [`${c.type.toUpperCase()} ${c.url}`, ...headers].join(' · ');
}

// The same line for the event log, which is kept and goes into every backup: also without the secrets in the arguments
// (--api-key=...) or in an address (a key in the path, the query or behind the #), whether that is the address of the
// server or an argument of the command (npx mcp-remote https://...).
const KEY_IN_PATH = /(?<=\/)(?=[^/]*\d)[^/]{16,}/g;
const loggedAddress = (text) => text.replace(/([a-z][a-z0-9+.-]{0,20}:\/\/[^\s/?#"'<>]*)([^\s?#"'<>]*)(\?[^\s#"'<>]*)?(#[^\s"'<>]*)?/gi,
  (_all, origin, path, query, hash) => `${origin}${path.replace(KEY_IN_PATH, '***')}${query ? '?***' : ''}${hash ? '#***' : ''}`);
function loggedLine(c) {
  if (c.type === 'stdio') return mask(commandLine({ ...c, command: loggedAddress(c.command), args: maskArgs([c.command, ...c.args]).slice(1).map(loggedAddress) }));
  return mask(commandLine({ ...c, url: loggedAddress(c.url) }));
}

const canonical = (name, c) => JSON.stringify([name, c.type, c.command ?? null, c.args ?? null, c.env ? Object.entries(c.env).sort() : null, c.url ?? null, c.headers ? Object.entries(c.headers).sort() : null]);
const confirmCode = (name, c) => crypto.createHmac('sha256', CONFIRM_KEY).update(canonical(name, c)).digest('hex').slice(0, 32);
const sameCode = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function current() {
  const r = readVersioned(target(), root());
  let json = {};
  if (r.exists) {
    try { json = JSON.parse(r.text); } catch { throw httpError(`${CLAUDE_JSON} is not valid JSON; fix it in the terminal first.`, 409); }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw httpError(`${CLAUDE_JSON} is not a JSON object.`, 409);
  }
  return { json, version: r.version };
}
const servers = (json) => (json.mcpServers && typeof json.mcpServers === 'object' && !Array.isArray(json.mcpServers) ? json.mcpServers : {});

// Changes only mcpServers; everything else in the file (the CLI's own state) stays byte-for-byte as JSON.parse saw it.
function change(fn) {
  for (let i = 0; ; i++) {
    const { json, version } = current();
    const next = { ...json, mcpServers: fn({ ...servers(json) }) };
    const text = `${JSON.stringify(next, null, 2)}\n`;
    try { return writeVersioned(target(), text, { root: root(), expected: version, backupDir: BACKUP_DIR, mode: 0o600, maxBytes: CLAUDE_JSON_MAX }); }
    catch (e) { if (e.statusCode !== 409 || i >= RETRIES - 1) throw e; }
  }
}

// → { name, config (masked), command, confirm, exists }.
export function preview(name, raw) {
  name = checkName(name);
  if (Buffer.byteLength(JSON.stringify(raw ?? null)) > MAX_JSON) throw httpError('The server definition is too large.', 400);
  const c = normalise(raw);
  return { name, type: c.type, command: commandLine(c), confirm: confirmCode(name, c), exists: Object.hasOwn(servers(current().json), name) };
}

// Pasted JSON as Claude Desktop / .mcp.json writes it ({ mcpServers: { name: {...} } }) or the bare map.
// → [{ name, ok, error?, ...preview }] — nothing is written; each server is added on its own after confirming.
export function previewImport(text) {
  let j;
  try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch { throw httpError('Not valid JSON.', 400); }
  const map = j && typeof j === 'object' && !Array.isArray(j) && j.mcpServers ? j.mcpServers : j;
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw httpError('Expected { "mcpServers": { … } }.', 400);
  const entries = Object.entries(map);
  if (!entries.length || entries.length > MAX_IMPORT) throw httpError(`Between 1 and ${MAX_IMPORT} servers.`, 400);
  return entries.map(([name, c]) => {
    try { return { ok: true, ...preview(name, c) }; } catch (e) { return { name: String(name).slice(0, 64), ok: false, error: e.message }; }
  });
}

export function add(name, raw, confirm, who) {
  name = checkName(name);
  const c = normalise(raw);
  if (!sameCode(confirm, confirmCode(name, c))) throw httpError('Not confirmed, or the server changed after confirming: check the command again.', 409);
  change((all) => {
    if (Object.hasOwn(all, name)) throw httpError(`An MCP server named '${name}' already exists; remove it first.`, 409);
    return { ...all, [name]: c };
  });
  event('settings', `${who} added MCP server ${name}: ${loggedLine(c)}`);
  return { name, command: commandLine(c) };
}

// confirm must repeat the name: a stray request (or a double click on the wrong row) does not remove anything.
export function remove(name, confirm, who) {
  name = String(name ?? '');
  if (confirm !== name) throw httpError('Type the name of the server to confirm.', 409);
  change((all) => {
    if (!Object.hasOwn(all, name)) throw httpError('Unknown MCP server.', 404);
    delete all[name];
    return all;
  });
  event('settings', `${who} removed MCP server ${name} (old file kept as a version)`);
}
