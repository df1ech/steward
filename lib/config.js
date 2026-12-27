// The one source of Steward's settings: defaults in code < <dir>/steward.toml < <dir>/targets.toml < <dir>/conf.d/*.toml
// (alphabetical) < STEWARD_* environment variables. <dir> is STEWARD_CONFIG_DIR or /etc/steward.
// Tables merge key by key; arrays and scalars are replaced as a whole. Every value is validated against SCHEMA; problems
// are collected (file + key + message) instead of thrown, so `steward config check` can list them all and server.js can
// refuse to start with a clear message. No other module reads STEWARD_* variables or holds hosts, addresses or users.
// Secrets never live in the TOML files: a *_credential key names a file that systemd LoadCredential= provides.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseToml } from 'smol-toml';
import { setLogLevel } from './log.js';

const DEFAULT_DIR = '/etc/steward';
const SCHEMA_VERSION = 1;
const MAX_FILE_BYTES = 1024 * 1024;
const FALSE_WORDS = new Set(['false', 'off', '0', 'no', 'uit']);
const TRUE_WORDS = new Set(['true', 'on', '1', 'yes', 'aan']);
import { bothExist, channelLines, httpUrl, layerFiles, llmUrl, mask, packageRepository, preferExisting, suggest } from './config-rules.js';

// ---------- value types ----------

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))*$/i;
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ()._-]{0,39}$/u;
const REPO = /^[\w.-]{1,64}\/[\w.-]{1,64}$/; // nosemgrep: regex_dos — anchored, bounded
const USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const isIp = (s) => net.isIP(s) !== 0;

function fail(msg) { throw new TypeError(msg); }
const TYPES = {
  str: (v) => (typeof v === 'string' ? v : fail('expected a string')),
  bool: (v) => (typeof v === 'boolean' ? v : fail('expected true or false')),
  int: (v) => (Number.isInteger(v) ? v : fail('expected an integer')),
  port: (v) => (Number.isInteger(v) && v >= 1 && v <= 65535 ? v : fail('expected a port number 1-65535')),
  margin: (v) => (v === 0 ? v : TYPES.fraction(v)),
  fraction: (v) => (typeof v === 'number' && v > 0 && v <= 1 ? v : fail('expected a number above 0 and at most 1')),
  ip: (v) => (typeof v === 'string' && isIp(v) ? v : fail('expected an IP address')),
  cidr: (v) => {
    const m = typeof v === 'string' ? /^([^/]+)\/(\d{1,3})$/.exec(v) : null;
    if (!m || !net.isIPv4(m[1]) || Number(m[2]) > 32) fail('expected an IPv4 network like 192.0.2.0/24');
    return v;
  },
  url: httpUrl,
  link: (v) => (v === '' ? v : httpUrl(v)), // '' = switched off
  path: (v) => (typeof v === 'string' && (path.isAbsolute(v) || /^~(\/|$)/.test(v)) && !v.split('/').includes('..') ? v : fail('expected an absolute path or ~/…')),
  repo: (v) => (typeof v === 'string' && REPO.test(v) ? v : fail('expected owner/name')),
  id: (v) => (typeof v === 'string' && ID.test(v) ? v : fail('expected an id: lower case, digits, - and _, at most 40')),
  name: (v) => (typeof v === 'string' && NAME.test(v) ? v : fail('expected a name of at most 40 letters, digits, spaces and ()._-')),
  hostname: (v) => (typeof v === 'string' && HOSTNAME.test(v) ? v.toLowerCase() : fail('expected a host name')),
  user: (v) => (typeof v === 'string' && USER.test(v) ? v : fail('expected a user name')),
  regex: (v) => { if (typeof v !== 'string') fail('expected a regular expression'); try { new RegExp(v.replaceAll('{self.ct_id}', '0'), 'i'); } catch (e) { fail(`invalid regular expression: ${e.message}`); } return v; },
  datetime: (v) => { const t = v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : fail('expected a date-time like 2026-01-01T00:00:00Z'); },
  locale: (v) => { try { return typeof v === 'string' && Intl.getCanonicalLocales(v).length === 1 ? Intl.getCanonicalLocales(v)[0] : fail('expected a locale like en-GB'); } catch { return fail('expected a locale like en-GB'); } },
  timezone: (v) => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return v; } catch { return fail('expected a time zone like Europe/Amsterdam'); } },
  hhmm: (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fail('expected a time HH:MM')),
};
const list = (t) => ({ list: t });
const oneOf = (...values) => ({ oneOf: values });
// An integer with limits (#471): 0 or less stops a feature silently, a timer above 2^31 ms fires at once.
const intIn = (min, max) => ({ int: [min, max] });
const MB = intIn(1, 4096), SECONDS = intIn(1, 86_400), COUNT = intIn(1, 1000);

