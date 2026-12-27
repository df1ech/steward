// Which words of a command, or paths of a file tool, reach the credentials the service manager hands to the server
// (/run/credentials). Those are never just reading, whatever the level or the rules say (#302, #747). A path is followed the
// way the kernel does it, link by link, and a wildcard to the names that are there; what cannot be followed (another
// process's view of the files) counts as reaching them. What a program does by itself is not seen.
import path from 'node:path';
import { STEWARD_HOME, WORKDIR, isInside } from '../paths.js';
import { perTurn } from '../util.js';
import { PATH_MAX, PATTERN, existing, inProc, leavesView, namesFor, pathsIn, withHome } from './disk-paths.js';

// Within one decision the answers are kept, as in disk-paths.js.
const kept = perTurn(() => ({ reach: /** @type {Map<string, Reach>} */ (new Map()) }));

export const SECRETS = [...new Set(['/run/credentials', ...(process.env.CREDENTIALS_DIRECTORY ? [process.env.CREDENTIALS_DIRECTORY] : [])].flatMap((p) => [p, existing(p) ?? p]))];
const isSecret = (p) => SECRETS.some((s) => isInside(p, s));
const holdsSecret = (p) => SECRETS.some((s) => isInside(s, p));

// 'inside': the credentials or their folder; 'above': a folder that holds them, which matters to what reads whole folders.
/** @typedef {'inside' | 'above' | null} Reach */
const NAMES_MAX = 20_000; // names and folders looked at for one word

