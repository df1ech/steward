// Does an action change Steward's own state: the files that decide which actions are free, the sockets the permission
// question goes over, or the program that asks it? (#302) Such an action gets a label of its own (OWN_STATE), and because
// a label is not a machine no rule ever fits it: it is always asked, also where everything on this machine is free.
// Reading that state stays an ordinary local action, except the credentials the service manager hands to the server.
// This recognises what is written out; a program that hides the path gets past it. The server's own copy of the levels
// and rules (lib/agent/rule-seal.js) is the lock behind it.
import path from 'node:path';
import { config } from '../config.js';
import { CLAUDE_BIN, CLAUDE_DIR, CLAUDE_JSON, STEWARD_HOME, WORKDIR, isInside } from '../paths.js';
import { escapeRe, perTurn } from '../util.js';
import { baseName } from './shell.js';
import { SPEC, hasOption, readOptions, valuesOf } from './options.js';
import { PATTERN, existing, matches, pathsIn, placesOf, withHome } from './disk-paths.js';
import { partReads } from './reads.js';
import { SECRETS, readsSecrets, toolReadsSecrets } from './secret-paths.js';
import { sshIncludes } from './ssh-config.js';
import { onlyPrints } from './local-work.js';
import { isTextProgram, programText } from './text-programs.js';
import { EDIT_TOOLS } from '../../public/js/shared-values.js';

const DATA = config.paths.data_dir;
const SOCKET_DIRS = [...new Set([config.paths.permission_socket, config.paths.intern_socket].map((p) => path.dirname(p)))];
const SNAPSHOTS = path.join(CLAUDE_DIR, 'shell-snapshots');
const SSH_DIRS = [...new Set([config.paths.ssh_dir, path.join(STEWARD_HOME, '.ssh')])];
const TARGET_VARS = config.paths.target_vars ?? [];
const exactly = (p) => new RegExp(`^${escapeRe(path.basename(p))}$`);
const STARTUP = ['bashrc', 'bash_profile', 'bash_login', 'bash_aliases', 'bash_logout', 'profile', 'zshrc', 'zshenv', 'zprofile'];
/** @type {[string, RegExp][]} */
const FILES = [
  [DATA, /^(steward\.db(-wal|-shm|-journal)?|mcp(-[\w-]+)?\.json)$/],
  ...SOCKET_DIRS.map((d) => /** @type {[string, RegExp]} */ ([d, /^([\w-]+\.sock|mcp-[\w-]+\.json|settings-hook[\w-]*\.json)$/])),
  [path.dirname(CLAUDE_JSON), exactly(CLAUDE_JSON)],
  [CLAUDE_DIR, /^settings(\.[\w-]+)?\.json$/],
  // What the shell of the CLI runs before every command: a function in there replaces a read command (#749).
  [SNAPSHOTS, /^snapshot-[\w.-]+\.sh$/],
  [STEWARD_HOME, new RegExp(`^\\.(${STARTUP.join('|')})$`)],
  // What decides where a known machine name goes (#743): the ssh settings, and the values and host list of the site's own tools.
  ...SSH_DIRS.map((d) => /** @type {[string, RegExp]} */ ([d, /^(config|known_hosts)$/])),
  ...TARGET_VARS.flatMap((f) => /** @type {[string, RegExp][]} */ ([[path.dirname(f), exactly(f)], [path.dirname(f), /^hosts$/]])),
];
/** @type {[string, RegExp][]} */
const PROGRAM = [[path.dirname(CLAUDE_BIN), exactly(CLAUDE_BIN)]];
// Names the patterns above accept, to try a wildcard on.
const SAMPLES = ['steward.db', 'steward.db-wal', 'steward.db-shm', 'mcp.json', 'mcp-c-x.json', 'mcp-g-x.json', 'permission.sock', 'intern.sock',
  'settings-hook.json', 'settings.json', 'settings.local.json', 'snapshot-bash-1.sh', ...STARTUP.map((x) => `.${x}`), 'config', 'known_hosts', 'hosts',
  ...TARGET_VARS.map((f) => path.basename(f)), path.basename(CLAUDE_JSON), path.basename(CLAUDE_BIN)];