// A leaf: [type, default]. A default that is a function gets the (partly built) config and computes the value.
// null = not configured (the feature that needs it is off, or the key is required, see REQUIRED).
const leaf = (type, def = null) => ({ leaf: true, type, def });

const SERVICE = { enabled: leaf('bool', true) };
const TARGET = {
  name: leaf('name'), kind: leaf(oneOf('host', 'vm', 'ct', 'workstation', 'appliance'), 'host'), enabled: leaf('bool', true),
  guest_id: leaf('int'), addresses: leaf(list('ip'), []), hostnames: leaf(list('hostname'), []), fqdns: leaf(list('hostname'), []),
  ports: leaf(list('port'), []), commands: leaf(list('str'), []), words: leaf(list('str'), []), script_words: leaf(list('str'), []),
  // Site scripts that only read when called with these leading arguments, e.g. "router-api.sh GET".
  read_only_commands: leaf(list('str'), []),
  serial_devices: leaf(list('path'), []), tmux_sessions: leaf(list('str'), []), ssh_user: leaf('user'), identity_file: leaf('path'),
  fallback: {
    kind: leaf(oneOf('proxmox-snapshot', 'files', 'pfsense-config')), paths: leaf(list('path'), []),
    match_dirs: leaf(list('path')), remote_dir: leaf('path'),
  },
};
const MODEL = {
  label: leaf('str'), script: leaf('str'), log: leaf('str'), vram_mib: leaf(intIn(0, 10_000_000), 0), vision: leaf('bool', false), start_max_ms: leaf(intIn(1000, 3_600_000), 60000),
};
// description: what the server is for, in a few words; the model choice uses it to decide whether a message needs it.
// One project of the Gemini code review (code_review.project.<id>): where its code is, how a change is found, and the
// private Forgejo repository its tickets go to (forgejo_repo_private_checked = date the privacy was confirmed).
const CODE_PROJECT = {
  label: leaf('name'), enabled: leaf('bool', true), path: leaf('path'), source: leaf(oneOf('git', 'copy'), 'git'), copies_dir: leaf('path'),
  forgejo_repo: leaf('repo'), forgejo_repo_private_checked: leaf('str'), exclude: leaf(list('str'), []), extensions: leaf(list('str'), []),
};
// One notification channel (#87). kinds: which events it gets; the secret is the credential file named in `credential`.
const CHANNEL = {
  enabled: leaf('bool', false), preset: leaf(oneOf('ntfy', 'telegram', 'gotify', 'json-webhook')), url: leaf('url'), credential: leaf('str'),
  chat_id: leaf('str'), kinds: leaf(list(oneOf('permission', 'plan', 'error', 'done')), ['permission', 'plan', 'error']),
  include_title: leaf('bool', false), allow_insecure: leaf('bool', false),
};
const MCP_SERVER = { target: leaf('id'), pattern: leaf('regex'), readonly_tool_pattern: leaf('regex'), description: leaf('str') };

