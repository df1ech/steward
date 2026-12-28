// The one source of Steward's settings: defaults in code < <dir>/steward.toml < <dir>/targets.toml < <dir>/conf.d/*.toml
// (alphabetical) < STEWARD_* environment variables. <dir> is STEWARD_CONFIG_DIR or /etc/steward.
// Tables merge key by key; arrays and scalars are replaced as a whole. Every value is validated against SCHEMA (lib/config-schema.js); problems
// are collected (file + key + message) instead of thrown, so `steward config check` can list them all and server.js can
// refuse to start with a clear message. No other module reads STEWARD_* variables or holds hosts, addresses or users.
// Secrets never live in the TOML files: a *_credential key names a file that systemd LoadCredential= provides.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { setLogLevel } from './log.js';
import { bothExist, channelLines, layerFiles, llmUrl, mask, missingProblems, plainHttpProblems, suggest } from './config-rules.js';
import { APP_DIR, SCHEMA, SCHEMA_VERSION } from './config-schema.js';
import { ID, checkValue } from './config-types.js';

export { APP_DIR };

const DEFAULT_DIR = '/etc/steward';
const MAX_FILE_BYTES = 1024 * 1024;
const FALSE_WORDS = new Set(['false', 'off', '0', 'no', 'uit']);
const TRUE_WORDS = new Set(['true', 'on', '1', 'yes', 'aan']);

// Only these tables may appear in targets.toml.
const TARGETS_FILE_TABLES = new Set(['target', 'mcp_server']);

