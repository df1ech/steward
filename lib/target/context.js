// What the parts of the target analysis share: the work budget, what counts as work on this machine, and the way back into
// the analysis for a command inside a command. lib/target/analysis.js puts its own two functions in acc.run, so that the
// files it is made of can call them without importing it.
import { unsure } from './labels.js';
import { L } from './label-words.js';
import { parse } from './shell.js';
import { NO_STATE } from './variables.js';

const MAX_DEPTH = 8; // nesting of ssh in ssh in bash -c …
export const DEEPEST = MAX_DEPTH - 1; // one level below this is still read
export const NAME_MAX = 40;
export const VIA_MAX = 30;
// How much text one command may make us read, in characters. Launchers inside launchers and repeated heredocs multiply
// the work, and all of it runs on the event loop. A word, a part and a script looked up on disk count as this many.
const WORK_MAX = 2_000_000;
export const WORD_WORK = 25;
export const PART_WORK = 150;
export const TEXT_WORK = 2;
export const SCRIPT_WORK = 1000;
// Count this much work; true when the command went too deep or used up its budget: then the target is uncertain.
export function tooMuch(acc, d, work) {
  acc.work = (acc.work ?? 0) + work;
  if (d <= MAX_DEPTH && acc.work <= WORK_MAX) return false;
  if (!acc.tooMuch) unsure(acc, 'text', L.deep);
  acc.tooMuch = true;
  return true;
}
// Something happens on this machine: not while the commands run on another one, or in a script only root can change (what
// such a script does was decided by the administrator who installed it).
export function worksHere(acc) { if (!acc.remote && !acc.trusted) acc.local = true; }
// Something runs that cannot be seen here. In a script only root can change, that is no reason to doubt where it goes.
export function doubt(acc, value) { if (!acc.trusted) unsure(acc, 'text', value); }

// Only what runs here can change Steward's own state (lib/target/own-state.js), and a script only root can change may: the
// administrator installed it for that.
export const watchesState = (acc) => !acc.ownState && !acc.remote && !acc.trusted;
export function changesState(acc) { acc.ownState = true; }

// A whole command text, and one command as a list of words; see lib/target/analysis.js.
export const analysis = (text, acc, d, options) => acc.run.analysis(text, acc, d, options);
export const part = (words, state, acc, d, options) => acc.run.part(words, state, acc, d, options);

// Run fn with acc marked as "on another machine": there only real targets count, not local files.
export function inRemote(acc, fn) {
  acc.remote++;
  try { fn(); } finally { acc.remote--; }
}

// Where a text without a state of its own starts: a script, bash -c '…' and a heredoc for a shell run in the folder of the
// command that starts them. Nothing is known about the folder on another machine.
export const startState = ({ remote, folder }) => (remote || !folder ? NO_STATE : { ...NO_STATE, cwd: folder.cwd, guess: folder.guess });
// Run fn for a shell of its own ($( … )): what it exports is gone when it ends.
export function inOwnShell(acc, fn) {
  const outer = acc.environment;
  try { fn(); } finally { acc.environment = outer; }
}

export const hasVariable = (x) => /[$`]/.test(x);
// The first command of a command text, or null if there is none.
export const firstCommand = (text) => { const inside = parse(text); return inside.length ? inside[0] : null; };
