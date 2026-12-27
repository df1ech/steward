// The variables and the working folder of one command text: which value does $x have at this place? Only a value that is
// certain counts: assigned once in the text, before this place, and on a path that bash surely took. Everything else stays
// "$x", and a target with a variable in it is uncertain. An empty or unset variable matters as much as a wrong value:
// `ssh $x other-host reboot` goes to other-host when x is empty.
import { statSync } from 'node:fs';
import path from 'node:path';
import { WORKDIR, STEWARD_HOME } from '../paths.js';

const VARIABLE = /\$(?:\{(\w+)\}|(\w+))/g;
const ASSIGNMENT = /^(\w+)=([\s\S]*)$/;
const DECLARES = new Set(['export', 'readonly', 'local', 'declare', 'typeset']);
const DECLARE_FLAGS = /^-[gxr]+$/; // other options change what an assignment means (-i, -u, -n …)
const OPENS = new Set(['if', 'while', 'until', 'for', 'select', 'case']);
const SWITCHES = new Set(['then', 'do', 'else', 'elif']);
const CLOSES = new Set(['fi', 'done', 'esac']);
const CD_SEARCH_MAX = 100;
const LOOP_VALUES_MAX = 30;
const LIST_SEARCH_MAX = 60;

/**
 * The shell state at one place. value: a variable's certain value; cwd: the folder a cd in this text went to (undefined
 * without a cd, null when that is not certain); oddSplit: IFS was set, so a value may split at other places than blanks.
 * guess: the folder it most likely is when cwd is null; values: all values a loop variable gets here (for x in a b).
 * @typedef {{ value: (name: string) => string | undefined, cwd: string | null | undefined, oddSplit?: boolean, guess?: string | null, values?: (name: string) => string[] | undefined }} ShellState
 */
/** @type {ShellState} */
export const NO_STATE = { value: () => undefined, cwd: undefined };

export const fillVars = (w, { value }) => w.replace(VARIABLE, (text, braced, bare) => value(braced ?? bare) ?? text); // nosemgrep: regex_dos — linear, on one shell word
// The first loop variable in the words of a part that has no single value: [its name, its values], or null.
/** @param {import('./shell.js').ShellWords} w @param {ShellState} state @returns {[string, string[]] | null} */
export function loopVariable(w, state) {
  for (const i of w.expands ?? []) {
    for (const m of w[i].matchAll(VARIABLE)) { // nosemgrep: regex_dos — linear, on one shell word
      const name = m[1] ?? m[2], values = state.value(name) === undefined ? state.values?.(name) : undefined;
      if (values) return [name, values];
    }
  }
  return null;
}
export const withValue = (state, name, value) => ({ ...state, value: (n) => (n === name ? value : state.value(n)) });
// "$x" as the labels write it, from the first variable in a word; null when there is none.
export const firstVariable = (w) => { const m = new RegExp(VARIABLE).exec(w); return m && `$${m[1] ?? m[2]}`; };