// The documented override layer: environment variable → key → parser of the text value.
const num = (s) => (s.trim() !== '' && Number.isFinite(Number(s)) ? Number(s) : s);
const bool = (s) => (FALSE_WORDS.has(s.trim().toLowerCase()) ? false : TRUE_WORDS.has(s.trim().toLowerCase()) ? true : s);
const pathList = (s) => s.split(':').filter(Boolean); // a relative entry is refused by the path type, not dropped
/** @type {Record<string, [string, ((s: string) => unknown)?]>} */
const ENV = {
  STEWARD_CERT: ['server.tls.cert_dir'], STEWARD_PORT: ['server.port', num], STEWARD_ADDRESS: ['server.bind'], STEWARD_TTYD: ['server.ttyd_socket'],
  STEWARD_RP_ID: ['auth.rp_id'], STEWARD_FIRST_ADMIN: ['auth.first_admin'], STEWARD_MULTI_USER: ['auth.multi_user', bool], STEWARD_CT: ['self.ct_id', num],
  STEWARD_DATA: ['paths.data_dir'], STEWARD_HOME: ['paths.home'], STEWARD_WORKDIR: ['paths.workdir'],
  STEWARD_CLAUDE_DIR: ['paths.claude.dir'], STEWARD_CLAUDE_JSON: ['paths.claude.json'], STEWARD_CLAUDE_BIN: ['paths.claude.bin'],
  STEWARD_CREDENTIALS: ['paths.claude.credentials'], STEWARD_PROJECTS: ['paths.projects'], STEWARD_MEMORY: ['paths.memory'],
  STEWARD_WORKPLANS: ['paths.workplans'], STEWARD_REPORTS: ['paths.reports'], STEWARD_MEASUREMENTS: ['paths.measurements'],
  STEWARD_BACKUPS: ['paths.backups'], STEWARD_HANDOFF: ['paths.handoff'], STEWARD_ANALYSIS: ['paths.analysis'],
  STEWARD_ATTACHMENTS: ['paths.attachments'], STEWARD_MACHINES: ['paths.machines_json'], STEWARD_WEB_LOG: ['paths.web_log'],
  STEWARD_INTERN: ['paths.intern_socket'], STEWARD_PERMISSION: ['paths.permission_socket'], STEWARD_SSH_DIR: ['paths.ssh_dir'],
  STEWARD_FILE_VIEW_ROOTS: ['paths.file_view_roots', pathList],
  STEWARD_REPO_VIEW_DIRS: ['repo_view.dirs', pathList],
  STEWARD_CHANGE_LOG_HELPER: ['paths.helpers.change_log'], STEWARD_FALLBACK_HELPER: ['paths.helpers.fallback'], STEWARD_WATCHER_HELPER: ['paths.helpers.start_watcher'],
  STEWARD_VOICE_STT_URL: ['voice.stt_url'],
  STEWARD_MAX_MESSAGE_MB: ['limits.max_message_mb', num], STEWARD_WORKPLAN_PARALLEL: ['limits.workplan_parallel', num],
  STEWARD_FORK_POLL_MS: ['limits.fork_poll_ms', num], STEWARD_MCP_AUTO_OFF_AFTER: ['limits.mcp_auto_off_after', num], STEWARD_TOOL_HANG_MINUTES: ['limits.tool_hang_minutes', num],
  STEWARD_WAIT_WATCH: ['limits.wait_watch'],
  STEWARD_LIMIT_USAGE: ['limits.usage_fetch', bool], STEWARD_LIMIT_SINCE: ['limits.since'],
  STEWARD_SESSION_STOP: ['limits.session_stop', num], STEWARD_SESSION_SERIAL: ['limits.session_serial', num],
  STEWARD_API_KEYS: ['api_keys.enabled', bool],
  STEWARD_RDNS: ['network.reverse_dns', bool], STEWARD_LOG_LEVEL: ['log.level'], STEWARD_TIME_ZONE: ['ui.time_zone'], STEWARD_LOCALE: ['ui.locale'],
  STEWARD_BACKUP_HOST: ['backup.host'], STEWARD_LOCAL_HOST: ['local_llm.host'], STEWARD_LOCAL_USER: ['local_llm.ssh_user'],
  STEWARD_LOCAL_URL: ['local_llm.url'], STEWARD_SEARXNG: ['web.searxng_url'], STEWARD_MEMORY_HOST: ['memory.host'],
  STEWARD_PLAYGROUND: ['playground.key_dir'], STEWARD_FORGEJO_URL: ['forgejo.url'], STEWARD_FORGEJO_CA: ['forgejo.ca_file'], STEWARD_HA_TOKEN_FILE: ['notify.ha.token_file'],
};
// Variables Steward sets for its own child processes: runtime state, not configuration.
const RUNTIME_ENV = ['STEWARD_CONVERSATION', 'STEWARD_DENY', 'STEWARD_SOCKET', 'STEWARD_CONFIG_DIR'];
// Read by the unit and the root helpers from /etc/steward/env (which systemd also passes to Steward), not by the app.
const DEPLOY_ENV = ['STEWARD_NODE', 'STEWARD_USER', 'STEWARD_CHANGE_LOG', 'STEWARD_LEVER_KEEP'];
const SSH_KEY_ENV = /^STEWARD_SSH_KEY_[A-Z0-9_]+$/;

// ---------- helpers ----------