// The installer keeps the versions of the CLI in a folder of their own, with a link to the one in use.
const CLI_VERSIONS = (() => { const p = existing(CLAUDE_BIN); return p === null || p === path.resolve(CLAUDE_BIN) ? null : path.dirname(p); })();
const FOLDERS = [...new Set([DATA, ...SOCKET_DIRS, CLAUDE_DIR, SNAPSHOTS, path.dirname(CLAUDE_BIN), ...SSH_DIRS, ...TARGET_VARS.map((f) => path.dirname(f)), ...(CLI_VERSIONS ? [CLI_VERSIONS] : [])])];

// The folders above as they are written and as they really are: a path in a command is followed to the real one.
const real = perTurn(() => {
  const both = (list) => list.flatMap(([d, re]) => { const p = existing(d); return p === null || p === d ? [[d, re]] : [[d, re], [p, re]]; });
  return { files: both(FILES), program: both(PROGRAM), folders: [...new Set(FOLDERS.flatMap((d) => [d, existing(d) ?? d]))], versions: CLI_VERSIONS, names: /** @type {Map<string, string[]>} */ (new Map()) };
});
const isOneOf = (files, p) => files.some(([dir, re]) => path.dirname(p) === dir && re.test(path.basename(p)));
const isState = (p) => isOneOf(real().files, p) || sshIncludes().some((x) => path.matchesGlob(p, x));
const isProgram = (p) => isOneOf(real().program, p) || (CLI_VERSIONS !== null && isInside(p, CLI_VERSIONS)); // running it is no change
const isWritten = (p) => isState(p) || isProgram(p);
const holdsState = (p) => real().folders.some((f) => isInside(f, p)); // the folder itself or one above it
// The names in a folder that are state, or a folder with state: also the ones that are not there yet.
function stateNames(dir) {
  const { names, folders } = real();
  let found = names.get(dir);
  if (!found) {
    found = SAMPLES.filter((x) => isWritten(path.join(dir, x)));
    for (const f of folders) if (f !== dir && isInside(f, dir)) found.push(f.slice(dir === '/' ? 1 : dir.length + 1).split('/')[0]);
    names.set(dir, found);
  }
  return found;
}

