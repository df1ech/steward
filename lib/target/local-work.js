// Does a command do something on this machine besides reading? A command that goes to another machine gets that machine as
// its target; when it also changes something here (`ssh pve true; rm x`, `ssh pve cat x > y`), this machine belongs in the
// target too, or a rule for the other machine would free it. What is not known here counts as doing something.
import { baseName, pickWords } from './shell.js';
import { skipPrefixes } from './prefixes.js';
import { readOptions } from './options.js';
import { partReads, trustedProgram } from './reads.js';
import { isTextProgram, programText } from './text-programs.js';

// Shell words that change nothing outside the shell itself, and programs without an option that writes.
const HARMLESS = new Set(['for', 'select', 'case', 'in', 'esac', 'fi', 'done', 'function', '}', ':', 'true', 'false', 'break', 'continue', 'return', 'exit', 'wait', 'shift', 'cd', 'pushd', 'popd', 'dirs',
  'set', 'shopt', 'export', 'local', 'declare', 'typeset', 'readonly', 'unset', 'read', 'getopts', 'let', '((', '[', '[[', 'test', 'times', 'umask', 'ulimit', 'jobs', 'sleep', 'echo', 'printf',
  'mapfile', 'readarray', 'trap', 'eval', 'alias', 'seq', 'comm', 'cmp', 'tac', 'rev', 'nl', 'fold', 'fmt', 'paste', 'join', 'expand', 'expr', 'bc', 'od', 'base64', 'base32', 'cksum', 'sha1sum',
  'sha512sum', 'fgrep', 'printenv', 'locale', 'arch', 'getconf', 'groups', 'tty', 'numfmt', 'ncal', 'cal', 'yes', 'strings', 'hexdump', 'zcat', 'bzcat', 'xzcat', 'lsof', 'vmstat', 'iostat',
  'command', 'builtin']);
// Variables that decide which program or library runs: setting one makes every later name another program.
const CHOOSES_PROGRAM = /^(?:PATH|LD_\w+|BASH_ENV|ENV|BASH_FUNC\w*|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|PYTHON(?:PATH|HOME|STARTUP)|NODE_(?:OPTIONS|PATH)|PERL5(?:LIB|OPT)|RUBY(?:LIB|OPT)|GCONV_PATH|HOME|GIT_\w+|\w*(?:PAGER|EDITOR|ASKPASS)|LESSOPEN)\+?=/;
const NO_FILE = /^(?:\/dev\/(?:null|stdin|stdout|stderr|tty|fd\/\d+|tcp\/.*|udp\/.*)|\d+-?|-)$/;

// Programs that only print, unless an option or a second file name makes them write a file (#751).
const ZSTDCAT_PLAIN = /^(?:-[dcfqv]+|--(?:decompress|uncompress|stdout|force|quiet|verbose|no-progress|long(?:=\d+)?|memory=\w+))$/;
/** @type {Record<string, (a: string[]) => boolean>} */
const PRINTS = {
  xxd: (a) => { const { options, words } = readOptions(a, { value: 'cglnos', permute: true }); return words.length <= 1 && !options.some(({ name }) => name === 'r' || name.startsWith('r')); },
  zstdcat: (a) => a.every((x) => !x.startsWith('-') || ZSTDCAT_PLAIN.test(x)),
};
export const onlyPrints = (c, a) => Object.hasOwn(PRINTS, c) && PRINTS[c](a);

export const choosesProgram = (assignment) => CHOOSES_PROGRAM.test(assignment);
/** @param {{ op: string }} redirection @param {string} target where it goes, filled in */
export const writesFile = ({ op }, target) => op.includes('>') && !NO_FILE.test(target);

// Does this part only read, or change nothing but the shell it runs in? Its redirections are judged with writesFile().
/** @param {import('./shell.js').ShellWords} w the words as they stand in the text, without redirections */
export function harmless(w) {
  const at = skipPrefixes(w), c = baseName(w[at] ?? ''), rest = w.slice(at + 1);
  if (w.some((x) => choosesProgram(x))) return false;
  if (!c) return true; // only assignments or a keyword
  if (!trustedProgram(w[at])) return false; // /tmp/x/true
  if (c === 'mapfile' || c === 'readarray') return !rest.some((x) => x.startsWith('-C'));
  if (HARMLESS.has(c) || onlyPrints(c, rest)) return true;
  if (isTextProgram(c)) return /awk$|^sed$/.test(c) && harmlessProgram(programText(c, rest, () => null));
  return partReads(pickWords(w, w.map((_, i) => i).slice(at)));
}
const harmlessProgram = ({ commands, hidden, writes }) => !commands.length && !hidden && !writes;
