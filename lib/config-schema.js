// Every key of the configuration with its type, its allowed range and its default: the values lib/config.js uses for what the
// files and the environment leave open. A new policy value (a limit, a period, a number of copies) gets a key here, a line in
// deploy/config/steward.example.toml and a row in the configuration reference of the manual (bin/test-policy-values.mjs).
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageRepository, preferExisting } from './config-rules.js';
import { EFFORTS } from '../public/js/shared-values.js';
import { intIn, leaf, list, oneOf, textTo } from './config-types.js';

export const SCHEMA_VERSION = 1;
const MB = intIn(1, 4096), SECONDS = intIn(1, 86_400), COUNT = intIn(1, 1000), DAYS = intIn(1, 365);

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
// The app folder (this file is lib/config-schema.js inside it), wherever the tree is installed.
export const APP_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HOST_INTL = Intl.DateTimeFormat().resolvedOptions();
// Accept-Language for fetched web pages: the locale's language first, English as fallback.
const acceptLanguage = (locale) => { const lang = String(locale).split('-')[0].toLowerCase(); return lang === 'en' ? 'en' : `${lang},en;q=0.8`; };
const under = (base, ...p) => (c) => path.join(typeof base === 'function' ? base(c) : base, ...p);
export const SCHEMA = {
  schema: leaf('int', SCHEMA_VERSION),
  server: {
    bind: leaf('ip', '0.0.0.0'), port: leaf('port', 443), public_url: leaf('url'),
    tls: { mode: leaf(oneOf('files', 'none'), 'files'), cert_dir: leaf('path') }, ttyd_socket: leaf('path', '/run/claude-ttyd/ttyd.sock'),
    status_services: leaf(list('str'), ['steward', 'claude-ttyd', 'claude-tmux', 'nftables', 'certbot.timer']),
  },
  auth: {
    rp_id: leaf('hostname'), rp_name: leaf('str', 'Steward'), origin: leaf('url'), first_admin: leaf('user', 'admin'),
    multi_user: leaf('bool', false), // everybody works through the one Claude login: only for use with an API key
    // Security limits: the range keeps every one of them on.
    session_max_days: leaf(intIn(1, 90), 30), login_attempts: leaf(intIn(3, 20), 5), login_block_minutes: leaf(intIn(5, 1440), 15),
    password_min_length: leaf(intIn(8, 128), 8), passkey_step_minutes: leaf(intIn(2, 15), 5),
  },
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
  // Voice dictation: off without stt_url (a whisper server).
  voice: { stt_url: leaf('url'), max_mb: leaf(MB, 10), max_seconds: leaf(intIn(10, 600), 120), timeout_ms: leaf(intIn(1000, 600_000), 60000) },
  limits: {
    max_message_mb: leaf(MB, 60), max_attachment_mb: leaf(intIn(1, 30), 15), max_attachments: leaf(intIn(1, 20), 10),
    workplan_parallel: leaf(intIn(1, 50), 8), fork_poll_ms: leaf(intIn(250, 60_000), 2000), mcp_auto_off_after: leaf(intIn(0, 1000), 10),
    tool_hang_minutes: leaf(intIn(0, 10_080), 180), wait_watch: leaf('str', ''),
    skill_ask_tokens: leaf(intIn(0, 10_000_000), 10_000),
    subchat_compact_tokens: leaf(intIn(40_000, 180_000), 155_000), turn_tokens_warning: leaf(intIn(0, 100_000_000), 10_000_000), // 0 = no warning
    busy_silent_max_minutes: leaf(intIn(10, 1440), 240), restart_wait_minutes: leaf(intIn(1, 240), 30),
    unattended_limit_resumes: leaf(intIn(0, 50), 8), restart_resumes: leaf(intIn(0, 20), 5),
    usage_fetch: leaf('bool', false), since: leaf('datetime'),
    session_stop: leaf('fraction', 0.95), session_serial: leaf('fraction', 0.60), week_stop: leaf('fraction', 0.96), week_serial: leaf('fraction', 0.95), week_ahead: leaf('margin', 0.10),
  },
  // How long Steward keeps its own copies and finished rows.
  retention: {
    checkpoint_days: leaf(DAYS, 30), fallback_days: leaf(DAYS, 30), db_copies: leaf(intIn(1, 10), 2), db_copy_days: leaf(DAYS, 30),
    claude_json_copies: leaf(intIn(3, 100), 10), claude_json_days: leaf(intIn(1, 90), 14), send_later_days: leaf(DAYS, 30),
    memory_versions: leaf(intIn(5, 500), 50), file_versions: leaf(intIn(5, 200), 20),
  },
  // Limits of "Allow + fallback first". timeout_seconds is for a guest snapshot; an archive of files gets two thirds of it, a
  // copy of one file a third.
  fallback: {
    snapshots_keep: leaf(intIn(1, 20), 3), storage_max_percent: leaf(intIn(50, 95), 85), max_copy_mb: leaf(intIn(10, 10_000), 200),
    timeout_seconds: leaf(intIn(30, 1800), 180),
  },
  // From how many days left the certificate is a warning and an error on the status page, and how long Claude Code should keep
  // its transcripts: below cleanup_min_days is a warning, cleanup_fix_days is what the button there writes.
  status: {
    certificate_warn_days: leaf(intIn(2, 60), 7), certificate_error_days: leaf(intIn(0, 14), 1),
    cleanup_min_days: leaf(intIn(30, 3650), 90), cleanup_fix_days: leaf(intIn(30, 3650), 365),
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
  // What 'auto' chooses (lib/auto.js), as "family/effort": per message light, medium or heavy, and for a work plan item without
  // a signal word by the size on its load line. The estimator weighs a message when the fixed rules leave doubt.
  models: { auto: {
    light: leaf('modelChoice', 'sonnet/low'), medium: leaf('modelChoice', 'sonnet/medium'), heavy: leaf('modelChoice', 'opus/medium'),
    item_small: leaf('modelChoice', 'sonnet/low'), item_medium: leaf('modelChoice', 'sonnet/medium'), item_large: leaf('modelChoice', 'sonnet/medium'),
    estimator: leaf('modelChoice', 'sonnet/low'), estimator_context: leaf(textTo(200), 'manages a home network and servers'),
  } },
  backup: { ...SERVICE, target: leaf('id'), host: leaf('str'), path: leaf('path'), time: leaf('hhmm', '03:30'), keep: leaf(COUNT, 21), queue_days: leaf(intIn(1, 90), 7) },
  local_llm: {
    ...SERVICE, target: leaf('id'), host: leaf('hostname'), ssh_user: leaf('user'), url: leaf('url'), models_dir: leaf('path'),
    run_user: leaf('user'), helper: leaf('path', '/usr/local/sbin/steward-llm'), model: { map: MODEL },
    unreachable_hint: leaf(textTo(80), ''), compact_window: leaf(intIn(8000, 1_000_000), 28_000),
  },
  web: { ...SERVICE, searxng_url: leaf('url'), accept_language: leaf('str', (c) => acceptLanguage(c.ui.locale)) },
  memory: { ...SERVICE, target: leaf('id'), host: leaf('str'), command: leaf('str', '/usr/local/bin/memory --json'), key_dir: leaf('path') },
  playground: { ...SERVICE, target: leaf('id'), key_dir: leaf('path', preferExisting((c) => path.join(c.paths.data_dir, 'playground'), (c) => path.join(c.paths.data_dir, 'speeltuin'))) },
  code_review: {
    ...SERVICE, command: leaf('path'), scrub_command: leaf('path', '/usr/local/bin/plan-opschonen'),
    data_dir: leaf('path', (c) => path.join(c.paths.data_dir, 'code-review')), claude_model: leaf('str', 'opus'),
    // medium, not high (#215): on a test source with known bugs and decoys it gave the same verdicts, ~30% faster.
    claude_effort: leaf(oneOf(...EFFORTS), 'medium'), claude_timeout: leaf(SECONDS, 600), claude_token_cap: leaf(intIn(1000, 100_000_000), 300_000),
    review_timeout: leaf(SECONDS, 1140), call_bytes: leaf(intIn(1024, 10_485_760), 120 * 1024), calls_max: leaf(COUNT, 6), tickets_max: leaf(COUNT, 15),
    triage_batch: leaf(COUNT, 10), scan_parallel: leaf(intIn(1, 50), 3), triage_parallel: leaf(intIn(1, 50), 2), reviews_per_day: leaf(COUNT, 3), keep_reviews: leaf(COUNT, 20), project: { map: CODE_PROJECT },
  },
  notify: {
    // A push about a chat somebody is looking at waits hold_seconds and is looked at again, max_hold_seconds in all.
    hold_seconds: leaf(intIn(0, 600), 120), max_hold_seconds: leaf(intIn(0, 3600), 300),
    // extra_hosts: push services next to the built-in ones of the browsers (lib/notifications.js); exact names.
    push: { ...SERVICE, vapid_subject: leaf('str', 'mailto:admin@localhost'), extra_hosts: leaf(list('fqdn'), []) },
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
    claude_effort: leaf(oneOf(...EFFORTS), 'medium'), claude_token_cap: leaf(intIn(1000, 100_000_000), 400_000),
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
  // MCP connectors of the signed-in Claude account that chats may use, by server address (* = wildcard); empty = none.
  account_connectors: { server_urls: leaf(list('str'), []) },
  target: { map: TARGET },
  mcp_server: { map: MCP_SERVER },
};