const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
const plain = (v) => (Array.isArray(v) ? v.map(plain) : isTable(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v);

const get = (obj, key) => key.split('.').reduce((o, k) => o?.[k], obj);
const child = (obj, k) => { obj[k] ??= {}; return obj[k]; };

// Walks one layer (parsed file or env values) against the schema and writes valid values into `into`.
// ctx = { sources, source, problems }.
function apply(layer, schema, into, ctx, prefix = '') {
  for (const [k, v] of Object.entries(layer)) {
    const key = prefix ? `${prefix}.${k}` : k;
    const spec = schema[k];
    if (!spec) ctx.problems.push({ level: 'error', source: ctx.source, key, msg: `unknown key${suggest(k, Object.keys(schema))}` });
    else if (spec.leaf) applyLeaf(spec, v, into, k, key, ctx);
    else if (!isTable(v)) ctx.problems.push({ level: 'error', source: ctx.source, key, msg: 'expected a table' });
    else if (spec.map) applyMap(spec.map, v, child(into, k), key, ctx);
    else apply(v, spec, child(into, k), ctx, key);
  }
}
function applyLeaf(spec, v, into, k, key, ctx) {
  try {
    into[k] = checkValue(spec.type, v instanceof Date && spec.type !== 'datetime' ? String(v) : v);
    ctx.sources[key] = ctx.source;
  } catch (e) { ctx.problems.push({ level: 'error', source: ctx.source, key, msg: e.message }); }
}
function applyMap(entrySchema, v, into, key, ctx) {
  for (const [id, entry] of Object.entries(v)) {
    const at = `${key}.${id}`;
    if (id in Object.prototype) ctx.problems.push({ level: 'error', source: ctx.source, key: at, msg: 'reserved id' });
    else if (!ID.test(id)) ctx.problems.push({ level: 'error', source: ctx.source, key: at, msg: 'invalid id: lower case, digits, - and _, at most 40' });
    else if (!isTable(entry)) ctx.problems.push({ level: 'error', source: ctx.source, key: at, msg: 'expected a table' });
    else apply(entry, entrySchema, child(into, id), ctx, at);
  }
}

// Fills defaults (static first, computed after, so a computed default sees every explicit value).
function fillDefaults(schema, into, sources, prefix, computed) {
  for (const [k, spec] of Object.entries(schema)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (spec.leaf) {
      if (Object.hasOwn(into, k)) continue;
      if (typeof spec.def === 'function') computed.push([into, k, spec.def, key]);
      else { into[k] = Array.isArray(spec.def) ? [...spec.def] : spec.def; sources[key] = 'default'; }
    } else if (spec.map) {
      for (const [id, entry] of Object.entries(child(into, k))) fillDefaults(spec.map, entry, sources, `${key}.${id}`, computed);
    } else {
      fillDefaults(spec, child(into, k), sources, key, computed);
    }
  }
}

function readLayerFile(file, problems) {
  let text;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    if (st.size > MAX_FILE_BYTES) { problems.push({ level: 'error', source: file, key: '', msg: 'file larger than 1 MB' }); return null; }
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') problems.push({ level: 'error', source: file, key: '', msg: `cannot read (${e.code || e.message})` });
    return null;
  }
  try { return plain(parseToml(text)); } catch (e) {
    problems.push({ level: 'error', source: file, key: '', msg: `TOML syntax: ${String(e.message).split('\n')[0]}` });
    return null;
  }
}

function setKey(obj, key, value) {
  const parts = key.split('.');
  const last = parts.pop();
  let o = obj;
  for (const p of parts) o = (o[p] ??= {});
  o[last] = value;
}

const expand = (p, homeDir) => (typeof p === 'string' ? p.replace(/^~(?=\/|$)/, homeDir) : p);
function expandPaths(schema, into, homeDir) {
  for (const [k, spec] of Object.entries(schema)) {
    if (into[k] == null) continue;
    if (spec.leaf) {
      if (spec.type === 'path') into[k] = expand(into[k], homeDir);
      else if (spec.type?.list === 'path') into[k] = into[k].map((p) => expand(p, homeDir));
    } else if (spec.map) for (const e of Object.values(into[k])) expandPaths(spec.map, e, homeDir);
    else expandPaths(spec, into[k], homeDir);
  }
}

// ssh destination user@address of a target, or null.
function sshDestination(t) {
  const host = t?.addresses?.[0] || t?.hostnames?.[0];
  return host ? (t.ssh_user ? `${t.ssh_user}@${host}` : host) : null;
}

// The issue buttons are on with a url and at least one repository; the first repository is the default.
function resolveForgejo(f) {
  f.active = Boolean(f.enabled && f.url && f.repos.length);
  f.default_repo ??= f.repos[0] ?? null;
}

