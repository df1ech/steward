// Paths in a command, followed the way the kernel does it: link by link, a wildcard to the names that are there. Shared by
// the two that ask where a path ends up: the credentials of the service (secret-paths.js) and Steward's own state (own-state.js).
import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { OS_USER, STEWARD_HOME, isInside } from '../paths.js';
import { perTurn } from '../util.js';

export const PATH_MAX = 4096; // the kernel takes no longer one, a pattern can be longer than what it stands for
export const PATTERN = /[*?[]/;
const PROCESS = /^\/proc\/\d+(?:\/task\/\d+)?$/; // cwd and root in there are links into the view of that process
const LINKS_MAX = 8;

// The real path, null for what is not there. Within one decision the answers are kept: the level, the rules and the label ask
// for the same words, and a loop does for each of its values.
const kept = perTurn(() => ({ real: /** @type {Map<string, string | null>} */ (new Map()), places: /** @type {Map<string, Places>} */ (new Map()) }));
export function existing(p) {
  const { real } = kept();
  let found = real.get(p);
  if (found === undefined) {
    found = null;
    if (existsSync(p)) try { found = realpathSync.native(p); } catch { /* gone meanwhile */ } // most words are no path, and an error costs more than a look
    real.set(p, found);
  }
  return found;
}

// A shell pattern as a list of steps: null for *, otherwise what one character must be. A set that is not followed here
// accepts any character, and [[:alpha:] anything from there on.
const TOKEN = /\*+|\[[!^]?[\s\S][^\]]*\]|[\s\S]/gu;
function setStep(set) {
  const not = /^[!^]/.test(set);
  try {
    const re = new RegExp(`^[${not ? '^' : ''}${set.slice(not ? 1 : 0).replace(/[\\\]^[]/g, '\\$&')}]$`, 'u');
    return (x) => re.test(x); // nosemgrep: regex_dos — one set on one character
  } catch { return () => true; } // a range the wrong way round
}
function stepOf(token) {
  if (token.startsWith('*')) return null;
  if (token === '?' || token === '[') return () => true;
  return token.startsWith('[') ? setStep(token.slice(1, -1)) : (x) => x === token;
}
function stepsOf(pattern) {
  const tokens = pattern.match(TOKEN) ?? [], odd = tokens.findIndex((x) => x.length > 1 && x.startsWith('[') && x.includes('[', 1)); // nosemgrep: regex_dos — each class ends at its own bracket
  return (odd < 0 ? tokens : [...tokens.slice(0, odd), '*']).map(stepOf);
}
// Goes back to the last * only, so the work stays name × pattern.
function fits(text, steps) {
  const name = Array.from(text);
  if (name[0] === '.' && steps[0]?.('.') !== true) return false; // * and ? never find a hidden name
  let at = 0, k = 0, star = -1, from = 0;
  while (at < name.length) {
    if (k < steps.length && steps[k] === null) { star = k++; from = at; continue; }
    if (k < steps.length && steps[k](name[at])) { k++; at++; continue; }
    if (star < 0) return false;
    k = star + 1; at = ++from;
  }
  while (k < steps.length && steps[k] === null) k++;
  return k === steps.length;
}
export const matches = (name, pattern) => fits(name, stepsOf(pattern));
// The names in a folder that one part of a path stands for. Without a match bash leaves the pattern as it is, and older
// versions find ".." with .* too.
export function namesFor(dir, part, budget) {
  if (!PATTERN.test(part)) return [{ name: part, link: true }];
  let items = [];
  try { items = readdirSync(dir, { withFileTypes: true }); } catch { /* not there, or not ours to read */ }
  budget.left -= items.length;
  const steps = stepsOf(part);
  const found = items.filter((it) => fits(it.name, steps)).map((it) => ({ name: it.name, link: it.isSymbolicLink() }));
  return [...found, { name: part, link: true }, ...(/^\.[.*?[]/.test(part) ? [{ name: '..', link: true }] : [])];
}
export const inProc = (p) => isInside(p, '/proc'); // the links in there lead anywhere
export const leavesView = (dir, part) => PROCESS.test(dir) && ['cwd', 'root'].some((x) => (PATTERN.test(part) ? matches(x, part) : x === part));
export function withHome(word, cwd) {
  const m = /^~([\w.-]*|[+])(?=\/|$)/.exec(word);
  if (!m) return word;
  const home = m[1] === '' || m[1] === OS_USER ? STEWARD_HOME : m[1] === '+' || m[1] === '-' ? cwd : null;
  return home === null ? null : home + word.slice(m[0].length);
}
const OPTION_LETTERS = 64; // looked at from both ends of a longer row of letters
// The paths one word can hold: itself, behind a redirection (<file), behind --option= and glued to a short option (-f/file).
export function pathsIn(word) {
  const w = word.replace(/^\d*<+/, '');
  if (!w.startsWith('-')) return [w, ...(/^\w+=/.test(w) ? [w.slice(w.indexOf('=') + 1)] : [])];
  if (w.startsWith('--')) return w.includes('=') ? [w.slice(w.indexOf('=') + 1)] : [];
  const end = Math.min(/[/~$*?[.]/.exec(w)?.index ?? w.length, w.length - 1), starts = new Set(); // a path starts at its first such character, or before it
  for (let i = 2; i <= end; i++) if (i <= OPTION_LETTERS || i >= end - OPTION_LETTERS) starts.add(i);
  return [...starts].map((i) => w.slice(i));
}


/** @typedef {{ paths: string[], unseen: boolean }} Places unseen: it goes through the view of another process */
const NAMES_MAX = 5000; // names and folders looked at for one word
const IN_DEV = /^\/dev\/(?:null|zero|full|tty|std(?:in|out|err)|fd\/\d+)$/;
const NEEDS_STEPS = /[*?[]|(?:^|\/)\.\.?(?:\/|$)|^\/+(?:proc|dev)\//;
const OPEN_FILES = /^\/proc\/\d+(?:\/task\/\d+)?\/fd$/;
/**
 * Every real path an absolute path can stand for: the name itself in its real folder, and what it links to. What is not there
 * yet stays as it is written. A pattern stands for the names on disk, and for those that known(folder) gives.
 * @param {string} text @param {(dir: string) => string[]} [known] @returns {Places}
 */
export function placesOf(text, known = () => []) {
  const { places } = kept();
  let found = places.get(text);
  if (!found) { found = findPlaces(text, known, 0); places.set(text, found); }
  return found;
}
/** @returns {Places} */
function findPlaces(text, known, depth) {
  if (text.length > PATH_MAX || IN_DEV.test(text)) return { paths: [], unseen: false };
  const plain = NEEDS_STEPS.test(text) ? null : plainPlace(text, known, depth);
  if (plain) return { paths: plain, unseen: false };
  const parts = text.split('/').filter((x) => x !== '' && x !== '.'), budget = { left: NAMES_MAX };
  let dirs = ['/'], found = dirs;
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    if (part === '..') { found = dirs = [...new Set(dirs.map((d) => path.dirname(d)))]; continue; }
    if (dirs.some((d) => leavesView(d, part) || (OPEN_FILES.test(d) && !last))) return { paths: [], unseen: true };
    if (last && dirs.every((d) => OPEN_FILES.test(d))) return { paths: [], unseen: false };
    const { itself, behind } = throughAll(dirs, (dir) => namesOf(dir, part, budget, known), (p) => existing(p) ?? dangling(p, known, depth));
    dirs = behind;
    found = [...new Set([...itself, ...behind])];
  }
  return { paths: found, unseen: false };
}
// An ordinary path: one look at its folder and one at itself. null when the folder is not there.
function plainPlace(text, known, depth) {
  const folder = existing(path.dirname(text));
  if (folder === null) return null;
  const itself = path.join(folder, path.basename(text));
  return [...new Set([itself, existing(text) ?? dangling(itself, known, depth)])];
}
// One part of a path from every folder at once: the names themselves, and what is behind them when they are a link.
function throughAll(dirs, names, behindLink) {
  const itself = new Set(), behind = new Set();
  for (const dir of dirs) for (const { name, link } of names(dir)) {
    const p = path.join(dir, name);
    itself.add(p);
    behind.add(link ? behindLink(p) : p);
  }
  return { itself, behind: [...behind] };
}
// After too many names only the ones that matter go on.
function namesOf(dir, part, budget, known) {
  const names = budget.left >= 0 ? namesFor(dir, part, budget) : [{ name: part, link: true }];
  if (PATTERN.test(part)) for (const name of known(dir)) if (matches(name, part)) names.push({ name, link: true });
  return names;
}
// A link to a file that is not there yet: writing to it makes that file.
function dangling(p, known, depth) {
  try {
    if (depth < LINKS_MAX && lstatSync(p).isSymbolicLink()) return findPlaces(path.isAbsolute(readlinkSync(p)) ? readlinkSync(p) : `${path.dirname(p)}/${readlinkSync(p)}`, known, depth + 1).paths.at(-1) ?? p;
  } catch { /* not there at all */ }
  return p;
}
