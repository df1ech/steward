// Contract test (#131): the facts that README, the manual, steward.example.toml and the deploy units repeat must agree with the
// defaults in lib/config.js and package.json, and every schema key must be documented in the example config.
// Usage: node bin/test-doc-facts.mjs   (reads files only; temporary env from fixtures)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { parse as parseToml } from 'smol-toml';

const { loadConfig, show } = await import('../lib/config.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const pkg = JSON.parse(read('package.json'));
const readme = read('README.md');
const service = read('deploy', 'steward.service');
const ttydUnit = read('deploy', 'claude-ttyd.service');
const exampleText = read('deploy', 'config', 'steward.example.toml');
const targetsText = read('deploy', 'config', 'targets.example.toml');

// Defaults as the code computes them: an empty config folder, no STEWARD_* variables, HOME fixed so paths are stable.
const defaults = loadConfig({ dir: path.join(ROOT, 'deploy', 'no-such-config-dir'), env: { HOME: '/home/steward' } }).config;

// 1. Node engine: README and package.json name the same major version.
const major = /(\d+)/.exec(pkg.engines.node)[1];
ok(new RegExp(`Node\\.js ${major} or newer`).test(readme), 'README names the Node major of package.json engines', `engines ${pkg.engines.node}`);

// 2. Port: example config, README and unit comment agree with server.port.
ok(new RegExp(`^port = ${defaults.server.port}\\b`, 'm').test(exampleText), 'example config shows the default server.port', String(defaults.server.port));
ok(service.includes(`Port ${defaults.server.port}`), 'steward.service comment names the default port');

// 3. Data dir: example, README, service ReadWritePaths and TMUX_TMPDIR.
const dataDir = defaults.paths.data_dir;
ok(exampleText.includes(`data_dir = "${dataDir}"`), 'example config shows the default paths.data_dir', dataDir);
ok(readme.includes(dataDir), 'README names the default data dir');
ok(new RegExp(`ReadWritePaths=.*${dataDir}\\b`).test(service), 'steward.service can write the data dir');
ok(service.includes(`TMUX_TMPDIR=${dataDir}`), 'steward.service keeps the tmux socket in the data dir');

// 4. Config dir /etc/steward: README, example header, unit EnvironmentFile.
// DEFAULT_DIR is not exported (loadConfig would read the real folder), so the constant is read from the source.
const configDir = /const DEFAULT_DIR = '([^']+)'/.exec(read('lib', 'config.js'))[1];
ok(readme.includes(configDir), 'README names the default config dir', configDir);
ok(exampleText.includes(`${configDir}/steward.toml`), 'example config names its install path');
ok(service.includes(`EnvironmentFile=-${configDir}/env`), 'steward.service reads the env file in the config dir');

// 5. Claude CLI path and the app folder.
ok(readme.includes('~/.local/bin/claude') && defaults.paths.claude.bin === path.join(defaults.paths.home, '.local/bin/claude'), 'README claude path matches paths.claude.bin');
ok(service.includes('/opt/steward/app/server.js') && readme.includes('/opt/steward/app'), 'unit and README agree on the app folder');

// 6. ttyd socket: the unit that creates it and the default that reads it.
ok(ttydUnit.includes(defaults.server.ttyd_socket) || ttydUnit.includes(path.dirname(defaults.server.ttyd_socket)), 'claude-ttyd.service uses the default server.ttyd_socket', defaults.server.ttyd_socket);

// 7. Every uncommented scalar in the example config equals the code default (the example is "defaults shown").
// Required keys have no default; ui.locale and ui.time_zone default to the host's values, the example shows a sample.
const SITE = new Set(['auth.rp_id', 'server.tls.cert_dir', 'ui.locale', 'ui.time_zone']);
const example = parseToml(exampleText);
const flat = (o, p = '', out = []) => {
  for (const [k, v] of Object.entries(o)) {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) flat(v, key, out); else out.push([key, v]);
  }
  return out;
};
const get = (o, key) => key.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
const DOC_ONLY = /^(local_llm\.model\.|code_review\.project\.|notify\.channel\.|backup\.|local_llm\.|playground\.|memory\.|web\.|notify\.|forgejo\.|gemini_review\.|browser_tool\.|self\.|network\.|auth\.|limits\.|prompts\.)/; // example values of optional, off-by-default features
for (const [key, value] of flat(example)) {
  if (SITE.has(key) || DOC_ONLY.test(key) || Array.isArray(value)) continue;
  const actual = get(defaults, key);
  if (actual === undefined || actual === null) continue;
  ok(actual === value, `example ${key} = default`, `example ${JSON.stringify(value)}, code ${JSON.stringify(actual)}`);
}