// Resolves the services against the targets: who is reachable where, and which features are on.
function resolveServices(c, problems) {
  const target = (section, id) => {
    if (!id) return null;
    const t = c.target[id];
    if (!t) problems.push({ level: 'error', source: 'config', key: `${section}.target`, msg: `target "${id}" does not exist` });
    return t || null;
  };
  const b = c.backup, bt = target('backup', b.target);
  b.host ??= sshDestination(bt);
  b.target_name = bt?.name ?? (b.host ? String(b.host).replace(/^[^@]*@/, '') : null);
  b.active = Boolean(b.enabled && b.host && b.path && bt?.enabled !== false);

  const l = c.local_llm, lt = target('local_llm', l.target);
  l.host ??= lt?.addresses?.[0] ?? lt?.hostnames?.[0] ?? null;
  l.ssh_user ??= lt?.ssh_user ?? null;
  l.url ??= llmUrl(l.host);
  l.target_name = lt?.name ?? l.host;
  l.active = Boolean(l.enabled && l.host && l.url && Object.keys(l.model).length && lt?.enabled !== false);

  const m = c.memory, mt = target('memory', m.target);
  m.host ??= sshDestination(mt);
  m.target_name = mt?.name ?? (m.host ? String(m.host).replace(/^[^@]*@/, '') : null);
  m.active = Boolean(m.enabled && m.host && mt?.enabled !== false);
  const p = c.playground, pt = target('playground', p.target);
  p.host = sshDestination(pt);
  p.target_name = pt?.name ?? null;
  p.address = pt?.addresses?.[0] ?? null;
  p.ssh_user = pt?.ssh_user ?? null;
  p.active = Boolean(p.enabled && p.host && pt?.enabled !== false);
  m.key_dir ??= p.key_dir;
  c.web.active = Boolean(c.web.enabled && c.web.searxng_url);
  resolveForgejo(c.forgejo);
  c.notify.push.active = c.notify.push.enabled;
  c.notify.ha.active = Boolean(c.notify.ha.enabled && c.notify.ha.url && c.notify.ha.script);
  for (const [id, s] of Object.entries(c.mcp_server)) if (s.target) target(`mcp_server.${id}`, s.target);
}