// The real places a shell word stands for. Also --opt=path, of=path and file:path?mode=…; nothing for a word that is no path.
const NOWHERE = { paths: /** @type {string[]} */ ([]), unseen: false };
function placesFor(word, cwd) {
  let w = word.replace(/^(?:--?[\w-]+|\w+)=/, '').replace(/^file:(?:\/\/)?/, '').replace(/\?(?:mode|immutable|cache)=.*$/, '');
  w = w.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, STEWARD_HOME).replace(/^\$(?:PWD|\{PWD\})(?=\/|$)/, cwd);
  const p = !w || w.startsWith('-') || /[$`]/.test(w) ? null : withHome(w, cwd);
  return p === null ? NOWHERE : placesOf(p.startsWith('/') ? p : `${cwd}/${p}`, stateNames);
}
// Is one of the places like this? A place in the view of another process can be anything.
const reaches = (word, cwd, test) => { const { paths, unseen } = placesFor(word, cwd); return unseen || paths.some(test); };
const LOST = '/dev/null/unknown'; // a folder that is nowhere
const changedOrHeld = (p) => isWritten(p) || holdsState(p);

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
const HOME_FILES = [homeText(CLAUDE_JSON), `${homeText(CLAUDE_DIR)}/settings(?:\\.[\\w-]+)?\\.json`, homeText(CLAUDE_BIN), ...(CLI_VERSIONS ? [`${homeText(CLI_VERSIONS)}/[\\w.-]+`] : []),
  `${homeText(SNAPSHOTS)}/snapshot-[\\w.-]+`, `${homeText(STEWARD_HOME)}/\\.(?:${STARTUP.join('|')})`, ...SSH_DIRS.map((d) => `${homeText(d)}/(?:config|known_hosts)`),
  ...TARGET_VARS.flatMap((f) => [homeText(f), `${homeText(path.dirname(f))}/hosts`])];
const DATABASE = quoted([`${escapeRe(DATA)}/steward\\.db`]);
const STATE_FILE = quoted([`${escapeRe(DATA)}/mcp(?:-[\\w-]+)?\\.json`, ...SOCKET_DIRS.map((d) => `${escapeRe(d)}/(?:mcp-|settings-hook)[\\w-]*\\.json`),
  ...HOME_FILES]);
// A call that takes one of the folders away or puts another in its place.
const FOLDER_CALL = new RegExp(`\\b(?:rmtree|rename|renameSync|move|rm|rmSync|rmdir|rmdirSync|replace|copytree|cp|cpSync|symlink|symlinkSync)\\s*\\([^)]{0,300}['"\`](?:${FOLDERS.map(homeText).join('|')})/?['"\`]`);
// The same files in a program text, where they need no quotes (sed 'w file').
const STATE_TEXT = new RegExp(`(?<![.~/-])(?:${[`${escapeRe(DATA)}/(?:steward\\.db|mcp[\\w-]*\\.json)`, ...SOCKET_DIRS.map((d) => `${escapeRe(d)}/[\\w-]+\\.(?:sock|json)`), ...HOME_FILES].join('|')})(?![\\w.-]*\\w)`);
const NOT_JUST_READ = quoted([...socketText, ...SECRETS.map((p) => `${escapeRe(p)}(?:/[\\w./@-]*)?`)]); // talking to a socket is never just reading
const OPENED_READ_ONLY = /\bread_?only['"]?\s*[:=]\s*true\b|\bmode=ro\b|\bimmutable=1\b/i;

// Code on the command line or in a heredoc for an interpreter.
export function codeChangesState(code) {
  if (NOT_JUST_READ.test(code)) return true; // nosemgrep: regex_dos — literal paths between quotes
  if (DATABASE.test(code) && !OPENED_READ_ONLY.test(code) && SQL_WRITES.test(code)) return true; // nosemgrep: regex_dos — literal words with single runs of blanks
  if (FOLDER_CALL.test(code)) return true; // nosemgrep: regex_dos — literal words, one bounded class up to ")"
  return STATE_FILE.test(code) && FILE_WRITES.test(code); // nosemgrep: regex_dos — as above
}

// Commands that read their files but are no reading commands to lib/target/reads.js (it knows them too little to free them).
const READS_FILES = new Set(['[', '[[', 'for', 'case', 'select', 'readonly', 'declare', 'typeset', 'namei', 'getfacl', 'env', 'less', 'strings', 'awk', 'gawk', 'mawk', 'od', 'cmp', 'base64', 'lsof', 'fuser', 'file', 'sort', 'uniq', 'rg', 'export', 'local',
  'source', '.', 'shellcheck', 'ssh', 'autossh', 'sshpass', 'ssh-keyscan']);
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
// A file that sqlite3 writes besides its database: .once file, writefile('file'), VACUUM INTO 'file', ATTACH 'file'.
const DOT_FILE = /^\s*\.(?:once|output|backup|save|clone|log|excel|open)\b(.*)$/;
const sqlWritesElsewhere = (sql, cwd) => sql.some((s) => (STATE_TEXT.test(s) && SQL_WRITES.test(s)) // nosemgrep: regex_dos — literal paths and words
  || s.split('\n').some((l) => (DOT_FILE.exec(l)?.[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? []).some((x) => reaches(x.replace(/^(['"])(.*)\1$/, '$2'), cwd, isWritten)))); // nosemgrep: regex_dos — on one line

// cp, install, rsync and friends change only their destination: the file itself, or the folder it lands in. mv also takes
// the file away, and a link is a second name for it.
const COPY_OPTIONS = { value: 'tS', long: ['target-directory', 'suffix'], abbreviated: true, permute: true };
/** @type {Record<string, import('./options.js').OptionSpec>} */
const COPIES = {
  cp: COPY_OPTIONS, mv: COPY_OPTIONS, ln: COPY_OPTIONS, rsync: SPEC.rsync, scp: { ...SPEC.scp, permute: true },
  install: { value: 'gmotS', long: ['group', 'mode', 'owner', 'target-directory', 'suffix', 'strip-program'], abbreviated: true, permute: true },
};
const overNetwork = (c) => c === 'rsync' || c === 'scp';
function copyChanges(c, a, cwd, lost) {
  const read = readOptions(a, COPIES[c]), sources = [...read.words], has = (...names) => hasOption(read, ...names);
  if (c === 'rsync' && has('n', 'dry-run', 'list-only')) return false;
  let target = (overNetwork(c) ? undefined : valuesOf(read, 't', 'target-directory').at(-1)) ?? sources.pop() ?? '';
  if (c === 'ln' && !sources.length && !has('t', 'target-directory')) { sources.push(target); target = '.'; } // ln -s /x/file: into this folder
  const alsoSource = c === 'mv' || c === 'ln' || (c === 'cp' && has('l', 's', 'link', 'symbolic-link')) || has('remove-source-files');
  if (alsoSource && sources.some((x) => reaches(x, cwd, changedOrHeld))) return true;
  if (/^[\w.@-]+:/.test(target)) return false; // on another machine
  if (reaches(target, cwd, isWritten)) return true;
  const holding = placesFor(target, lost ? LOST : cwd).paths.filter(holdsState);
  if (!holding.length) return false;
  // Onto the folder itself, or with the folders the source stands in: what lands there is not to be seen.
  const instead = !overNetwork(c) && has('T', 'no-target-directory', ...(c === 'ln' ? ['n', 'no-dereference'] : []));
  if (instead || has('parents', 'files-from', ...(c === 'rsync' ? ['R', 'relative'] : []))) return true;
  return sources.some((x) => holding.some((dir) => landsOnState(c, x, dir)));
}
// dir/. (and for rsync dir/) means what is in it, and those names are not to be seen.
const CONTENTS = /(?:^|\/|:)\.{1,2}\/*$/;
function landsOnState(c, source, dir) {
  const x = source.replace(/^(?:rsync|scp):\/\/[^/]*\//, '').replace(overNetwork(c) ? /^[\w.@-]+:/ : /^$/, '');
  if (CONTENTS.test(x) || x === '' || (c === 'rsync' && (x.endsWith('/') || /::[^/]*$/.test(source)))) return true;
  const name = path.basename(x), names = PATTERN.test(name) ? stateNames(dir).filter((n) => matches(n, name)) : [name];
  return names.some((n) => placesOf(path.join(dir, n)).paths.some(changedOrHeld));
}

// Programs that unpack names of their own into a folder: into one that holds state, that can be any of its files.
const TAR = { value: 'bCfFgHIKLNTVX', long: ['directory', 'file', 'listed-incremental', 'index-file', 'files-from', 'exclude', 'exclude-from', 'strip-components', 'transform', 'xform', 'use-compress-program', 'to-command', 'owner', 'group', 'mode', 'format',
  'checkpoint-action', 'suffix', 'starting-file', 'newer', 'label', 'record-size', 'blocking-factor', 'tape-length', 'info-script', 'new-volume-script', 'rsh-command', 'rmt-command', 'quoting-style', 'warning', 'mtime', 'sort'], abbreviated: true, permute: true };
// tar xfC file dir: the letters of the first word take their values from the words behind it, in that order.
function tarWords([first = '', ...rest]) {
  if (!first || first.startsWith('-')) return [first, ...rest];
  const words = [...first].flatMap((x) => (TAR.value.includes(x) ? [`-${x}`, rest.shift() ?? ''] : [`-${x}`]));
  return [...words, ...rest];
}
function tarUnpacks(a, cwd) {
  const read = readOptions(tarWords(a), TAR), has = (...names) => hasOption(read, ...names);
  const makes = has('c', 'r', 'u', 'A', 'create', 'append', 'update', 'catenate', 'concatenate', 'delete');
  if (valuesOf(read, 'g', 'listed-incremental', 'index-file', ...(makes ? ['f', 'file'] : [])).some((x) => reaches(x, cwd, isWritten))) return true;
  if (makes) return has('remove-files') && read.words.some((x) => reaches(x, cwd, changedOrHeld));
  if (!has('x', 'extract', 'get') || has('O', 'to-stdout')) return false;
  const folders = [cwd];
  for (const x of valuesOf(read, 'C', 'directory')) folders.push(path.isAbsolute(withHome(x, cwd) ?? x) ? x : `${folders.at(-1)}/${x}`);
  if (has('P', 'absolute-names', 'absolute-paths')) return true;
  const named = !has('T', 'files-from', 'strip-components', 'transform', 'xform', 's', 'wildcards');
  return (folders.length > 1 ? folders.slice(1) : folders).some((dir) => unpacksInto(dir, named ? read.words : [], cwd));
}
// members: the names it takes from the archive, none when it takes everything or they are not to be seen.
function unpacksInto(dir, members, cwd) {
  const { paths, unseen } = placesFor(dir, cwd);
  if (unseen) return true;
  return paths.filter(holdsState).some((p) => !members.length || members.some((m) => PATTERN.test(m) || changedOrHeld(path.join(p, m))));
}
/** @type {Record<string, (a: string[], cwd: string) => boolean>} */
const UNPACKS = {
  tar: tarUnpacks, bsdtar: tarUnpacks, gtar: tarUnpacks,
  unzip: (a, cwd) => {
    const read = readOptions(a, { value: 'dP', permute: true });
    return !hasOption(read, 'l', 't', 'v', 'Z', 'p', 'c', 'z') && unpacksInto(valuesOf(read, 'd').at(-1) ?? '.', hasOption(read, 'x') ? [] : read.words.slice(1), cwd);
  },
  cpio: (a, cwd) => {
    const read = readOptions(a, { value: 'CDEFHIMOR', long: ['directory', 'file', 'format', 'pattern-file', 'owner'], abbreviated: true, permute: true }), pass = hasOption(read, 'p', 'pass-through');
    return (pass || hasOption(read, 'i', 'extract')) && !hasOption(read, 't', 'list') && unpacksInto((pass ? read.words[0] : undefined) ?? valuesOf(read, 'D', 'directory').at(-1) ?? '.', [], cwd);
  },
  '7z': sevenZip, '7za': sevenZip, '7zr': sevenZip,
  patch: (a, cwd) => {
    const read = readOptions(a, { value: 'BDdFgiopVYz', long: ['directory', 'input', 'output', 'strip', 'reject-file', 'prefix', 'suffix'], abbreviated: true, permute: true });
    return !hasOption(read, 'dry-run', 'version', 'help') && !read.words.length && unpacksInto(valuesOf(read, 'd', 'directory').at(-1) ?? '.', [], cwd); // the patch names the files
  },
};
function sevenZip([sub, ...a], cwd) {
  return (sub === 'x' || sub === 'e') && unpacksInto(a.find((x) => x.startsWith('-o'))?.slice(2) || '.', a.filter((x) => !x.startsWith('-')).slice(1), cwd);
}
// gunzip file.gz puts "file" next to it.
const DECOMPRESSES = /^(?:gunzip|bunzip2|unxz|unlzma|unzstd|gzip|bzip2|xz|zstd|uncompress)$/;
const decompressed = (x) => x.replace(/\.(?:gz|bz2|xz|lzma|zst|Z|z)$/, '');

// find: which names does it delete or hand to a program that changes them?
function findChanges(a, cwd) {
  const at = a.findIndex((x) => /^(?:-[a-zA-Z]|[(!])/.test(x) && !/^-(?:[HLP]|O\d)$/.test(x)); // the folders stand before the first test
  const folders = a.slice(0, at < 0 ? a.length : at).filter((x) => !x.startsWith('-')), tests = at < 0 ? [] : a.slice(at);
  const files = tests.filter((_, i) => /^-(?:fprint0?|fprintf|fls)$/.test(tests[i - 1] ?? '')); // nosemgrep: regex_dos — anchored literals
  if (files.some((x) => reaches(x, cwd, isWritten))) return true;
  if (!tests.some((x, i) => /^-(?:delete|rm)$/.test(x) || (/^-(?:exec|ok)(?:dir)?$/.test(x) && !runsReader(tests.slice(i + 1))))) return false; // nosemgrep: regex_dos — anchored literals
  const names = tests.filter((_, i) => /^-i?name$/.test(tests[i - 1] ?? '')), certain = names.length > 0 && !tests.some((x) => /^(?:!|-not|-i?path|-i?wholename|-i?regex)$/.test(x)); // nosemgrep: regex_dos — anchored literals
  return (folders.length ? folders : ['.']).some((dir) => reaches(dir, cwd, (p) => isWritten(p) || (holdsState(p) && (!certain || names.some(coversState)))));
}
const runsReader = (w) => { const end = w.findIndex((x) => x === ';' || x === '+'); return partReads(w.slice(0, end < 0 ? w.length : end)); };
const coversState = (pattern) => [...SAMPLES, ...FOLDERS.map((f) => path.basename(f))].some((x) => matches(x, pattern));

const REMOVES = new Set(['rm', 'chmod', 'chown', 'chgrp', 'shred', 'setfacl', 'chattr']);
const WRITES_ARGUMENTS = new Set([...REMOVES, 'tee', 'dd', 'truncate', 'touch', 'patch', 'unlink']);

// An unknown command with one of these words may have to do with the state; the ones above are always looked at.
const MAY_CONCERN = new RegExp(['steward\\.db', 'mcp', '\\.sock\\b', 'settings', 'snapshot', `\\.(?:${STARTUP.join('|')})\\b`, 'config', '_hosts\\b', '\\bhosts\\b', '[*?[{]', '/run/', '/proc/',
  ...[...TARGET_VARS.map((f) => path.basename(f)), path.basename(CLAUDE_JSON), path.basename(CLAUDE_BIN), DATA, ...SOCKET_DIRS, ...SECRETS, ...(CLI_VERSIONS ? [CLI_VERSIONS] : [])].map(escapeRe)].join('|'));

// One command on this machine: its name, its arguments, the files it redirects its output to and the ones it gets as
// input. stdin = the heredoc text it gets. lost: the folder is not known, so a command that puts files of its own choice in it is
// not judged by the work folder.
/** @param {{ c: string, a: string[], written?: string[], inputs?: string[], cwd?: string, lost?: boolean, stdin?: string | null }} command */
export function commandChangesState({ c, a, written = [], inputs = [], cwd = WORKDIR, lost = false, stdin = null }) {
  if (readsSecrets(c, a, { folders: [cwd], inputs })) return true;
  if (written.some((x) => reaches(x, cwd, isWritten))) return true;
  if (Object.hasOwn(COPIES, c)) return copyChanges(c, a, cwd, lost);
  if (Object.hasOwn(UNPACKS, c) && UNPACKS[c](a, lost ? LOST : cwd)) return true;
  if (c === 'find') return findChanges(a, lost ? LOST : cwd);
  if (WRITES_ARGUMENTS.has(c) && a.some((x) => reaches(x, cwd, REMOVES.has(c) ? changedOrHeld : isWritten))) return true;
  if (DECOMPRESSES.test(c) && a.some((x) => reaches(decompressed(x), cwd, isWritten))) return true;
  if (c === 'ssh-keygen') return keygenChanges(a, cwd);
  return textChangesState(c, a, cwd, stdin) || argumentsChangeState(c, a, cwd, stdin);
}
// ssh-keygen -R and -H rewrite the list of known hosts, the user's own when no file is named.
function keygenChanges(a, cwd) {
  const read = readOptions(a, { value: 'aBbCDEFfIJKLMmNnOPRrSsTVWwYZz', permute: true }), file = valuesOf(read, 'f').at(-1);
  if (hasOption(read, 'R', 'H')) return file === undefined || reaches(file, cwd, isWritten);
  return !hasOption(read, 'F', 'l', 'y', 'L') && file !== undefined && reaches(file, cwd, isWritten);
}
// awk '… > "file"', sed 'w file', sqlite3 x ".once file": a program that writes, and names one of the files in its own text.
function textChangesState(c, a, cwd, stdin) {
  if (!isTextProgram(c)) return false;
  if (isSqlite(c)) return sqlWritesElsewhere([...a, ...(stdin === null ? [] : [stdin])], cwd);
  if (!a.some((x) => STATE_TEXT.test(x) && !reaches(x, cwd, isWritten))) return false; // nosemgrep: regex_dos — literal paths
  const { writes, hidden } = programText(c, a, () => null);
  return writes || hidden;
}
// A command that is not known here, with one of the files among its arguments: only the known ones just read it.
function argumentsChangeState(c, a, cwd, stdin) {
  const words = a.filter((x) => MAY_CONCERN.test(x)); // nosemgrep: regex_dos — literals
  if (!words.some((x) => pathsIn(x).some((p) => reaches(p, cwd, isState)))) return false;
  if (isSqlite(c)) { const sql = stdin === null ? sqlOf(a) : [stdin]; return sql === null || sqlWrites(sql); }
  if (c === 'sed') return a.some((x) => /^-[a-zA-Z]*i|^--in-place/.test(x));
  if (Object.hasOwn(UNPACKS, c)) return false;
  if (c === 'sort' || c === 'uniq' || c === 'rg') return !partReads([c, ...a]);
  return !READS_FILES.has(c) && !onlyPrints(c, a) && !partReads([c, ...a]);
}

// The file tools of the CLI: a write to one of the files, or anything with the credentials.
const WRITES = new Set(EDIT_TOOLS);
export function toolChangesState(tool, input = {}) {
  const given = input.file_path ?? input.notebook_path ?? input.path;
  if (toolReadsSecrets(tool, input)) return true;
  return typeof given === 'string' && WRITES.has(tool) && reaches(given, WORKDIR, isWritten);
}
export const isSqliteCommand = (word) => isSqlite(baseName(word));
