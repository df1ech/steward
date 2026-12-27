// The words before the real command: FOO=1, sudo -u x, timeout 10, nohup, if, !, leading redirections.
import { baseName } from './shell.js';
import { hasOption, optionsAt } from './options.js';

// Per word the options it takes (lib/target/options.js); `words`: how many other words come before the command, `number`:
// how such a word looks when it may be left out; `none`: the options with which there is no command at all.
/** @typedef {import('./options.js').OptionSpec & { words?: number, number?: RegExp, none?: string[] }} PrefixSpec */
/** @type {PrefixSpec} */
const PLAIN = { flags: '' };
const GNU = ['help', 'version'];
/** @type {Record<string, PrefixSpec>} */
const PREFIX = {
  ...Object.fromEntries(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'builtin', 'coproc', 'nohup', 'catchsegv'].map((w) => [w, PLAIN])),
  exec: { value: 'a', flags: 'cl' },
  command: { flags: 'pvV', none: ['v', 'V'] },
  time: { value: 'fo', flags: 'apqvV', long: ['format', 'output'], longFlags: ['append', 'portability', 'quiet', 'verbose', ...GNU], abbreviated: true },
  env: { value: 'aCSu', flags: 'i0v', long: ['argv0', 'chdir', 'split-string', 'unset'], abbreviated: true,
    longFlags: ['ignore-environment', 'null', 'debug', 'block-signal', 'default-signal', 'ignore-signal', 'list-signal-handling', ...GNU] },
  sudo: { value: 'aCcDghpRrTtUu', flags: 'ABbEeHiKklNnPSsVv', none: ['l', 'list', 'v', 'validate', 'V', 'K', 'e', 'edit'], abbreviated: true,
    long: ['auth-type', 'close-from', 'login-class', 'chdir', 'group', 'host', 'prompt', 'chroot', 'role', 'command-timeout', 'type', 'other-user', 'user'],
    longFlags: ['askpass', 'background', 'bell', 'edit', 'preserve-env', 'set-home', 'help', 'login', 'remove-timestamp', 'reset-timestamp', 'list', 'non-interactive', 'no-update', 'preserve-groups',
      'stdin', 'shell', 'version', 'validate'] },
  doas: { value: 'aCu', flags: 'Lns' },
  pkexec: { flags: '', long: ['user'], longFlags: ['disable-internal-agent', 'keep-cwd', ...GNU] },
  nice: { value: 'n', flags: '0123456789', long: ['adjustment'], longFlags: GNU, abbreviated: true, number: /^\d+$/ },
  ionice: { value: 'cnpPu', flags: 't', none: ['p', 'pid', 'P', 'pgid', 'u', 'uid'], long: ['class', 'classdata', 'pid', 'pgid', 'uid'], longFlags: ['ignore', ...GNU], abbreviated: true },
  timeout: { value: 'ks', flags: 'fpv', long: ['kill-after', 'signal'], longFlags: ['foreground', 'preserve-status', 'verbose', ...GNU], abbreviated: true, words: 1 },
  stdbuf: { value: 'ioe', flags: '', long: ['input', 'output', 'error'], longFlags: GNU, abbreviated: true },
  setsid: { flags: 'cfwhV', longFlags: ['ctty', 'fork', 'wait', ...GNU], abbreviated: true },
  chrt: { value: 'TPD', flags: 'abdfimoprRvhV', none: ['p', 'pid', 'm', 'max'], number: /^\d+$/, abbreviated: true, long: ['sched-runtime', 'sched-period', 'sched-deadline'],
    longFlags: ['batch', 'deadline', 'ext', 'fifo', 'idle', 'other', 'rr', 'reset-on-fork', 'all-tasks', 'max', 'pid', 'verbose', ...GNU] },
  taskset: { flags: 'acphV', none: ['p', 'pid'], longFlags: ['all-tasks', 'pid', 'cpu-list', ...GNU], abbreviated: true, words: 1 },
  unbuffer: { flags: 'p' },
  caffeinate: { value: 'tw', flags: 'dimsu' },
  xargs: { value: 'adEILnPs', glued: 'eil', flags: '0oprtx', abbreviated: true, long: ['arg-file', 'delimiter', 'max-args', 'max-procs', 'max-chars', 'process-slot-var'],
    longFlags: ['eof', 'max-lines', 'replace', 'null', 'open-tty', 'interactive', 'no-run-if-empty', 'show-limits', 'verbose', 'exit', ...GNU] },
};
const PREFIXES_MAX = 30; // env env env …: nobody writes that, so the command counts as not found
const REDIRECTION = /^(\d*|&)[<>]+[&|]?/;

// → at: the index of the command in w, w.length when there is none (also for `command -v x`, which only looks it up);
// prefixes: the prefix words with their options; assignments: the FOO=1 words; unknown: an option that is not in the
// table, so the command may be another word than it seems.
/**
 * @typedef {import('./options.js').ParsedOptions & { name: string }} Prefix
 * @param {string[]} w
 * @returns {{ at: number, prefixes: Prefix[], assignments: string[], unknown: boolean }}
 */
export function readPrefixes(w) {
  /** @type {{ at: number, prefixes: Prefix[], assignments: string[], unknown: boolean }} */
  const found = { at: 0, prefixes: [], assignments: [], unknown: false };
  let k = 0;
  while (k < w.length) {
    const name = baseName(w[k]), redirection = REDIRECTION.exec(w[k]); // nosemgrep: regex_dos — anchored, on one shell word
    if (/^\w+\+?=/.test(w[k])) found.assignments.push(w[k++]); // nosemgrep: regex_dos — anchored, on one shell word
    else if (redirection) k += redirection[0] === w[k] ? 2 : 1;
    else if (!Object.hasOwn(PREFIX, name)) break;
    else if (found.prefixes.length === PREFIXES_MAX) { found.unknown = true; break; }
    else k = readPrefix(w, k + 1, name, found);
  }
  found.at = Math.min(k, w.length);
  return found;
}
function readPrefix(w, k, name, found) {
  const spec = PREFIX[name], start = k;
  while (name === 'env' && w[k] === '-') k++; // the same as -i
  const read = { name, ...optionsAt(w, k, spec) };
  found.prefixes.push(read);
  found.unknown ||= read.unknown;
  if (spec.none && hasOption(read, ...spec.none)) return w.length;
  k = read.next;
  if (spec.words) k += spec.words;
  else if (spec.number?.test(w[k] ?? '')) k++; // nosemgrep: regex_dos — anchored, on one shell word
  return Math.max(k, start);
}
// → only the index of the command.
export const skipPrefixes = (w) => readPrefixes(w).at;