const home = (c) => c.paths.home;
// The app folder (this file is lib/config.js inside it), wherever the tree is installed.
export const APP_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HOST_INTL = Intl.DateTimeFormat().resolvedOptions();
// Accept-Language for fetched web pages: the locale's language first, English as fallback.
const acceptLanguage = (locale) => { const lang = String(locale).split('-')[0].toLowerCase(); return lang === 'en' ? 'en' : `${lang},en;q=0.8`; };
const under = (base, ...p) => (c) => path.join(typeof base === 'function' ? base(c) : base, ...p);
const SCHEMA = {
  schema: leaf('int', SCHEMA_VERSION),
  server: {
    bind: leaf('ip', '0.0.0.0'), port: leaf('port', 443), public_url: leaf('url'),
    tls: { cert_dir: leaf('path') }, ttyd_socket: leaf('path', '/run/claude-ttyd/ttyd.sock'),
    status_services: leaf(list('str'), ['steward', 'claude-ttyd', 'claude-tmux', 'nftables', 'certbot.timer']),
  },
  auth: { rp_id: leaf('hostname'), rp_name: leaf('str', 'Steward'), origin: leaf('url'), first_admin: leaf('user', 'admin') },
  self: {
    ct_id: leaf('int', 0), live_ct_id: leaf('int', 0), name: leaf('name', 'local'),
    addresses: leaf(list('ip'), []), hostnames: leaf(list('hostname'), []),
  },
  network: {
    lan_cidrs: leaf(list('cidr'), []), lan_name: leaf('str', 'LAN'), vpn_cidrs: leaf(list('cidr'), []), vpn_name: leaf('str', 'VPN'),
    domains: leaf(list('hostname'), []), reverse_dns: leaf('bool', true),
  },
  paths: {
    data_dir: leaf('path', '/var/lib/steward'), home: leaf('path', () => os.homedir()), workdir: leaf('path', home),
    claude: {
      dir: leaf('path', under(home, '.claude')), json: leaf('path', under(home, '.claude.json')),
      bin: leaf('path', under(home, '.local', 'bin', 'claude')), credentials: leaf('path', (c) => path.join(c.paths.claude.dir, '.credentials.json')),
    },
    projects: leaf('path', (c) => path.join(c.paths.claude.dir, 'projects', String(c.paths.workdir).replace(/[/.]/g, '-'))),
    memory: leaf('path', (c) => path.join(c.paths.projects, 'memory')),
    workplans: leaf('path', preferExisting(under(home, 'workplans'), under(home, 'werkplannen'))),
    reports: leaf('path', preferExisting((c) => path.join(c.paths.workplans, 'reports'), (c) => path.join(c.paths.workplans, 'verslagen'))),
    measurements: leaf('path', preferExisting((c) => path.join(c.paths.workplans, 'measurements.csv'), (c) => path.join(c.paths.workplans, 'metingen.csv'))),
    backups: leaf('path', under(home, 'backups')), handoff: leaf('path', under(home, 'handoffs')), analysis: leaf('path', under(home, 'analyse-tokens')),
    attachments: leaf('path', preferExisting((c) => path.join(c.paths.data_dir, 'attachments'), (c) => path.join(c.paths.data_dir, 'bijlagen'))), machines_json: leaf('path', (c) => path.join(c.dir, 'machines.json')),
    web_log: leaf('path', preferExisting((c) => path.join(c.paths.data_dir, 'local-web.log'), (c) => path.join(c.paths.data_dir, 'lokaal-web.log'))),
    intern_socket: leaf('path', '/run/steward/intern.sock'), permission_socket: leaf('path', '/run/steward/permission.sock'),
    ssh_dir: leaf('path', under(home, '.ssh')),
    file_view_roots: leaf(list('path'), ['~', APP_DIR, '/tmp', '/usr/local/bin', '/usr/local/sbin']),
    secret_globs: leaf(list('str'), []), // relative to paths.backups, never readable for the local model; trailing * = prefix
    // Site-specific secret paths (case-insensitive regexes on the full path), on top of the built-in list:
    // never shown in the file viewer, never readable for the local model.
    secret_patterns: leaf(list('regex'), []),
    // KEY=value files filling the variables of a `# steward-target:` declaration (lib/target/declared.js).
    target_vars: leaf(list('path'), ['~/.config/homelab-tools/config']), // a missing file is skipped
    // Root helpers called through sudo; a helper that is not installed turns its feature off.
    // Call syntax: deploy/helpers/steward-fallback and deploy/helpers/steward-change-log.
    helpers: {
      fallback: leaf('path', '/usr/local/sbin/steward-fallback'), change_log: leaf('path', '/usr/local/sbin/steward-change-log'),
      lever: leaf('path', '/usr/local/sbin/steward-lever'), start_watcher: leaf('path', '/usr/local/sbin/steward-start-watcher'),
    },
  },
  target_check: { harmless_settings: leaf(list('str'), ['HT_BROWSER_TEST_DIR']) }, // see lib/target/environment.js
  // Voice dictation (#101): off unless stt_url (the transcription endpoint of a self-hosted whisper server) is set.
  voice: { stt_url: leaf('url'), max_mb: leaf(MB, 10), timeout_ms: leaf(intIn(1000, 600_000), 60000) },
  limits: {
    max_message_mb: leaf(MB, 60), workplan_parallel: leaf(intIn(1, 50), 3), fork_poll_ms: leaf(intIn(250, 60_000), 2000), mcp_auto_off_after: leaf(intIn(0, 1000), 10),
    tool_hang_minutes: leaf(intIn(0, 10_080), 180), wait_watch: leaf('str', ''),
    usage_fetch: leaf('bool', true), since: leaf('datetime'),
    session_stop: leaf('fraction', 0.95), session_serial: leaf('fraction', 0.60), week_stop: leaf('fraction', 0.96), week_serial: leaf('fraction', 0.95), week_ahead: leaf('margin', 0.10),
  },
  // Host defaults; locale formats dates and numbers in server texts.
  // Read-only git view (lib/repo-view.js): folders in paths.file_view_roots; empty = off.
  repo_view: { dirs: leaf(list('path'), []) },
  ui: { time_zone: leaf('timezone', () => HOST_INTL.timeZone || 'UTC'), locale: leaf('locale', () => HOST_INTL.locale || 'en-GB'), source_url: leaf('link', packageRepository) },
  // Commands in a Bash call that write to the change log; their calls are listed in the panel What has changed.
  // Default: the name of paths.helpers.change_log.
  change_log: { commands: leaf(list('id'), (c) => (c.paths.helpers.change_log ? [path.basename(c.paths.helpers.change_log)] : [])) },
  log: { level: leaf(oneOf('debug', 'info', 'warn', 'error'), 'info') },
  // Claude CLI version guard (lib/cli-version.js): pin_version = the only accepted version; guard block = no chat turns on an
  // unpinned or untested version; Steward's own CLI processes never auto-update.
  claude_cli: { pin_version: leaf('str'), guard: leaf(oneOf('warn', 'block'), 'warn'), disable_autoupdater: leaf('bool', true) },
  // Weekly npm audit of package-lock.json (lib/dep-scan.js); off by default: it contacts the npm registry.
  dep_scan: {
    enabled: leaf('bool', false), interval_hours: leaf(intIn(1, 596), 168), npm: leaf('path', () => path.join(path.dirname(process.execPath), 'npm')),
    accepted_file: leaf('path', () => path.join(APP_DIR, 'deploy', 'security', 'accepted.json')),
  },
  backup: { ...SERVICE, target: leaf('id'), host: leaf('str'), path: leaf('path'), time: leaf('hhmm', '03:30'), keep: leaf(COUNT, 21) },
  local_llm: {
    ...SERVICE, target: leaf('id'), host: leaf('hostname'), ssh_user: leaf('user'), url: leaf('url'), models_dir: leaf('path'),
    run_user: leaf('user'), helper: leaf('path', '/usr/local/sbin/steward-llm'), model: { map: MODEL },
  },
  web: { ...SERVICE, searxng_url: leaf('url'), accept_language: leaf('str', (c) => acceptLanguage(c.ui.locale)) },
  memory: { ...SERVICE, target: leaf('id'), host: leaf('str'), command: leaf('str', '/usr/local/bin/memory --json'), key_dir: leaf('path') },
  playground: { ...SERVICE, target: leaf('id'), key_dir: leaf('path', preferExisting((c) => path.join(c.paths.data_dir, 'playground'), (c) => path.join(c.paths.data_dir, 'speeltuin'))) },
  code_review: {
    ...SERVICE, command: leaf('path'), scrub_command: leaf('path', '/usr/local/bin/plan-opschonen'),
    data_dir: leaf('path', (c) => path.join(c.paths.data_dir, 'code-review')), claude_model: leaf('str', 'opus'),
    // medium, not high (#215): on a test source with known bugs and decoys it gave the same verdicts, ~30% faster.
    claude_effort: leaf(oneOf('low', 'medium', 'high', 'xhigh', 'max'), 'medium'), claude_timeout: leaf(SECONDS, 600), claude_token_cap: leaf(intIn(1000, 100_000_000), 300_000),
    review_timeout: leaf(SECONDS, 1140), call_bytes: leaf(intIn(1024, 10_485_760), 120 * 1024), calls_max: leaf(COUNT, 6), tickets_max: leaf(COUNT, 15),
    triage_batch: leaf(COUNT, 10), scan_parallel: leaf(intIn(1, 50), 3), triage_parallel: leaf(intIn(1, 50), 2), reviews_per_day: leaf(COUNT, 3), keep_reviews: leaf(COUNT, 20), project: { map: CODE_PROJECT },
  },
  notify: {
    push: { ...SERVICE, vapid_subject: leaf('str', 'mailto:admin@localhost') },
    ha: { ...SERVICE, url: leaf('url'), script: leaf('str'), token_credential: leaf('str', 'ha-token'), token_file: leaf('path', under(home, '.homeassistant-token')), allow_insecure: leaf('bool', false) },
    // #87 generic channels (lib/push-channels.js): off until enabled = true; secret only via `credential`.
    channels: { map: CHANNEL },
  },
  forgejo: {
    ...SERVICE, url: leaf('url'), token_credential: leaf('str', 'forgejo-token'), ca_file: leaf('path'), allow_insecure: leaf('bool', false),
    repos: leaf(list('repo'), []), default_repo: leaf('repo'),
  },
  // Gemini review of work plans (lib/gemini-review.js); no command = off (the button is hidden). Times in seconds.
  gemini_review: {
    ...SERVICE, command: leaf('path'), rounds_max: leaf(COUNT, 5), claude_model: leaf('str', 'opus'),
    // #214: medium gave the same verdicts as high on the proof plan, faster and with ~1/3 of the tokens.
    claude_effort: leaf(oneOf('low', 'medium', 'high', 'xhigh', 'max'), 'medium'), claude_token_cap: leaf(intIn(1000, 100_000_000), 400_000),
    claude_timeout: leaf(SECONDS, 600), review_timeout: leaf(SECONDS, 1140), keep_rounds: leaf(COUNT, 20), series_per_hour: leaf(COUNT, 6),
    size_margin: leaf('fraction', 0.5),
  },
  // feat-11 (#119): API keys for external triggers; off by default (a key lets something outside start a chat).
  api_keys: { enabled: leaf('bool', false), rate_per_minute: leaf(intIn(1, 6000), 30) },
  prompts: { instructions_dir: leaf('path', (c) => path.join(c.dir, 'instructions.d')) },
  // #129 browser tool: an installed MCP server (e.g. Playwright MCP); off by default.
  // #225 offer_file: roots empty = the working folder.
  offer_file: { roots: leaf(list('path'), []), max_mb: leaf(MB, 200) },
  browser_tool: { enabled: leaf('bool', false), command: leaf('path'), args: leaf(list('str'), []), allow_actions: leaf('bool', false) },
  target: { map: TARGET },
  mcp_server: { map: MCP_SERVER },
};
// Required for the server to start (config check reports them; other commands do not need them).
const REQUIRED = ['auth.rp_id', 'server.tls.cert_dir'];
// Only these tables may appear in targets.toml.
const TARGETS_FILE_TABLES = new Set(['target', 'mcp_server']);

