// What decides on this machine what a read command really runs: another program with the same name earlier on the PATH, a
// function or alias with that name in what the shell of the CLI runs first (#749), and git settings that make `git status` or
// `git diff` start a program, also the ones of a submodule (#750). All need a file that somebody put there once, and from then
// on the command would count as reading for good.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, STEWARD_HOME } from '../paths.js';
import { rootOwned } from './declared.js';
import { perTurn } from '../util.js';
import { gitlinks } from './git-index.js';

export const SYSTEM_DIRS = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin', '/usr/local/sbin']);
// The CLI puts a folder of its own in front of the PATH of its shell.
const CLI_DIRS = path.join(CLAUDE_DIR, 'rm-guard');
function searchDirs() {
  let own = [];
  try { own = readdirSync(CLI_DIRS).map((d) => path.join(CLI_DIRS, d)); } catch { /* this CLI version has none */ }
  return [...new Set([...own, ...(process.env.PATH ?? '').split(':'), ...snapshots().flatMap((x) => x.dirs)])].filter((d) => path.isAbsolute(d) && !SYSTEM_DIRS.has(path.normalize(d)));
}

// The CLI starts every command with one of its snapshots: the functions, aliases and PATH of the user's shell as they were when
// the session began. Which session has which is not known, so all of them count.
const SNAPSHOTS = path.join(CLAUDE_DIR, 'shell-snapshots');
const SNAPSHOT_MAX = 1024 * 1024, SNAPSHOTS_MAX = 2000;
/** @typedef {{ names: Set<string>, dirs: string[] }} Snapshot names: what it gives another meaning; dirs: the PATH it sets */
/** @type {Map<string, { stamp: string, found: Snapshot }>} */
const read = new Map();
const UNREADABLE = { names: new Set(['*']), dirs: [] }; // it may hold anything
/** @returns {Snapshot[]} */
function snapshots() {
  let files = [];
  try { files = readdirSync(SNAPSHOTS).filter((x) => x.endsWith('.sh')); } catch { /* no session has run a command yet */ }
  if (files.length > SNAPSHOTS_MAX) return [UNREADABLE];
  for (const f of read.keys()) if (!files.includes(f)) read.delete(f);
  return files.map(snapshotOf);
}
function snapshotOf(name) {
  const file = path.join(SNAPSHOTS, name);
  try {
    const s = statSync(file), stamp = `${s.ino} ${s.size} ${s.mtimeMs} ${s.ctimeMs}`, old = read.get(name);
    if (old?.stamp === stamp) return old.found;
    const found = s.size > SNAPSHOT_MAX ? UNREADABLE : snapshotText(readFileSync(file, 'utf8'));
    read.set(name, { stamp, found });
    return found;
  } catch (e) { return e.code === 'ENOENT' ? { names: new Set(), dirs: [] } : UNREADABLE; }
}
const NAME = String.raw`[\w.:+@%!?\[\]~/-]+`;
const FUNCTION = new RegExp(String.raw`(?:^|[\n;&|{}()]|\b(?:then|do|else)\s)[ \t]*(?:function[ \t]+(${NAME})|(${NAME})[ \t]*\([ \t]*\))`, 'g');
const ALIAS = /(?:^|[\n;&|{}()])[ \t]*(?:(?:builtin|command)[ \t]+)?alias[ \t]+(?:-- +)?(?:'([^'=]+)'|([^\s'"=]+))=('(?:[^']|'\\'')*'|"[^"]*"|\S*)/g;
const PACKED = /['"]?([A-Za-z0-9+/]{8,}={0,2})['"]?\s*\|\s*(?:command\s+)?base64\s+(?:-d|--decode|-D)\b/g; // how the CLI writes down a function of the user
const PATH_LINE = /(?:^|[\n;&|{}()])[ \t]*(?:export[ \t]+)?PATH=(?:'([^'\n]*)'|"([^"\n]*)"|(\S*))/g;
// The CLI has functions of its own under these names: one definition each, that runs its own program or the real command.
const OF_THE_CLI = ['rg', 'grep', 'find', 'pkill'];
const plainAlias = (name, value) => { const [c, ...a] = value.replace(/^(['"])(.*)\1$/s, '$2').trim().split(/\s+/); return c === name && a.every((x) => /^--?[\w-]+(?:=[\w,:-]*)?$/.test(x)); }; // ls='ls --color=auto'
/** @param {string} text @returns {Snapshot} */
export function snapshotText(text) {
  const all = [text, ...[...text.matchAll(PACKED)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'))].join('\n');
  const defined = [...all.matchAll(FUNCTION)].map((m) => m[1] ?? m[2]), names = new Set(defined);
  for (const c of OF_THE_CLI) if (defined.filter((x) => x === c).length === 1 && all.includes(`function ${c} {`) && new RegExp(`\\bcommand ${c} `).test(all)) names.delete(c);
  for (const m of all.matchAll(ALIAS)) { const name = m[1] ?? m[2]; if (!plainAlias(name, m[3])) names.add(name); }
  const dirs = [...all.matchAll(PATH_LINE)].flatMap((m) => (m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, '$1').split(':'));
  return { names, dirs };
}

// Is there a program with this name outside the system folders that others than root can put there, or something else with that
// name in a snapshot? One command text can ask this thousands of times, so the answers are kept until the event loop goes on: a
// next decision looks again.
const kept = perTurn(() => ({ dirs: searchDirs(), snapshots: snapshots(), planted: new Map(), folders: new Map() }));
export function plantedProgram(name) {
  const { dirs, planted, snapshots: shells } = kept();
  if (!planted.has(name)) planted.set(name, shells.some(({ names }) => names.has(name) || names.has('*')) || dirs.some((dir) => { const file = path.join(dir, name); return existsSync(file) && !rootOwned(file); }));
  return planted.get(name);
}
// Is this folder on the PATH already? And can only root put a program in it?
export const searchFolder = (dir) => SYSTEM_DIRS.has(path.normalize(dir)) || kept().dirs.includes(dir);
export function rootFolder(dir) {
  const { folders } = kept();
  if (!folders.has(dir)) folders.set(dir, rootOwned(dir));
  return folders.get(dir);
}

// Settings with which status, log, diff or show start a program, fetch from another repository, read more settings or write.
const RUNS_WHILE_READING = /^(?:core\.(?:fsmonitor|hookspath|sshcommand|gitproxy|alternaterefscommand)|diff\.(?:external|.*\.(?:command|textconv))|filter\..*\.(?:clean|smudge|process)|gpg\.(?:.*\.)?program|log\.showsignature|include(?:if\..*)?\.path|extensions\.partialclone|remote\..*\.(?:promisor|vcs|uploadpack)|trace2\..*)$/i;
const HARMLESS_VALUE = /^(?:false|no|off|0|git-lfs (?:clean|smudge) -- %f|git-lfs filter-process)$/i;
const CONFIG_MAX = 256 * 1024;
const SECTION = /^\[\s*([\w.-]+)\s*(?:"((?:[^"\\]|\\.)*)")?\s*\]\s*(.*)$/;

// The settings of a git config text as [key, value]; null when a line cannot be followed.
export function gitSettings(text) {
  const found = [];
  let section = '';
  for (const raw of text.replace(/\\\r?\n/g, '').split('\n')) {
    let line = raw.trim();
    const head = SECTION.exec(line); // nosemgrep: regex_dos — anchored, on one line
    if (head) { section = head[2] === undefined ? head[1] : `${head[1]}.${head[2]}`; line = head[3]; }
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const setting = /^([\w-]+)\s*(?:=\s*(.*))?$/.exec(line); // nosemgrep: regex_dos — anchored, on one line
    if (!setting || !section) return null;
    found.push([`${section}.${setting[1]}`, (setting[2] ?? 'true').replace(/^"(.*)"$/, '$1').trim()]);
  }
  return found;
}
function plainConfig(file) {
  const text = gitConfigText(file), settings = text === null ? null : gitSettings(text);
  return settings !== null && !settings.some(([key, value]) => RUNS_WHILE_READING.test(key) && !HARMLESS_VALUE.test(value)); // nosemgrep: regex_dos — anchored, on one setting
}
// The git folder that belongs to this folder (.git here or higher up, or a bare repository) and the folder it stands in; null
// outside a repository.
function gitDir(folder) {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    const found = gitDirIn(dir);
    if (found) return { dir: found, top: dir };
    if (['HEAD', 'objects', 'refs'].every((x) => existsSync(path.join(dir, x)))) return { dir, top: null };
    if (dir === path.dirname(dir)) return null;
  }
}
function gitDirIn(folder) {
  const dotGit = path.join(folder, '.git');
  if (!existsSync(dotGit)) return null;
  if (statSync(dotGit).isDirectory()) return dotGit;
  const to = /^gitdir:\s*(.*?)\s*$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]; // nosemgrep: regex_dos — one short file
  return path.resolve(folder, to ?? '.git');
}
/** The folders with the settings of a repository: its own, and the main one of a linked work tree. */
export function gitDirs(folder) {
  const found = gitDir(folder);
  if (found === null) return null;
  const pointer = path.join(found.dir, 'commondir');
  return { ...found, main: existsSync(pointer) ? path.resolve(found.dir, readFileSync(pointer, 'utf8').trim()) : found.dir };
}
/** The settings of the user and the machine, as files. */
export const gitUserFiles = () => ['/etc/gitconfig', path.join(process.env.XDG_CONFIG_HOME || path.join(STEWARD_HOME, '.config'), 'git', 'config'), path.join(STEWARD_HOME, '.gitconfig')];
/** The text of a settings file, '' when it is not there, null when it cannot be read. */
export function gitConfigText(file) {
  try { return statSync(file).size > CONFIG_MAX ? null : readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? '' : null; }
}
// status and diff also run in every submodule, with its own settings (#750). The index says which folders are one; a folder
// that is a repository but was not checked out has no settings yet.
const SUBMODULES_MAX = 50;
function repositoryReads(folder, budget) {
  const repo = gitDirs(folder);
  if (repo === null) return true;
  if (--budget.left < 0) return false;
  if (!plainConfig(path.join(repo.main, 'config')) || !plainConfig(path.join(repo.dir, 'config.worktree')) || existsSync(path.join(repo.main, 'hooks', 'post-index-change'))) return false;
  const top = workTree(repo), links = gitlinks(path.join(repo.dir, 'index'));
  if (links === null) return false;
  return links.every((x) => { const sub = path.join(top ?? '', x); return top === null || gitDirIn(sub) === null || repositoryReads(sub, budget); });
}
function workTree({ dir, top }) {
  const set = (gitSettings(gitConfigText(path.join(dir, 'config')) ?? '') ?? []).filter(([key]) => /^core\.worktree$/i.test(key)).at(-1);
  return set ? path.resolve(dir, set[1]) : top;
}
// Do status, log, diff and show only read in this folder? Looks at the settings of the user, the machine, the repository and its
// submodules.
export function gitOnlyReads(folder) {
  try { return gitUserFiles().every(plainConfig) && repositoryReads(folder, { left: SUBMODULES_MAX }); } catch { return false; /* a repository that cannot be looked at */ }
}