// 8. Every schema key (as `steward config show` lists it) is documented in one of the example files. Derived values
// (*.active, *.target_name) and the per-target tables of targets.example.toml are not settings.
const docs = `${exampleText}\n${targetsText}`;
const rows = show(loadConfig({ dir: path.join(ROOT, 'deploy', 'no-such-config-dir'), env: { HOME: '/home/steward' } }));
const undocumented = rows.map((r) => r[0])
  .filter((k) => !/^(dir|target\.|mcp_server\.)/.test(k) && !/\.(active|target_name)$/.test(k))
  .filter((k) => !new RegExp(`\\b${k.split('.').pop()}\\b`).test(docs));
ok(undocumented.length === 0, 'every config key appears in steward.example.toml', undocumented.join(', '));
ok(/\bdescription\b/.test(targetsText), 'targets.example.toml documents the mcp_server description');

// 9. The checks above would have noticed a drift: a changed port must fail the comparison.
ok(!/^port = 8443\b/m.test(exampleText), 'negative: the port check is not vacuous');

// 10. The architecture notes (#130) only name files that exist, and the index links every note.
const archDir = path.join(ROOT, 'docs', 'architecture');
const notes = fs.readdirSync(archDir).filter((f) => f.endsWith('.md') && f !== 'README.md');
const index = read('docs', 'architecture', 'README.md');
ok(notes.length >= 5, 'docs/architecture has the five notes', String(notes.length));
for (const f of notes) {
  ok(index.includes(`(${f})`), `index links ${f}`);
  const text = read('docs', 'architecture', f);
  for (const h of ['In one paragraph', 'Mental model', 'Gotchas', 'If you change this, check that']) ok(text.includes(`## ${h}`), `${f} has "${h}"`);
  const missing = [...text.matchAll(/`((?:lib|bin|deploy|public)\/[\w./-]+\.(?:js|mjs|service)|deploy\/steward-lever|deploy\/sudoers\.steward)`/g)]
    .map((m) => m[1]).filter((p) => !p.includes('*') && !fs.existsSync(path.join(ROOT, p)));
  ok(missing.length === 0, `${f}: every named file exists`, missing.join(', '));
}

// 11. A fresh install by hand that follows the manual works: the example files pass Steward's own check as they are (#455), and
// everything the sudo rules and the units start from /usr/local/sbin is installed by a command in the manual (#462).
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-facts-'));
  fs.writeFileSync(path.join(dir, 'steward.toml'), exampleText);
  fs.writeFileSync(path.join(dir, 'targets.toml'), targetsText);
  let error = '';
  try { loadConfig({ dir, env: { HOME: '/home/steward' } }); } catch (e) { error = e.message; }
  ok(!error, 'the example config files are valid as shipped', error);
  // install-config.sh --dry-run changes nothing, so it must not say that it did (#624).
  const group = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim();
  const dry = spawnSync('sh', [path.join(ROOT, 'deploy/install-config.sh'), '--dry-run', '--dir', path.join(dir, 'new'), '--user', group], { encoding: 'utf8' });
  ok(dry.status === 0 && /would run: install .*steward\.toml/.test(dry.stdout) && !/^created/m.test(dry.stdout) && !fs.existsSync(path.join(dir, 'new')), 'install-config.sh --dry-run only says what it would do', dry.stdout + dry.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
}
const chapter = (nn) => { const dir = path.join('docs', 'manual', 'chapters'); return read(dir, fs.readdirSync(path.join(ROOT, dir)).find((f) => f.startsWith(`${nn}-`))); };
const installing = chapter('13'), settings = chapter('14');
const installed = new Set([...installing.matchAll(/^\s*install -m 0755 (.+) \/usr\/local\/sbin\/(\S*)$/gm)].flatMap((m) => (m[2] ? [m[2]] : m[1].split(' ').map((f) => path.basename(f)))));
const started = [read('deploy', 'sudoers.steward'), service, ttydUnit, read('deploy', 'claude-tmux.service')]
  .flatMap((s) => s.split('\n').filter((l) => !l.startsWith('#')).flatMap((l) => [...l.matchAll(/\/usr\/local\/sbin\/([\w-]+)/g)].map((m) => m[1])));
