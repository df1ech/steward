// Site-specific values come from the config, not from the code: defaults, derived keys, MCP descriptions, read-only
// site commands, change-log commands, prompt texts and the plan-lint hint. Usage: node bin/test-site-config.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { counter } from './fixtures/harness.mjs';
const { ok, done } = counter();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-config-'));
const sites = path.join(tmp, 'instructions.d');
fs.mkdirSync(sites);
fs.writeFileSync(path.join(sites, 'local-10-rules.md'), 'Site rule: the change log is {BACKUPS_DIR}/CHANGES.md.');
process.env.STEWARD_CONFIG_DIR = path.join(tmp, 'config');
fs.cpSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'config'), process.env.STEWARD_CONFIG_DIR, { recursive: true });
fs.appendFileSync(path.join(process.env.STEWARD_CONFIG_DIR, 'steward.toml'), `\n[prompts]\ninstructions_dir = "${sites}"\n`);
process.env.STEWARD_NODE = '/opt/node/bin/node';
process.env.STEWARD_MEMORY = path.join(tmp, 'memory'); // the prompt must not pick up the notes of the machine running the test
process.env.STEWARD_HOME = tmp;

const { loadConfig, config, configWarnings, APP_DIR } = await import('../lib/config.js');

// Defaults without any config file: generic values only.
const empty = path.join(tmp, 'empty');
fs.mkdirSync(empty);
const bare = loadConfig({ dir: empty, env: {} }).config;
const host = Intl.DateTimeFormat().resolvedOptions();
ok(bare.ui.time_zone === (host.timeZone || 'UTC') && bare.ui.locale === (host.locale || 'en-GB'), 'time zone and locale default to the host');
ok(bare.paths.helpers.fallback === '/usr/local/sbin/steward-fallback' && bare.paths.helpers.change_log === '/usr/local/sbin/steward-change-log', 'helpers default to the shipped steward-fallback / steward-change-log');
ok(JSON.stringify(bare.change_log.commands) === '["steward-change-log"]', 'change-log commands default to the name of the change-log helper');
ok(bare.paths.file_view_roots.includes(APP_DIR) && !bare.paths.file_view_roots.includes('/opt/steward/app') === (APP_DIR !== '/opt/steward/app'), 'the file viewer root is the app folder this code runs from');
// nosemgrep: node_secret — a command path and an empty pattern list, no secret value
ok(bare.memory.command === '/usr/local/bin/memory --json' && JSON.stringify(bare.paths.secret_patterns) === '[]', 'memory command and secret patterns have no site values by default');
ok(loadConfig({ dir: empty, env: { STEWARD_LOCALE: 'de-DE' } }).config.web.accept_language === 'de,en;q=0.8' && bare.web.accept_language === (String(bare.ui.locale).startsWith('en') ? 'en' : `${String(bare.ui.locale).split('-')[0]},en;q=0.8`), 'Accept-Language follows the locale');
ok(loadConfig({ dir: empty, env: { STEWARD_LOCALE: 'not a locale!' } }).problems.some((p) => p.key === 'ui.locale'), 'an invalid locale is a config error');
ok(loadConfig({ dir: empty, env: { STEWARD_CHANGE_LOG_HELPER: '/opt/x/my-log' } }).config.change_log.commands[0] === 'my-log', 'another change-log helper → its name is the command');
ok(!configWarnings.some((w) => /STEWARD_NODE/.test(w.source)), 'STEWARD_NODE (read by the unit and helpers) gives no warning');