// One step of a path: where the part leads from this folder. What is not there leads nowhere, except towards the credentials
// themselves (a machine without them).
function step(dir, part, budget) {
  budget.left -= 1;
  return namesFor(dir, part, budget).map(({ name, link }) => {
    const p = path.join(dir, name);
    return link ? existing(p) ?? (isSecret(p) || holdsSecret(p) ? p : null) : p;
  }).filter((p) => p !== null);
}
// Follows an absolute path. → the furthest it reaches.
/** @param {string} text @returns {Reach} */
function follow(text) {
  const { reach } = kept();
  if (!reach.has(text)) { const found = outright(text); reach.set(text, found === undefined ? walk(text) : found); }
  return reach.get(text) ?? null;
}
const reachAt = (p) => (isSecret(p) ? 'inside' : inProc(p) || holdsSecret(p) ? 'above' : null);
const NEEDS_STEPS = /[*?[]|(?:^|\/)\.\.(?:\/|$)|^\/+proc\//;
// An ordinary path that is there: one look is enough. undefined: it has to be followed step by step.
function outright(text) {
  if (text.length > PATH_MAX || NEEDS_STEPS.test(text)) return undefined;
  const p = existing(text);
  return p === null ? undefined : reachAt(p);
}
// The next part from every folder at once. After too many names only the folders that hold the credentials go on.
function onwards(dirs, part, budget) {
  const next = new Set();
  for (const dir of dirs) if (budget.left >= 0 || holdsSecret(dir)) for (const p of step(dir, part, budget)) next.add(p);
  return [...next];
}
/** @param {string} text @returns {Reach} */
function walk(text) {
  if (text.length > PATH_MAX && !PATTERN.test(text)) return null;
  const parts = text.split('/').filter((x) => x !== '' && x !== '.'), budget = { left: NAMES_MAX };
  let dirs = ['/'];
  for (const [i, part] of parts.entries()) {
    if (part === '..') { dirs = [...new Set(dirs.map((d) => path.dirname(d)))]; continue; }
    if (dirs.some((d) => leavesView(d, part))) return i === parts.length - 1 ? 'above' : 'inside';
    const from = dirs;
    dirs = onwards(from, part, budget);
    // Folders that were left out can still turn towards the credentials: with .. or a link in /proc.
    if (dirs.some(isSecret) || (budget.left < 0 && (parts.includes('..', i) || [...from, ...dirs].some(inProc)))) return 'inside';
  }
  return dirs.some((d) => reachAt(d)) ? 'above' : null;
}

// The variables bash fills in, as far as they are known: what the server hands on, and the folder. "$_" is the last word of
// the command before it.
const VARIABLE = /\$(?:\{(\w+)\}|(\w+|[@*#?$!-]))/g;
const fill = (word, cwd) => word.replace(VARIABLE, (_, braced, bare) => { // nosemgrep: regex_dos — linear, on one shell word
  const name = braced ?? bare;
  if (name === 'PWD' || name === 'OLDPWD') return cwd;
  return name === 'HOME' ? STEWARD_HOME : /^[A-Za-z]/.test(name) ? process.env[name] ?? '' : '';
});
/** @param {string} word @param {string[]} folders @returns {Reach} */
function reachOf(word, folders) {
  if (/^\S*\$(?:\{_\}|_(?!\w))\S*$/.test(word)) return 'inside'; // nosemgrep: regex_dos — two runs around one literal
  /** @type {Reach} */
  let found = null;
  for (const cwd of folders) {
    const text = withHome(fill(word, cwd), cwd);
    if (text === null) { if (word.includes('..')) return 'inside'; continue; } // the home of another user
    if (text === '') continue;
    const reach = follow(text.startsWith('/') ? text : `${cwd}/${text}`);
    if (reach === 'inside') return reach;
    found ??= reach;
  }
  return found;
}
// Programs that only print or cut the text of their words.
const TEXT_ONLY = new Set(['echo', 'printf', 'basename', 'dirname', 'true', 'pwd']);
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'zgrep', 'rg']);
// Options of grep and rg that surely take no word after them: then the first word is the pattern, which is only text.
const GREP_PLAIN = /^(?:-[abchHilLnoqsvwxzEFGPUIrRS]+|-[ABCm]\d+|-\d+|--(?:recursive|line-number|ignore-case|files-with-matches|files-without-match|count|no-messages|word-regexp|line-regexp|fixed-strings|extended-regexp|perl-regexp|only-matching|invert-match|quiet|with-filename|no-filename|hidden|no-ignore)|--(?:include|exclude|exclude-dir|color|colour|glob|type|max-count)=.*)$/;
// Does it read every file below a folder it is given?
function readsFolders(c, a) {
  if (c === 'rg' || c === 'git') return true; // git diff /a /b compares two folders
  if (c === 'diff') return a.some((x) => /^-[^-]*r|^--r/.test(x));
  return GREPS.has(c) && a.some((x) => /^-[^-]*[rR]|^--(?:r|de)|recurse$/.test(x));
}
const isPlainWord = (x) => !x.startsWith('-') && !/^\d*</.test(x);

/**
 * Does this command, run on this machine, read or name the credentials? folders: where it may run (the one it starts in
 * first, then the ones a cd may have gone to); inputs: files it gets through a redirection, when those are not among its words.
 * @param {string} c @param {string[]} a @param {{ folders?: string[], inputs?: string[] }} [options]
 */
export function readsSecrets(c, a, { folders = [WORKDIR], inputs = [] } = {}) {
  let words = a;
  if (TEXT_ONLY.has(c)) words = a.filter((x, i) => /^\d*</.test(x) || /^\d*<$/.test(a[i - 1] ?? '') || PATTERN.test(x));
  else if (GREPS.has(c) && a.every((x) => isPlainWord(x) || GREP_PLAIN.test(x) || x === '--')) {
    const pattern = a.findIndex(isPlainWord);
    words = a.filter((_, i) => i !== pattern);
  }
  const whole = readsFolders(c, a);
  const hit = (reach) => reach === 'inside' || (whole && reach === 'above');
  if ([...new Set([...words, ...inputs])].some((x) => pathsIn(x).some((p) => p !== '' && hit(reachOf(p, folders))))) return true;
  // Without a file of its own it reads the folder it is in.
  return whole && (words.some(isPlainWord) ? folders.slice(1) : folders).some((d) => reachOf(d, [d]) !== null);
}
// The file tools of the CLI. Grep reads every file below its path; Glob and LS only show names.
export function toolReadsSecrets(tool, input = {}) {
  return [input.file_path, input.notebook_path, input.path].some((p) => {
    const reach = typeof p === 'string' && p !== '' ? reachOf(p, [WORKDIR]) : null;
    return reach === 'inside' || (tool === 'Grep' && reach === 'above');
  });
}