const forgotten = [...new Set(started)].filter((n) => !installed.has(n));
ok(started.length >= 6 && !forgotten.length, 'the manual installs every helper that the sudo rules and units use', forgotten.join(', '));
const absent = [...`${readme}\n${installing}\n${settings}\n${chapter('15')}`.matchAll(/(?<!\/)\bdeploy\/[\w./-]*[\w-]/g)].map((m) => m[0]).filter((f) => !fs.existsSync(path.join(ROOT, f)));
ok(!absent.length, 'every deploy file that the README and the manual name exists', absent.join(', '));

// 12. The user documentation is complete and its links work: every relative link and #heading in a Markdown file exists,
// every config key and STEWARD_* override is in the configuration reference of the manual, and the direct dependencies in
// THIRD_PARTY_NOTICES.md have the version of package.json.
const markdown = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = path.join(dir, e.name);
  if (e.isDirectory()) return ['node_modules', '.git', 'vendor'].includes(e.name) ? [] : markdown(rel);
  return e.name.endsWith('.md') ? [rel] : [];
});
const withoutCode = (text) => text.replace(/^ *```[\s\S]*?^ *```/gm, '').replace(/`[^`\n]*`/g, '');
// The anchor GitHub gives a heading.
const anchors = (text) => new Set([...text.replace(/^ *```[\s\S]*?^ *```/gm, '').matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')));
const badLinks = (file, text) => [...withoutCode(text).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^[a-z]+:/i.test(l)).filter((l) => {
  const [to, anchor] = l.split('#');
  const target = to ? path.join(path.dirname(file), to) : file;
  if (!fs.existsSync(path.join(ROOT, target))) return true;
  return Boolean(anchor) && !anchors(read(target)).has(anchor);
});
const markdownParser = new Marked({ gfm: true });
const PLACEHOLDER = /^(?:TODO|TBD|FIXME|TKTK|Lorem ipsum)[.!:]?$/i;
function markdownProblems(text) {
  const problems = [];
  if (!text.trim()) problems.push('empty document');
  if (text && !text.endsWith('\n')) problems.push('missing final newline');
  let previousParagraph = '';
  for (const token of markdownParser.lexer(text)) {
    if (token.type === 'space') continue;
    const prose = token.type === 'paragraph' || token.type === 'heading' ? token.text.trim().replace(/\s+/g, ' ') : '';
    if (PLACEHOLDER.test(prose)) problems.push(`unfinished placeholder: ${prose}`);
    if (token.type === 'paragraph' && prose && prose === previousParagraph) problems.push(`repeated paragraph: ${prose.slice(0, 80)}`);
    previousParagraph = token.type === 'paragraph' ? prose : '';
  }
  return problems;
}
const markdownIssues = [];
for (const file of markdown('.')) {
  const text = read(file), broken = badLinks(file, text);
  ok(!broken.length, `${file}: every relative link exists`, broken.join(', '));
  markdownIssues.push(...markdownProblems(text).map((problem) => `${file}: ${problem}`));
}
ok(!markdownIssues.length, 'Markdown files pass the hygiene checks', markdownIssues.join(' | '));
ok(badLinks('README.md', '[a](docs/none.md) [b](#no-such-heading) [c](LICENSE)').length === 2, 'negative: a broken link is found');
ok(markdownProblems('# Example\n\nTODO describes an in-progress item.\n\n```text\nTBD\n```\n').length === 0, 'prose about placeholders and fenced examples are allowed');
ok(markdownProblems(' \n').join() === 'empty document' && markdownProblems('# Title').join() === 'missing final newline', 'empty documents and missing final newlines are reported');
ok(markdownProblems('# TBD\n\nFIXME\n\nKeep this line.\n\nKeep this\nline.\n').join('|') ===
  'unfinished placeholder: TBD|unfinished placeholder: FIXME|repeated paragraph: Keep this line.', 'unfinished placeholders and consecutive repeated prose are reported');
// A setting has its own row below the heading of its section: | `key` | type | default | … Variable: `STEWARD_…` |
const BY_HEADING = { 'Folders and helpers': 'paths', Limits: 'limits', Backup: 'backup', Voice: 'voice' };
const sectionRows = new Map(settings.split(/^#{2,3} /m).map((part) => {
  const heading = part.slice(0, part.indexOf('\n'));
  return [BY_HEADING[heading] || /^Section ([\w.]+)$/.exec(heading)?.[1] || '', part.split('\n')];
}));
const rowOf = (key) => [...sectionRows].flatMap(([name, lines]) => (name && key.startsWith(`${name}.`) ? lines.filter((l) => l.startsWith(`| \`${key.slice(name.length + 1)}\` |`)) : []))[0];
const PER_ITEM = /^(dir|schema|target|mcp_server|credential)(\.|$)|\.(active|target_name)$|^playground\.(host|address|ssh_user)$/; // derived, or a table per machine
const noRow = rows.map((r) => r[0]).filter((k) => !PER_ITEM.test(k) && !rowOf(k));
ok(rows.length > 100 && !noRow.length, 'the configuration reference has a row for every setting', noRow.join(', '));
const overrides = [...read('lib', 'config.js').matchAll(/(STEWARD_\w+): \['([\w.]+)'/g)];
const noOverride = overrides.filter(([, name, key]) => !rowOf(key)?.includes(`Variable: \`${name}\``)).map((m) => m[1]);
ok(overrides.length > 30 && !noOverride.length, 'the configuration reference names every STEWARD_* override', noOverride.join(', '));
const cover = JSON.parse(read('docs', 'manual', 'manual.json')).licence;
ok(pkg.license === 'AGPL-3.0-only' && [readme, chapter('01'), cover].every((text) => text.includes(pkg.license)) && /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/.test(read('LICENSE')),
  'package.json, LICENSE, README and the manual name the same licence');
const notices = read('THIRD_PARTY_NOTICES.md');
const stale = Object.entries(pkg.dependencies).filter(([name, version]) => !notices.includes(`| \`${name}\` | ${version} |`)).map((e) => e[0]);
ok(!stale.length, 'THIRD_PARTY_NOTICES.md has every direct dependency with its version', stale.join(', '));

// 14-5, 14-13 (#722, #875): how the example units treat the processes of chats and terminal sessions.
const unit = (f) => read('deploy', f);
const setting = (f, key) => [...unit(f).matchAll(new RegExp(`^${key}=(.*)$`, 'gm'))].map((m) => m[1]).at(-1);
for (const [file, key, want, why] of [
  ['steward.service', 'OOMPolicy', 'continue', 'one killed process must not stop the whole server'],
  ['claude-tmux.service', 'KillMode', 'process', 'may hold the tmux server: stopping it leaves the sessions'],
  ['claude-ttyd.service', 'KillMode', 'process', 'may hold the tmux server: stopping it leaves the sessions'],
]) ok(setting(file, key) === want, `${file}: ${key}=${want} (${why})`, String(setting(file, key)));

// #883: a script in deploy/ names only files of this tree that exist (or the example names it declares).
const treeFiles = new Set(spawnSync('find', [ROOT, '-path', '*/node_modules', '-prune', '-o', '-type', 'f', '-printf', '%f\\n'], { encoding: 'utf8' }).stdout.split('\n'));
const EXAMPLES = new Set(['firewall-backup.sh', 'start-example.sh', 'wait-alert.js', 'wait-watch.js', 'report.js', 'restart.js']);
const gone = fs.readdirSync(path.join(ROOT, 'deploy'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'package-lock.json') // generated: names files of packages
  .flatMap((e) => [...fs.readFileSync(path.join(e.parentPath, e.name), 'utf8').matchAll(/(?<![\w.*-])[\w-]+\.(?:sh|mjs|js|py)\b/g)].map((m) => [e.name, m[0]]))
  .filter(([, n]) => !treeFiles.has(n) && !EXAMPLES.has(n));
ok(!gone.length, 'deploy/ names no script that does not exist', gone.map((g) => g.join(' → ')).join(', '));

console.log(`\n${good} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