// The words of a part the way bash makes them: known variables filled in, split into words when they stand outside quotes.
/** @param {import('./shell.js').ShellWords} w @param {ShellState} state @returns {string[]} */
export function expandWords(w, state) {
  if (!w.expands && !w.braces) return [...w];
  const live = new Set(w.expands), bare = new Set(w.bare), literal = new Set(w.literals), braces = new Set(w.braces), quoted = new Set(w.quotes);
  return w.flatMap((word, i) => (braces.has(i) ? expandBraces(word, quoted.has(i)) : [word]).flatMap((x) => {
    if (!live.has(i) || literal.has(i)) return [x];
    const filled = fillVars(x, state);
    if (!bare.has(i) || filled === x || /\$\(|`/.test(filled)) return [filled]; // the output of a command: not known, so in one piece; nosemgrep: regex_dos — literals
    return state.oddSplit && /\W/.test(filled) ? [x] : filled.split(/[ \t\n]+/).filter(Boolean);
  }));
}
// {a,b}c → ac bc, before anything else is filled in. With quotes in the word it is not known here where they stood, and too many
// words are not written out: then the word counts as not known.
const BRACES = /\{(?:[^{}]*,[^{}]*|-?\w+\.\.-?\w+(?:\.\.-?\d+)?)\}/;
const BRACE_WORDS_MAX = 100;
function expandBraces(word, quoted) {
  let words = [word];
  for (let again = true; again;) {
    again = false;
    words = words.flatMap((x) => { // nosemgrep: regex_dos — no nesting, on one shell word
      const m = /(?<!\$)/.test(x) ? BRACES.exec(x) : null;
      if (!m || x[m.index - 1] === '$') return [x];
      if (quoted || !m[0].includes(',')) return ['$(braces)'];
      again = true;
      return m[0].slice(1, -1).split(',').map((part) => x.slice(0, m.index) + part + x.slice(m.index + m[0].length));
    });
    if (words.length > BRACE_WORDS_MAX || words.some((x) => x.length > 4000)) return ['$(braces)'];
  }
  return words.filter(Boolean);
}

// How often each name is written in the text, counted too high rather than too low: x=, x+=, x[1]=, ${x:=…}, ((x = 1)),
// read x, for x in, unset x …
const WRITES = /(?<![\w$])([A-Za-z_]\w{0,100})(?:\[[^\]\n]{0,100}\])?(?:[-+*/%&|^:]|<<|>>)?=(?!=)/g;
const ARITHMETIC_WRITES = /(?<![\w$])([A-Za-z_]\w{0,100})[ \t]{0,20}(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|\+\+|--)|(?:\+\+|--)[ \t]{0,20}([A-Za-z_]\w{0,100})/g;
const WRITING_COMMAND = /(?<![\w$.-])(?:read|for|select|getopts|mapfile|readarray|unset|printf|wait|local|declare|typeset|let|coproc|exec)(?=[ \t])([^\n;|&]*)/g;
// A write to a name that only shows when it runs (printf -v "$n", export "$n=x", read "$n"), or through a reference.
const HIDDEN_WRITE = /\bprintf[ \t]+-v[ \t]*["']?\$|\b(?:declare|local|typeset)[ \t]+-\w*n|\b(?:declare|export|local|typeset|readonly|let)\b[^\n;|&]*[ \t"']\$\{?\w+\}?(?:\[|\+?=)|\b(?:read|mapfile|readarray|unset|getopts)\b[^\n;|&<]*[ \t]["']?\$/;
function writeCounts(text) {
  const counts = new Map();
  const add = (name) => counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const m of text.matchAll(WRITES)) add(m[1]);
  if (/\(\(|\$\[|\blet\b/.test(text)) for (const m of text.matchAll(ARITHMETIC_WRITES)) if (!/^\w+=/.test(m[0])) add(m[1] ?? m[2]); // nosemgrep: regex_dos — literals
  for (const m of text.matchAll(WRITING_COMMAND)) for (const name of m[1].match(/(?<![\w$=/.-])[A-Za-z_]\w*(?!\w|=)/g) ?? []) add(name);
  return counts;
}

// The control blocks (if … fi, while … done) as a chain of nested blocks; every branch is a block of its own.
/** @typedef {{ depth: number, parent: Block | null, cases?: boolean, loop?: boolean, lastCd?: number, lastSource?: number }} Block
 *   cases: between case and esac; lastCd, lastSource: the last part in a loop that changes the folder, or runs a text here */
/** @param {Block | null} parent @param {{ cases?: boolean, loop?: boolean }} [kind] @returns {Block} */
const block = (parent, kind = {}) => ({ depth: (parent?.depth ?? 0) + 1, parent, ...kind });
function within(inner, outer) {
  if (!outer) return true;
  let at = inner;
  while (at && at.depth > outer.depth) at = at.parent;
  return at === outer;
}
// Skips the keywords in front of a part's command and follows the blocks they open and close. → the index of the command.
function followKeywords(w, at) {
  const opening = w[0] === 'do' && !w.quotes?.includes(0) ? at.loop : null;
  at.loop = null;
  if (at.block?.cases && w.ops?.includes('))')) at.block = block(at.block.parent, { cases: true }); // behind the next pattern
  for (let k = 0; k < w.length; k++) {
    const rest = keyword(w, k, at);
    if (rest !== undefined) return rest;
    if (opening && k === 0) opening.block = at.block;
  }
  return w.length;
}
// Follows the keyword at k. → undefined when there may be another one behind it, otherwise the index of the command.
function keyword(w, k, at) {
  if (w.quotes?.includes(k)) return k; // 'if' is the name of a command
  const x = w[k], outer = at.block?.parent ?? null;
  if (OPENS.has(x)) return openBlock(x, w, k, at) ? w.length : undefined;
  if (SWITCHES.has(x)) at.block = block(outer, { loop: x === 'do' });
  else if (CLOSES.has(x)) at.block = outer;
  else if (x !== '!' && x !== 'time') return k;
  return undefined;
}
// → true when the rest of the part belongs to the keyword (for x in …, case x in …).
function openBlock(x, w, k, at) {
  at.block = block(at.block, { cases: x === 'case', loop: x === 'while' || x === 'until' });
  if (x === 'for') at.loop = { name: w[k + 1], list: w[k + 2] === 'in' ? k + 3 : w.length };
  return x === 'for' || x === 'select' || x === 'case';
}
// What joins a part to the one before it: '&&', '||', '|' or '' (a new command list). What stands before a bracket or a
// keyword such as while belongs to the whole group or loop.
const LINK = { '&&': '&&', '||': '||', '|': '|' };
function linkOf(w) {
  if (OPENS.has(w.find((x) => x !== '!' && x !== 'time'))) return '';
  const op = [...(w.ops ?? [])].reverse().find((x) => LINK[x] || x === '(' || x === '{');
  return LINK[op] ?? '';
}
function markLoops(from, kind, k) { for (let b = from; b; b = b.parent) if (b.loop) b[kind] = k; }
const runsHere = (word) => word === 'source' || word === '.' || word === 'eval';
const changesFolder = (word) => word === 'cd' || word === 'pushd' || word === 'popd';

// Where every part stands: in which group, block and command list, and whether bash may skip it or run it in a subshell.
/**
 * @typedef {{ k: number, start: number, scope: import('./shell.js').ShellScope | null, block: Block | null, chain: number, or: number, link: string,
 *   piped: boolean, background: boolean, loop: { name: string, list: number, block?: Block, values?: string[] } | null }} Place
 */
/** @param {import('./shell.js').ShellWords[]} parts @returns {Place[]} */
function placesOf(parts) {
  const at = { block: /** @type {Block | null} */ (null), loop: /** @type {any} */ (null), chain: 0, or: 0 };
  /** @type {Place[]} */
  const places = parts.map((w, k) => {
    const link = linkOf(w);
    if (!link) { at.chain++; at.or = 0; }
    if (link === '||') at.or++;
    const start = followKeywords(w, at);
    if (changesFolder(w[start])) markLoops(at.block, 'lastCd', k);
    if (runsHere(w[start])) markLoops(at.block, 'lastSource', k);
    return { k, start, scope: w.scope ?? null, block: at.block, chain: at.chain, or: at.or, link, piped: link === '|' || parts[k + 1]?.ops?.[0] === '|', background: false, loop: at.loop };
  });
  for (const place of places) place.background = inBackground(place.k, parts);
  return places;
}
// "a && b &" runs the whole list in a subshell, so nothing of it is left for what follows. The list ends at the first ; &
// or newline on its own level: a group or a loop in it, up to its ) } or done, belongs to it.
const inBackground = (k, parts) => listAfter(k, parts, ['&'], [';', '\n']);
// cd x || y: when y runs, the folder did not change.
const failedBefore = (k, use, parts) => listAfter(k, parts.slice(0, use + 1), ['||'], [';', '&', '\n']);
// Does one of the operators in `yes` come after part k, on its own level, before one in `no`?
function listAfter(k, parts, yes, no) {
  const at = { depth: 0 };
  for (let n = k + 1; n < parts.length && at.depth >= 0; n++) {
    if (n > k + LIST_SEARCH_MAX) return true;
    for (const op of parts[n].ops ?? []) {
      if (at.depth === 0 && (yes.includes(op) || no.includes(op))) return yes.includes(op);
      at.depth += DEPTH[op] ?? 0;
      if (at.depth < 0) return false;
    }
    at.depth += nesting(parts[n]);
  }
  return false;
}
const DEPTH = { '(': 1, '{': 1, ')': -1, '}': -1 };
// How many blocks the keywords in front of a part open (if, for …) minus how many they close (fi, done …).
function nesting(w) {
  let depth = 0;
  for (let k = 0; k < w.length && !w.quotes?.includes(k); k++) {
    if (OPENS.has(w[k])) depth++;
    else if (CLOSES.has(w[k])) depth--;
    else if (!SWITCHES.has(w[k]) && w[k] !== '!') break;
  }
  return depth;
}
/**
 * @param {import('./shell.js').ShellWords[]} parts
 * @param {string} text the text of the parts
 * @param {{ outer?: ShellState, args?: string[] | null, isLocal?: boolean, movesFolder?: (words: string[], state: ShellState) => boolean }} [options] outer: the state of the text around
 *   this one, for $( … ); args: what the script gets as $1, $2 …; isLocal: the text runs on this machine, so its folders can
 *   be looked at; movesFolder: may this source or eval change the folder?
 * @returns {(k: number) => ShellState} the state at part k; ask for the parts in order
 */
export function shellStates(parts, text, { outer = NO_STATE, args = null, isLocal = false, movesFolder = () => false } = {}) {
  const counts = writeCounts(text), places = placesOf(parts), known = new Map(), folders = [], loops = loopCounts(places);
  const lastOf = (test) => places.reduce((last, p) => (test(parts[p.k][p.start]) ? p.k : last), -1);
  const lastCd = lastOf(changesFolder), lastSource = lastOf(runsHere), hiddenWrite = HIDDEN_WRITE.test(text); // nosemgrep: regex_dos — on one line, literals first
  // shift, set and a function give $1 another meaning.
  const parameters = args && !/\bshift\b|\bset[ \t]+(?:--|[^-\s])|\(\)|\bfunction\b/.test(text) ? args : null; // nosemgrep: regex_dos — literals
  const at = { sure: true, sourced: -1 }, isFolder = isLocal ? folderCheck() : () => false;
  const variable = (name, use) => {
    const found = known.get(name);
    if (hiddenWrite || movesLater(use, lastSource, 'lastSource')) return undefined;
    if (found) return counts.get(name) === 1 && found.k > at.sourced && surelyRan(found, use) ? found.value : undefined;
    return counts.has(name) ? undefined : outer.value(name) ?? (name === 'HOME' ? STEWARD_HOME : undefined);
  };
  const loopValues = (name, use) => {
    const own = loops.found.filter((l) => l.name === name), loop = [...own].reverse().find((l) => l.block && within(use.block, l.block));
    if (!loop) return outer.values?.(name);
    // Another loop with the same variable in this one, or in a function, leaves its own last value.
    const alone = !hiddenWrite && !loops.inBody && own.every((l) => l === loop || !within(l.block, loop.block));
    return alone && counts.get(name) === loops.total.get(name) ? loop.values : undefined;
  };
  /** @returns {ShellState} */
  const stateAt = (use) => ({
    value: (name) => (/^\d+$/.test(name) ? parameter(name, parameters) : variable(name, use)), // nosemgrep: regex_dos — anchored
    values: (name) => loopValues(name, use),
    cwd: movesLater(use, lastCd, 'lastCd') ? null : folderAt(folders, use, outer.cwd, parts),
    guess: folders.length ? folders.at(-1)?.guess : outer.guess,
    oddSplit: known.has('IFS'),
  });
  return (k) => {
    const w = parts[k], { start, link, loop } = places[k];
    at.sure = !link || (link !== '||' && at.sure);
    const place = { ...places[k], sure: at.sure }, state = stateAt(place), words = expandWords(w, state).slice(start);
    if (loop) noteLoop(loop, expandWords(w, state), loops);
    const assigned = assignmentsOf(w, start, state);
    for (const [name, value] of assigned) known.set(name, { ...place, value });
    if (changesFolder(w[start])) folders.push({ ...place, ...folderAfter(words, place, state, counts) });
    else if (runsHere(w[start]) && movesFolder(words, state)) folders.push({ ...place, path: null, guess: null });
    if (changesVariables(words)) at.sourced = place.scope?.body ? Infinity : k; // in a function: it runs whenever that is called
    at.sure &&= isPlain(w, start) && (assigned.length > 0 || surelySucceeds(words, state.cwd, isFolder));
    return state;
  };
}
// $1, $2 … of a script; one that was not given is empty.
const parameter = (name, args) => (args && name !== '0' ? args[Number(name) - 1] ?? '' : undefined);
// Did bash surely run the part `from`, in this shell, when it runs the part `use`? `sure`: it cannot have been skipped.
const surelyRan = (from, use) => !from.piped && from.link !== '||' && (!from.background || from.chain === use.chain) && within(use.scope, from.scope) && within(use.block, from.block)
  && (from.sure || (from.chain === use.chain && from.or === use.or));
// for x in a b: the values count inside the do … done that follows.
function loopCounts(places) {
  const total = new Map(), all = places.filter((p) => p.loop);
  for (const { loop } of all) total.set(loop.name, (total.get(loop.name) ?? 0) + 1);
  return { total, found: [], inBody: all.some((p) => p.scope?.body) };
}
function noteLoop(loop, words, { found }) {
  const values = words.slice(loop.list);
  if (values.length && values.length <= LOOP_VALUES_MAX && !values.some((x) => /[$`]/.test(x))) loop.values = values;
  found.push(loop); // nosemgrep: regex_dos — one character
}
function folderCheck() {
  const known = new Map();
  return (dir) => {
    if (!known.has(dir)) try { known.set(dir, statSync(dir).isDirectory()); } catch { known.set(dir, false); /* not there: cd fails */ }
    return known.get(dir);
  };
}
// Nothing in the part can fail besides the command itself: no $( … ), no redirection, no keyword in front.
const isPlain = (w, start) => !w.commands && !w.redirects && start === 0;
// Where a cd, pushd or popd leads, and where it most likely does.
/** @param {string[]} words @param {Place} place @param {ShellState} state @param {Map<string, number>} counts */
function folderAfter([c = '', ...a], place, { cwd, guess }, counts) {
  if (c === 'popd') return { path: null, guess: null };
  return { path: findsElsewhere(a, counts) ? null : folderOf(a, inLoop(place) ? null : cwd), guess: folderOf(a, cwd ?? guess) };
}
// CDPATH sends `cd sub` to another folder, HOME does so with `cd` and `cd ~`.
const findsElsewhere = (a, counts) => {
  const to = a.find((x) => !x.startsWith('-')) ?? '~';
  return (counts.has('HOME') && to.startsWith('~')) || (counts.has('CDPATH') && !/^(?:[/~]|\.\.?(?:\/|$))/.test(to)); // nosemgrep: regex_dos — anchored
};
// cd sub in a loop goes one deeper each time.
function inLoop(place) { for (let b = place.block; b; b = b.parent) if (b.loop) return true; return false; }
// In a loop, or a function that is called later, a cd or a sourced file further on in the text has effect here too.
/** @param {Place} use @param {number} last the last such part in the text @param {'lastCd' | 'lastSource'} kind */
function movesLater(use, last, kind) {
  if (last < use.k) return false;
  for (let b = use.block; b; b = b.parent) if (b.loop && (b[kind] ?? -1) > use.k) return true;
  return Boolean(use.scope?.body);
}
// Does this command run text that may change the variables of the shell it runs in?
/** @param {string[]} words */
const changesVariables = ([c = '', ...a]) => c === 'source' || c === '.' || (c === 'eval' && a.some((x) => /[$`]/.test(x)));
// Commands that cannot fail, so that what follows "&&" does run: cd /opt/x && H=pve.
/** @param {string[]} words @param {string | null | undefined} cwd @param {(dir: string) => boolean} isFolder */
function surelySucceeds([c = '', ...a], cwd, isFolder) {
  if (/^(?:echo|printf|true|:|export|set|umask)$/.test(c)) return true; // nosemgrep: regex_dos — anchored literals
  const to = c === 'cd' ? folderOf(a, cwd) : null;
  return to !== null && isFolder(to);
}
// NAME=value words when the part holds nothing else (export, local, declare … in front of them).
function assignmentsOf(w, start, state) {
  let k = start;
  if (w.array) return []; // $x is then the first of the values
  if (DECLARES.has(w[k])) { k++; while (DECLARE_FLAGS.test(w[k] ?? '')) k++; }
  const found = [], live = new Set(w.expands), literal = new Set(w.literals);
  for (; k < w.length; k++) {
    const m = ASSIGNMENT.exec(w[k]); // nosemgrep: regex_dos — anchored, on one shell word
    if (!m) return [];
    // A value that holds a "$" that is only text must never be filled in later: it stays unknown.
    found.push([m[1], live.has(k) && !literal.has(k) ? fillVars(m[2], state) : m[2]]);
  }
  return found;
}
// The folder at this place: the last cd that has an effect here. A cd in a closed ( … ) has none; one that may not have run
// leaves the folder unknown.
function folderAt(folders, use, outer, parts) {
  for (let n = folders.length - 1, tries = 0; n >= 0; n--) {
    if (++tries > CD_SEARCH_MAX) return null;
    const cd = folders[n];
    if (inClosedSubshell(cd.scope, use.scope) || cd.piped) continue;
    return surelyRan(cd, use) && !failedBefore(cd.k, use.k, parts) ? cd.path : null;
  }
  return outer;
}
function inClosedSubshell(from, use) {
  for (let at = from; at; at = at.parent) if (at.kind === '(' && !within(use, at)) return true;
  return false;
}
function folderOf(args, cwd) {
  const to = args.filter((x) => !/^-[LPe@]+$|^--$/.test(x))[0] ?? STEWARD_HOME; // nosemgrep: regex_dos — anchored, on one shell word
  if (to === '-' || /[$`*?[{]/.test(to)) return null; // nosemgrep: regex_dos — one character class
  return resolvePath(to, cwd);
}
// An absolute path for a word, or null when the folder it is relative to is not certain, or it is longer than a path can be.
const PATH_MAX = 4096;
export function resolvePath(word, cwd) {
  const p = word.replace(/^~(?=\/|$)/, STEWARD_HOME);
  if (cwd === null && !path.isAbsolute(p)) return null;
  const full = path.resolve(cwd ?? WORKDIR, p);
  return full.length > PATH_MAX ? null : full;
}
