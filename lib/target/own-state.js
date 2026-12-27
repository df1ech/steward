// Does an action change Steward's own state: the files that decide which actions are free, the sockets the permission
// question goes over, or the program that asks it? (#302) Such an action gets a label of its own (OWN_STATE), and because
// a label is not a machine no rule ever fits it: it is always asked, also where everything on this machine is free.
// Reading that state stays an ordinary local action, except the credentials the service manager hands to the server.
// This recognises what is written out; a program that hides the path gets past it. The server's own copy of the levels
// and rules (lib/agent/rule-seal.js) is the lock behind it.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { CLAUDE_BIN, CLAUDE_DIR, CLAUDE_JSON, STEWARD_HOME, WORKDIR, isInside } from '../paths.js';
import { escapeRe } from '../util.js';
import { baseName } from './shell.js';
import { partReads } from './reads.js';

const DATA = config.paths.data_dir;
const SOCKET_DIRS = [...new Set([config.paths.permission_socket, config.paths.intern_socket].map((p) => path.dirname(p)))];
const exactly = (p) => new RegExp(`^${escapeRe(path.basename(p))}$`);
/** @type {[string, RegExp][]} */
const FILES = [
  [DATA, /^(steward\.db(-wal|-shm|-journal)?|mcp(-[\w-]+)?\.json)$/],
  ...SOCKET_DIRS.map((d) => /** @type {[string, RegExp]} */ ([d, /^([\w-]+\.sock|mcp-[\w-]+\.json|settings-hook[\w-]*\.json)$/])),
  [path.dirname(CLAUDE_JSON), exactly(CLAUDE_JSON)],
  [CLAUDE_DIR, /^settings(\.[\w-]+)?\.json$/],
];
/** @type {[string, RegExp][]} */
const PROGRAM = [[path.dirname(CLAUDE_BIN), exactly(CLAUDE_BIN)]];
// Names the patterns above accept, to try a wildcard on.
const SAMPLES = ['steward.db', 'steward.db-wal', 'steward.db-shm', 'mcp.json', 'mcp-c-x.json', 'mcp-g-x.json', 'permission.sock', 'intern.sock',
  'settings-hook.json', 'settings.json', 'settings.local.json', path.basename(CLAUDE_JSON)];
// The installer keeps the versions of the CLI in a folder of their own, with a link to the one in use.
const CLI_VERSIONS = (() => {
  try { const p = realpathSync(CLAUDE_BIN); return p === path.resolve(CLAUDE_BIN) ? null : path.dirname(p); } catch { return null; }
})();
const FOLDERS = [...new Set([DATA, ...SOCKET_DIRS, CLAUDE_DIR, ...(CLI_VERSIONS ? [CLI_VERSIONS] : [])])];
const STATE_FOLDERS = new Set([DATA, ...SOCKET_DIRS]); // as an argument they stand for the files in them
const SECRETS = ['/run/credentials', ...(process.env.CREDENTIALS_DIRECTORY ? [process.env.CREDENTIALS_DIRECTORY] : [])];