function crossChecks(c, problems) {
  const owner = new Map();
  const claim = (value, who) => {
    if (owner.has(value) && owner.get(value) !== who) problems.push({ level: 'error', source: 'config', key: `target.${who}`, msg: `${value} also belongs to ${owner.get(value)}` });
    else owner.set(value, who);
  };
  for (const a of [...c.self.addresses, ...c.self.hostnames]) claim(a, 'self');
  for (const [id, t] of Object.entries(c.target)) {
    if (!t.name) problems.push({ level: 'error', source: 'config', key: `target.${id}.name`, msg: 'missing' });
    for (const a of [...t.addresses, ...t.hostnames, ...t.fqdns]) claim(a, id);
    if (t.name) claim(`name ${t.name}`, id);
  }
  if (c.limits.session_serial >= c.limits.session_stop) problems.push({ level: 'error', source: 'config', key: 'limits.session_serial', msg: 'must be below limits.session_stop' }); // nosemgrep: node_logic_bypass — compares two configured limits, no access decision
  if (c.auth.rp_id && c.server.public_url && new URL(c.server.public_url).hostname !== c.auth.rp_id) {
    problems.push({ level: 'warning', source: 'config', key: 'auth.rp_id', msg: 'differs from the host of server.public_url' });
  }
  for (const [id, m] of Object.entries(c.local_llm.model)) for (const k of ['label', 'script', 'log']) {
    if (!m[k]) problems.push({ level: 'error', source: 'config', key: `local_llm.model.${id}.${k}`, msg: 'missing' });
  }
  for (const [id, s] of Object.entries(c.mcp_server)) if (!s.pattern) problems.push({ level: 'error', source: 'config', key: `mcp_server.${id}.pattern`, msg: 'missing' });
}
// Two values of which one may not pass the other.
function orderChecks(c, problems) {
  const order = (low, high, msg) => { if (get(c, low) > get(c, high)) problems.push({ level: 'error', source: 'config', key: low, msg }); };
  order('notify.hold_seconds', 'notify.max_hold_seconds', 'must be at most notify.max_hold_seconds');
  order('status.cleanup_min_days', 'status.cleanup_fix_days', 'must be at most status.cleanup_fix_days');
  if (c.status.certificate_error_days >= c.status.certificate_warn_days) problems.push({ level: 'error', source: 'config', key: 'status.certificate_error_days', msg: 'must be below status.certificate_warn_days' });
}
// A warning, not an error: Home Assistant often only speaks http on the LAN; allow_insecure records that choice.
function transportChecks(c, problems) {
  for (const key of ['lan_cidrs', 'vpn_cidrs']) if (c.network[key].some((n) => n.endsWith('/0'))) {
    problems.push({ level: 'warning', source: 'config', key: `network.${key}`, msg: 'a /0 network takes in every address' });
  }
  if (c.forgejo.active && /^http:/i.test(c.forgejo.url) && !c.forgejo.allow_insecure) { // nosemgrep: regex_dos — anchored literal prefix
    problems.push({ level: 'warning', source: 'config', key: 'forgejo.url', msg: 'http:// sends the token unencrypted; use https:// or set forgejo.allow_insecure = true' });
  }
  if (c.forgejo.active && c.forgejo.default_repo && !c.forgejo.repos.includes(c.forgejo.default_repo)) {
    problems.push({ level: 'error', source: 'config', key: 'forgejo.default_repo', msg: 'is not in forgejo.repos' });
  }
  if (c.notify.ha.active && /^http:/i.test(c.notify.ha.url) && !c.notify.ha.allow_insecure) { // nosemgrep: regex_dos — anchored literal prefix
    problems.push({ level: 'warning', source: 'config', key: 'notify.ha.url', msg: 'http:// sends the token unencrypted; use https:// or set notify.ha.allow_insecure = true' });
  }
}

// ---------- loading ----------

// A folder this user cannot enter (before the config is installed: /etc/steward 0700 root) = defaults + env only;
// an unreadable file inside a readable folder stays an error.
function accessibleDir(configDir, problems) {
  try { fs.accessSync(configDir, fs.constants.X_OK); return true; } catch (e) {
    if (e.code !== 'ENOENT') problems.push({ level: 'warning', source: configDir, key: '', msg: `not accessible (${e.code}): defaults and environment only` });
    return false;
  }
}
// The file layers in order: steward.toml, targets.toml, conf.d/*.toml.
function applyFiles(configDir, values, sources, problems, files) {
  for (const file of accessibleDir(configDir, problems) ? layerFiles(configDir, problems) : []) {
    const layer = readLayerFile(file, problems);
    if (!layer) continue;
    files.push(file);
    const name = path.relative(configDir, file);
    if (name === 'targets.toml') for (const k of Object.keys(layer).filter((t) => !TARGETS_FILE_TABLES.has(t))) {
      problems.push({ level: 'error', source: name, key: k, msg: 'only [target.*] and [mcp_server.*] belong in targets.toml' });
      delete layer[k];
    }
    if (name === 'steward.toml' && layer.schema !== undefined && layer.schema !== SCHEMA_VERSION) {
      problems.push({ level: 'error', source: name, key: 'schema', msg: `this Steward reads schema ${SCHEMA_VERSION}` });
    }
    apply(layer, SCHEMA, values, { sources, source: name, problems });
  }
}
// The highest layer: the documented STEWARD_* variables; other STEWARD_* names are reported (typos).
function applyEnv(env, values, sources, problems) {
  for (const [name, [key, parse = (s) => s]] of Object.entries(ENV)) {
    if (env[name] === undefined || env[name] === '') continue;
    const holder = {};
    setKey(holder, key, parse(env[name]));
    apply(holder, SCHEMA, values, { sources, source: `env ${name}`, problems });
  }
  for (const name of Object.keys(env).filter((n) => n.startsWith('STEWARD_'))) {
    if (!ENV[name] && !RUNTIME_ENV.includes(name) && !DEPLOY_ENV.includes(name) && !SSH_KEY_ENV.test(name)) {
      problems.push({ level: 'warning', source: `env ${name}`, key: '', msg: 'unknown STEWARD_ variable, ignored' });
    }
  }
}