// The documented override layer: environment variable → key → parser of the text value.
const num = (s) => (s.trim() !== '' && Number.isFinite(Number(s)) ? Number(s) : s);
const bool = (s) => (FALSE_WORDS.has(s.trim().toLowerCase()) ? false : TRUE_WORDS.has(s.trim().toLowerCase()) ? true : s);
const pathList = (s) => s.split(':').filter(Boolean); // a relative entry is refused by the path type, not dropped
/** @type {Record<string, [string, ((s: string) => unknown)?]>} */
const ENV = {
  STEWARD_CERT: ['server.tls.cert_dir'], STEWARD_PORT: ['server.port', num], STEWARD_ADDRESS: ['server.bind'], STEWARD_TTYD: ['server.ttyd_socket'],
  STEWARD_RP_ID: ['auth.rp_id'], STEWARD_FIRST_ADMIN: ['auth.first_admin'], STEWARD_CT: ['self.ct_id', num],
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
const DEPLOY_ENV = ['STEWARD_NODE', 'STEWARD_CHANGE_LOG'];
const SSH_KEY_ENV = /^STEWARD_SSH_KEY_[A-Z0-9_]+$/;

// ---------- helpers ----------

const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
const plain = (v) => (Array.isArray(v) ? v.map(plain) : isTable(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v);

function checkValue(type, v) {
  if (typeof type === 'string') return TYPES[type](v);
  if (type.int) return Number.isInteger(v) && v >= type.int[0] && v <= type.int[1] ? v : fail(`expected an integer from ${type.int[0]} to ${type.int[1]}`);
  if (type.oneOf) return type.oneOf.includes(v) ? v : fail(`expected one of ${type.oneOf.join(', ')}`);
  if (!Array.isArray(v)) fail('expected a list');
  return v.map((x, i) => { try { return checkValue(type.list, x); } catch (e) { return fail(`item ${i + 1}: ${e.message}`); } });
}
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

function getKey(obj, key) { return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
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
  transportChecks(values, problems);
  for (const key of REQUIRED) if (getKey(values, key) == null) problems.push({ level: 'required', source: 'config', key, msg: 'not set (required to start the server)' });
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
