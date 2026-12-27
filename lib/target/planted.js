// What decides on this machine what a read command really runs: another program with the same name earlier on the PATH, and
// git settings that make `git status` or `git diff` start a program. Both need a file that somebody put there once, and
// from then on the command would count as reading for good.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, STEWARD_HOME } from '../paths.js';
import { rootOwned } from './declared.js';

const SYSTEM_DIRS = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin', '/usr/local/sbin']);
// The CLI puts a folder of its own in front of the PATH of its shell.
const CLI_DIRS = path.join(CLAUDE_DIR, 'rm-guard');
function searchDirs() {
  let own = [];
  try { own = readdirSync(CLI_DIRS).map((d) => path.join(CLI_DIRS, d)); } catch { /* this CLI version has none */ }
  return [...new Set([...own, ...(process.env.PATH ?? '').split(':')])].filter((d) => path.isAbsolute(d) && !SYSTEM_DIRS.has(path.normalize(d)));
}
// Is there a program with this name outside the system folders that others than root can put there? One command text can ask
// this thousands of times, so the answers are kept until the event loop goes on: a next decision looks again.
let answers = null;
function kept() {
  if (!answers) {
    answers = { dirs: searchDirs(), planted: new Map(), folders: new Map() };
    setImmediate(() => { answers = null; }).unref();
  }
  return answers;
}
export function plantedProgram(name) {
  const { dirs, planted } = kept();
  if (!planted.has(name)) planted.set(name, dirs.some((dir) => { const file = path.join(dir, name); return existsSync(file) && !rootOwned(file); }));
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
  let text;
  try { if (statSync(file).size > CONFIG_MAX) return false; text = readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
  const settings = gitSettings(text);
  return settings !== null && !settings.some(([key, value]) => RUNS_WHILE_READING.test(key) && !HARMLESS_VALUE.test(value)); // nosemgrep: regex_dos — anchored, on one setting
}
// The git folder that belongs to this folder: .git here or higher up, or a bare repository; null outside a repository.
function gitDir(folder) {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    if (existsSync(dotGit)) {
      if (statSync(dotGit).isDirectory()) return dotGit;
      const to = /^gitdir:\s*(.*?)\s*$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]; // nosemgrep: regex_dos — one short file
      return path.resolve(dir, to ?? '.git');
    }
    if (['HEAD', 'objects', 'refs'].every((x) => existsSync(path.join(dir, x)))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}
// Do status, log, diff and show only read in this folder? Looks at the settings of the user, the machine and the repository.
export function gitOnlyReads(folder) {
  try {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(STEWARD_HOME, '.config');
    if (![path.join(STEWARD_HOME, '.gitconfig'), path.join(xdg, 'git', 'config'), '/etc/gitconfig'].every(plainConfig)) return false;
    const dir = gitDir(folder);
    if (dir === null) return true;
    const pointer = path.join(dir, 'commondir'); // a linked work tree keeps its settings with the main one
    const main = existsSync(pointer) ? path.resolve(dir, readFileSync(pointer, 'utf8').trim()) : dir;
    return plainConfig(path.join(main, 'config')) && plainConfig(path.join(dir, 'config.worktree')) && !existsSync(path.join(main, 'hooks', 'post-index-change'));
  } catch { return false; /* a repository that cannot be looked at */ }
}