// Pure: builds the effective config from a directory and an environment. → { config, sources, problems, files }
export function loadConfig({ dir = null, env = process.env } = {}) {
  const configDir = dir || env.STEWARD_CONFIG_DIR || DEFAULT_DIR;
  const problems = [], sources = {}, values = {}, files = [];
  applyFiles(configDir, values, sources, problems, files);
  applyEnv(env, values, sources, problems);
  const computed = [];
  fillDefaults(SCHEMA, values, sources, '', computed);
  values.dir = configDir;
  // A default that is computed from another path must see that path without its ~ (#728).
  const osHome = os.homedir();
  expandPaths(SCHEMA, values, values.paths?.home ? expand(values.paths.home, osHome) : osHome);
  for (const [into, k, def, key] of computed) {
    into[k] = def(values); sources[key] = 'default';
    for (const x of bothExist.get(values) ?? []) x.key ??= key;
  }
  for (const x of bothExist.get(values) ?? []) problems.push({ level: 'warning', source: 'config', key: x.key, msg: `both ${x.chosen} and ${x.other} exist: using ${x.chosen}; set ${x.key} or remove the other one` });
  expandPaths(SCHEMA, values, values.paths.home);
  resolveServices(values, problems);
  crossChecks(values, problems);
  orderChecks(values, problems);
  transportChecks(values, problems);
  problems.push(...plainHttpProblems(values), ...missingProblems(values));
  return { config: values, sources, problems, files };
}

// ---------- credentials ----------

// Which files of prompts.instructions_dir are prompt text: NN-*.md for Claude, local-NN-*.md for the local model.
// Other files there (health-report.md: the weekly report template) are read by name, never prompt text.
export const isInstructionFile = (name, local) => (local ? /^local-\d+-[^/]+\.md$/ : /^\d+-[^/]+\.md$/).test(name); // nosemgrep: regex_dos — anchored, one character class per part
// State of a credential without reading its content: 'present' | 'unreadable' (exists, but not for this user, or
// the directory hides it) | 'missing'. Under systemd only $CREDENTIALS_DIRECTORY counts; outside systemd (CLI, tests)
// <config dir>/credentials. The error code tells EACCES (there, not readable) from ENOENT; existsSync() cannot.
export function credentialFile(name, { env = process.env, dir = config.dir } = {}) {
  return path.join(env.CREDENTIALS_DIRECTORY || path.join(dir, 'credentials'), name);
}
export function credentialState(name, opts = {}) {
  if (!/^[\w.-]{1,64}$/.test(String(name))) return 'missing'; // nosemgrep: regex_dos — anchored, at most 64 characters
  try { fs.accessSync(credentialFile(name, opts), fs.constants.R_OK); return 'present'; }
  catch (e) { return e.code === 'EACCES' || e.code === 'EPERM' ? 'unreadable' : 'missing'; }
}
// The trimmed content, or null. Never logged; callers must not log it either.
export function readCredential(name, opts = {}) {
  if (!/^[\w.-]{1,64}$/.test(String(name))) return null; // nosemgrep: regex_dos — anchored, at most 64 characters
  try { return fs.readFileSync(credentialFile(name, opts), 'utf8').trim() || null; } catch { return null; }
}