// Fixture (a site config): values from the files.
ok(config.ui.locale === 'nl-NL' && config.ui.time_zone === 'Europe/Amsterdam', 'site locale and zone from steward.toml');
const { MCP_EXPLANATION } = await import('../lib/auto.js');
ok(Object.keys(MCP_EXPLANATION).sort().join(',') === 'pfsense,proxmox' && MCP_EXPLANATION.proxmox.startsWith('hypervisor'), 'MCP descriptions come from [mcp_server.*] description');
const { onlyRead } = await import('../lib/target.js');
ok(onlyRead('Bash', { command: 'pfapi.sh GET /status' }) && !onlyRead('Bash', { command: 'pfapi.sh POST /x' }) && !onlyRead('Bash', { command: 'pfapi.sh' }), 'read_only_commands: a site script only reads with the configured first argument');
ok(!onlyRead('Bash', { command: 'constructor x' }) && !onlyRead('Bash', { command: 'toString' }) && !onlyRead('Bash', { command: '__proto__ a' }), 'prototype names are no read-only commands');
const { logCalls } = await import('../lib/changes.js');
ok(logCalls('wlog "s" "w" "u"').length === 1 && logCalls('/usr/local/sbin/afsluit --geen-push "s" "w" "u"')[0]?.command === 'afsluit' && logCalls('steward-change-log "s" "w" "u"').length === 0, 'change-log calls: only the configured commands, options skipped');
ok(logCalls('afsluit -n "s" "w" "u"').length === 0 && logCalls('wlog -x "s" "w" "u"').length === 1, '-n (dry run) is not a change; other options are skipped for every command');

// Prompts and texts: names from the config, no site words in the code.
const { instructions, instructionsLocal } = await import('../lib/agent/prompts.js');
const main = instructions(null), local = instructionsLocal();
// Names from the config may carry anything; the code itself must not.
const names = [config.playground.target_name, config.memory.target_name, config.local_llm.target_name, config.self.name, ...Object.values(config.target).map((t) => t.name)].filter(Boolean);
const stripped = names.reduce((x, n) => x.split(n).join('<name>'), main + local);
const siteWord = stripped.match(/.{0,80}(usually Dutch|experienced Linux sysadmin).{0,40}/);
ok(!siteWord, 'no site words in the prompts', siteWord?.[0]);
ok(local.includes(`Site rule: the change log is ${config.paths.backups}/CHANGES.md.`), 'site rules for the local model come from instructions.d, placeholders filled');
ok(local.includes(`on ${config.memory.target_name}, persists`) && local.includes(`(${config.self.name})`), 'the local prompt names the memory target and this machine from the config');
ok(main.includes(`tar -C ${APP_DIR} `) || !main.includes('tar -C'), "the delivery hint names the app folder Steward runs from");
const { lintText } = await import('../lib/workplan.js');
const lint = lintText('# Work plan: x\n\n- [ ] 1. a\n  After: none\n  Load: small (~0.1 M) · bundle\n');
ok(lint.some((p) => (p.text || p.message || String(p)).includes(`"Machines: ${config.self.name}"`)), 'plan lint suggests the configured machine name', JSON.stringify(lint).slice(0, 200));
const { publicSettings } = await import('../lib/settings.js');
const site = publicSettings().site;
ok(site.memory === config.memory.target_name && site.locale === 'nl-NL' && site.playground === config.playground.target_name, 'the browser gets the memory/playground names and the locale');
// The site-data guard catches guest numbers, site helpers, the site node path and locale in code,
// but not in tests and fixtures.
const probe = path.join(tmp, 'probe');
fs.mkdirSync(path.join(probe, 'lib'), { recursive: true });
fs.mkdirSync(path.join(probe, 'bin', 'fixtures'), { recursive: true });
fs.writeFileSync(path.join(probe, 'lib', 'x.js'), ['const a = "CT ' + '116";', "x('/usr/local/sbin/w" + "log')", "const n = '/opt/node/hu" + "idig/bin/node';", "d.toLocaleString('nl-B" + "E')"].join('\n'));
fs.writeFileSync(path.join(probe, 'bin', 'test-x.mjs'), 'const t = "CT ' + '116";\n');
fs.writeFileSync(path.join(probe, 'bin', 'fixtures', 'f.toml'), 'name = "lokaal (CT ' + '116)"\n');
const { spawnSync } = await import('node:child_process');
const guard = spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), 'test-no-site-data.mjs'), '--dir', probe], { encoding: 'utf8' });
const rules = [...guard.stdout.matchAll(/^FAIL lib\/x\.js:\d+: ([\w-]+):/gm)].map((m) => m[1]);
ok(guard.status === 1 && rules.join(',') === 'site-ct,site-helper,site-node,site-locale' && !/bin\/(test-x|fixtures)/.test(guard.stdout), 'the site-data guard finds each kind once in code, not in tests or fixtures', rules.join(',') || guard.stdout.slice(0, 200));
fs.rmSync(tmp, { recursive: true, force: true });
done();