const isOneOf = (files, p) => files.some(([dir, re]) => path.dirname(p) === dir && re.test(path.basename(p)));
const isFile = (p) => isOneOf(FILES, p);
const isProgram = (p) => isOneOf(PROGRAM, p) || (CLI_VERSIONS !== null && isInside(p, CLI_VERSIONS)); // running it is no change
// A link elsewhere to one of the files: only looked up for a name the files have.
function isLinkToFile(p) {
  if (!FILES.some(([, re]) => re.test(path.basename(p)))) return false;
  try { return isFile(realpathSync(p)); } catch { return false; }
}
// A shell wildcard in one of the folders: does it cover a file that is, or may be, there? It never covers a hidden file
// unless it starts with a dot itself.
function wildcardHits(p) {
  const [dir, base] = [path.dirname(p), path.basename(p)];
  if (!/[*?[{]/.test(base) || !/^[\w.*?{},[\]!^-]+$/.test(base) || !FILES.some(([d]) => d === dir)) return false;
  const text = base.replace(/\./g, '\\.').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^').replace(/\{([^{}]*)\}/g, (_, x) => `(${x.split(',').join('|')})`);
  let re;
  try { re = new RegExp(`^${text}$`); } catch { return false; } // "[" on its own is just a character
  return SAMPLES.some((s) => (s.startsWith('.') === base.startsWith('.')) && isFile(path.join(dir, s)) && re.test(s)); // nosemgrep: regex_dos — a shell wildcard on a dozen fixed short names
}
const isState = (p) => isFile(p) || isLinkToFile(p) || wildcardHits(p);
const isWritten = (p) => isState(p) || isProgram(p);
const holdsState = (p) => FOLDERS.some((f) => isInside(f, p)); // the folder itself or one above it

// A shell word as an absolute path, or null when it is no path. Also --opt=path, of=path and file:path?mode=….
function asPath(word, cwd) {
  let w = word.replace(/^(?:--?[\w-]+|\w+)=/, '').replace(/^file:(?:\/\/)?/, '').replace(/\?(?:mode|immutable|cache)=.*$/, '');
  w = w.replace(/^(?:~|\$HOME)(?=\/|$)/, STEWARD_HOME);
  return !w || /[\s$`]/.test(w) || w.startsWith('-') ? null : path.resolve(cwd, w);
}

// SQL and code: only what is known to write counts, because reading the database is everyday work.
const PRAGMA_READS = 'table_x?info|table_list|index_x?info|index_list|foreign_key_list|foreign_key_check|integrity_check|quick_check|database_list';
const SQL_WRITES = new RegExp([
  '\\b(?:update\\s+(?:or\\s+\\w+\\s+)?["\'`[\\w]|insert\\s+(?:or|into)\\b|replace\\s+into\\b|delete\\s+from\\b|drop\\s+\\w|alter\\s+table\\b|create\\s+\\w|attach\\b|vacuum\\b|reindex\\b|writefile\\b|load_extension\\b|edit\\s*\\()',
  `\\bpragma\\s+(?:\\w+\\.)?\\w+\\s*=|\\bpragma\\s+(?:\\w+\\.)?(?!(?:${PRAGMA_READS})\\b)\\w+\\s*\\(`,
].join('|'), 'i');
const DOT_READS = /^\s*\.(?:tables|schema|fullschema|indexes|databases|dbinfo|dump|headers?|mode|timeout|width|separator|nullvalue|show|once|output|backup|quit|exit)\b/;
const FILE_WRITES = new RegExp([
  '\\bopen\\s*\\([^)]*,\\s*(?:mode\\s*=\\s*)?[\'"][^\'"]*[wax+]',
  '\\b(?:write_text|write_bytes|writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|copyFile|copyFileSync|copy2?|move|rename|renameSync|unlink|unlinkSync|rmSync|rmtree|truncate|chmod|chmodSync|symlink|symlinkSync|link|linkSync)\\s*\\(',
  '\\bos\\.(?:replace|remove)\\s*\\(',
].join('|'));
const homeText = (p) => (isInside(p, STEWARD_HOME) ? `(?:${escapeRe(STEWARD_HOME)}|~|\\$HOME)${escapeRe(p.slice(STEWARD_HOME.length))}` : escapeRe(p));
const socketText = SOCKET_DIRS.map((d) => `${escapeRe(d)}/[\\w-]+\\.sock`);
// As a text of its own ('/path/to/file'), so that code which only mentions the path in a sentence does not count.
const quoted = (parts) => new RegExp(`['"\`](?:file:)?(?:${parts.join('|')})['"\`?]`);
const DATABASE = quoted([`${escapeRe(DATA)}/steward\\.db`]);
const STATE_FILE = quoted([`${escapeRe(DATA)}/mcp(?:-[\\w-]+)?\\.json`, ...SOCKET_DIRS.map((d) => `${escapeRe(d)}/(?:mcp-|settings-hook)[\\w-]*\\.json`),
  homeText(CLAUDE_JSON), `${homeText(CLAUDE_DIR)}/settings(?:\\.[\\w-]+)?\\.json`]);
const NOT_JUST_READ = quoted([...socketText, ...SECRETS.map((p) => `${escapeRe(p)}(?:/[\\w./@-]*)?`)]); // talking to a socket is never just reading
const OPENED_READ_ONLY = /\bread_?only['"]?\s*[:=]\s*true\b|\bmode=ro\b|\bimmutable=1\b/i;

// Code on the command line or in a heredoc for an interpreter.
export function codeChangesState(code) {
  if (NOT_JUST_READ.test(code)) return true; // nosemgrep: regex_dos — literal paths between quotes
  if (DATABASE.test(code) && !OPENED_READ_ONLY.test(code) && SQL_WRITES.test(code)) return true; // nosemgrep: regex_dos — literal words with single runs of blanks
  return STATE_FILE.test(code) && FILE_WRITES.test(code); // nosemgrep: regex_dos — literal words, one bounded class up to ")"
}

// Commands that read their files but are no reading commands to lib/target/reads.js (it knows them too little to free them).
const READS_FILES = new Set(['[', '[[', 'for', 'case', 'select', 'readonly', 'declare', 'typeset', 'namei', 'getfacl', 'env', 'less', 'strings', 'awk', 'gawk', 'mawk', 'xxd', 'od', 'cmp', 'base64', 'lsof', 'fuser', 'file', 'sort', 'uniq', 'find', 'rg', 'export', 'local']);
const isSqlite = (c) => /^sqlite3?$/.test(c);
// sqlite3 [options] db [sql …]: → the statements, or null when they come from somewhere else (standard input, a variable).
function sqlOf(a) {
  const words = [];
  for (let i = 0; i < a.length; i++) {
    if (/^--?(cmd|separator|nullvalue|newline|init|maxsize|mmap|vfs)$/.test(a[i])) { i++; if (/^--?(cmd|init)$/.test(a[i - 1])) words.push(a[i] ?? ''); continue; }
    if (!a[i].startsWith('-')) words.push(a[i]);
  }
  const sql = words.filter((w) => /\s/.test(w) || w.startsWith('.'));
  if (words.some((w) => /^\$[\w({]/.test(w))) return a.some((x) => /^--?readonly$/.test(x)) ? sql : null;
  return sql.length ? sql : null;
}
const sqlWrites = (sql) => sql.some((s) => SQL_WRITES.test(s) || s.split('\n').some((l) => /^\s*\./.test(l) && !DOT_READS.test(l))); // nosemgrep: regex_dos — literal words with single runs of blanks

// cp, install, rsync and friends change only their destination: the file itself, or the folder it lands in. mv also takes
// the file away, and a link is a second name for it.
const LINKS = /^-[a-zA-Z]*[ls]|^--(link|symbolic-link)$/;
function copyChanges(c, a, cwd) {
  const t = a.findIndex((x) => x === '-t' || x === '--target-directory');
  const words = a.filter((x, i) => !x.startsWith('-') && !(t >= 0 && i === t + 1));
  const target = (t >= 0 ? a[t + 1] : words.pop()) ?? '';
  const sources = words.map((x) => ({ x, p: asPath(x, cwd) })).filter(({ p }) => p);
  const alsoSource = c === 'mv' || c === 'ln' || (c === 'cp' && a.some((x) => LINKS.test(x))) || a.includes('--remove-source-files');
  if (alsoSource && sources.some(({ p }) => isWritten(p) || holdsState(p))) return true;
  const dest = /^[\w.@-]+:/.test(target) ? null : asPath(target, cwd); // null: another machine, or not to be seen
  if (!dest) return false;
  if (isWritten(dest) || sources.some(({ x, p }) => !CONTENTS.test(x) && isWritten(path.join(dest, path.basename(p))))) return true;
  return STATE_FOLDERS.has(dest) && sources.some(({ x }) => CONTENTS.test(x) || /[*?]/.test(x)); // names we do not see
}
const CONTENTS = /\/\.?$/; // dir/ and dir/. mean what is in it
const COPIES = new Set(['cp', 'mv', 'ln', 'install', 'rsync', 'scp']);
const REMOVES = new Set(['rm', 'chmod', 'chown', 'chgrp', 'shred', 'setfacl']);
const UNPACKS = new Set(['tar', 'unzip', 'cpio', '7z', 'find']); // work on names inside a folder they are given
const WRITES_ARGUMENTS = new Set([...REMOVES, 'tee', 'dd', 'truncate', 'touch', 'patch', 'unlink']);

// Almost no command has anything to do with this; without one of these words only the ones that take a whole folder can.
const MAY_CONCERN = new RegExp(['steward\\.db', 'mcp', '\\.sock\\b', 'settings', '[*?[{]', '/run/', path.basename(CLAUDE_JSON), path.basename(CLAUDE_BIN), DATA, ...SOCKET_DIRS, ...SECRETS].map((x, i) => (i < 6 ? x : escapeRe(x))).join('|'));

// One command on this machine: its name, its arguments and the files it redirects its output to. stdin = the heredoc text it gets.
export function commandChangesState({ c, a, written = [], cwd = WORKDIR, stdin = null }) {
  if (!COPIES.has(c) && !REMOVES.has(c) && ![...a, ...written].some((x) => MAY_CONCERN.test(x))) return false; // nosemgrep: regex_dos — literals
  if (written.some((x) => { const p = asPath(x, cwd); return p && isWritten(p); })) return true;
  if (a.some((x) => { const p = asPath(x, cwd); return p && SECRETS.some((s) => isInside(p, s)); })) return true;
  const paths = a.map((x) => asPath(x, cwd)).filter(Boolean);
  if (COPIES.has(c)) return copyChanges(c, a, cwd);
  if (WRITES_ARGUMENTS.has(c) && paths.some((p) => isWritten(p) || (REMOVES.has(c) && holdsState(p)))) return true;
  if (!paths.some((p) => isState(p) || (UNPACKS.has(c) && STATE_FOLDERS.has(p)))) return false;
  if (isSqlite(c)) { const sql = stdin === null ? sqlOf(a) : [stdin]; return sql === null || sqlWrites(sql); }
  if (c === 'sed') return a.some((x) => /^-[a-zA-Z]*i|^--in-place/.test(x));
  if (c === 'tar') return !a.some((x) => /^-?[a-zA-Z]*c/.test(x) && !/^--/.test(x)) && !a.includes('--create');
  if (c === 'find' || c === 'sort' || c === 'uniq' || c === 'rg') return !partReads([c, ...a]);
  return !READS_FILES.has(c) && !partReads([c, ...a]);
}

// The file tools of the CLI: a write to one of the files, or anything with the credentials.
const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export function toolChangesState(tool, input = {}) {
  const given = input.file_path ?? input.notebook_path ?? input.path;
  const p = typeof given === 'string' ? asPath(given, WORKDIR) : null;
  if (!p) return false;
  return SECRETS.some((s) => isInside(p, s)) || (WRITES.has(tool) && isWritten(p));
}
export const isSqliteCommand = (word) => isSqlite(baseName(word));