// Explicit SSH key of a target from env STEWARD_SSH_KEY_<ID>[_<PURPOSE>] (documented override), or null.
export function sshKeyFromEnv(...parts) {
  const name = `STEWARD_SSH_KEY_${parts.join('_').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
  return process.env[name] ? { file: process.env[name], from: `env ${name}` } : null;
}

// ---------- report (steward config check | show) ----------

function flatten(obj, prefix, out) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isTable(v)) flatten(v, key, out);
    else out.push([key, mask(key, v)]);
  }
  return out;
}

function forgejoCredentialLines(c) {
  const name = c.forgejo.token_credential, st = credentialState(name, { dir: c.dir });
  if (st === 'missing') return [`warning: credential ${name}: missing, the issue buttons stay off`];
  return st === 'unreadable' ? [`info: credential ${name}: present, not readable as this user`] : [];
}

export { mask };

function haCredentialLines(c) {
  const name = c.notify.ha.token_credential, st = credentialState(name, { dir: c.dir });
  const user = (() => { try { return os.userInfo().username; } catch { return 'this user'; } })();
  if (st === 'unreadable') return [`info: credential ${name}: present, not readable as ${user}`];
  if (st !== 'missing') return [];
  return isReadable(c.notify.ha.token_file) ? [`warning: credential ${name}: missing, using notify.ha.token_file`] : [`error: credential ${name}: missing (needed by notify.ha)`];
}

// Lines for `steward config check`: { ok, lines }. Credentials a feature needs: missing = error, unreadable = info.
export function check(loaded = current) {
  const lines = [], c = loaded.config;
  let ok = true;
  for (const p of loaded.problems) {
    if (p.level !== 'warning') ok = false;
    lines.push(`${p.level === 'warning' ? 'warning' : 'error'}: ${p.source}${p.key ? `: ${p.key}` : ''}: ${p.msg}`);
  }
  if (c.notify.ha.active) { const ha = haCredentialLines(c); lines.push(...ha); ok &&= !ha.some((l) => l.startsWith('error:')); }
  if (c.forgejo.active) lines.push(...forgejoCredentialLines(c));
  lines.push(...channelLines(c.notify.channels, (name) => credentialState(name, { dir: c.dir })));
  for (const [k, p] of Object.entries(c.paths.helpers)) if (!isReadable(p, fs.constants.X_OK)) lines.push(`warning: paths.helpers.${k}: ${p} missing, that function is off`);
  lines.push(`files: ${loaded.files.length ? loaded.files.join(', ') : `none in ${c.dir} (defaults and environment only)`}`);
  return { ok, lines };
}
function isReadable(p, mode = fs.constants.R_OK) { try { fs.accessSync(p, mode); return true; } catch { return false; } }

// [[key, value, source]] of the effective configuration, secrets masked, credentials only by name and state.
export function show(loaded = current) {
  const { dir, ...rest } = loaded.config;
  const rows = flatten(rest, '', []).map(([k, v]) => [k, v, loaded.sources[k] || 'derived']);
  rows.push(['dir', dir, loaded.sources.dir || (process.env.STEWARD_CONFIG_DIR ? 'env STEWARD_CONFIG_DIR' : 'default')]);
  const cred = loaded.config.notify.ha.token_credential;
  if (cred) rows.push([`credential.${cred}`, credentialState(cred, { dir: loaded.config.dir }), 'credentials']);
  return rows;
}

// ---------- the configuration of this process ----------

const current = loadConfig();
export const config = current.config;
setLogLevel(config.log.level);
export const configSources = current.sources;
// Problems that stop the server (schema errors and missing required keys); warnings only go to the log.
export const configErrors = current.problems.filter((p) => p.level !== 'warning');
export const configWarnings = current.problems.filter((p) => p.level === 'warning');
export const runtime = {
  conversation: process.env.STEWARD_CONVERSATION || null,
  deny: process.env.STEWARD_DENY === '1',
  local: process.env.STEWARD_LOCAL === '1',
  permissionSocket: process.env.STEWARD_SOCKET || null,
};
export const formatProblem = (p) => `${p.source}${p.key ? `: ${p.key}` : ''}: ${p.msg}`;
