// The standard input of a command: which text a shell or an interpreter reads there, from a file, a pipe or a heredoc.
import { hostTarget } from './labels.js';
import { L, F } from './label-words.js';
import { analysis, doubt, hasVariable, worksHere } from './context.js';
import { scriptText } from './files.js';

const PIPE_MAX = 20;
// What a command gets on its standard input. text(): the text, null when it is not known here; doc: the heredoc it comes from.
/** @typedef {{ text: () => string | null, doc?: { used?: boolean, quoted: boolean, content: string } }} Input */
/** @type {Input} */
export const UNKNOWN_INPUT = { text: () => null };
// A shell or interpreter that reads its commands from the standard input: these are analysed where they run. No input at all
// (undefined) means that there is nothing to run.
export function readInput(acc, run) {
  const input = acc.stdin;
  if (!input) return;
  const text = input.text();
  if (text === null) { doubt(acc, L.stdin); return; }
  if (input.doc) input.doc.used = true;
  withInput(acc, UNKNOWN_INPUT, () => run(text));
}
export const commandsFromInput = (acc, d) => readInput(acc, (text) => analysis(text, acc, d + 1));
export function withInput(acc, input, fn) {
  const outer = acc.stdin;
  acc.stdin = input;
  try { fn(); } finally { acc.stdin = outer; }
}
// The input a part names itself (<file, <<<text, a heredoc), or undefined.
export function ownInput(redirections, state, acc) {
  const last = [...redirections].reverse().find(({ op, fd }) => op.startsWith('<') && op !== '<>' && (fd === '' || fd === '0'));
  if (!last) return undefined;
  const target = last.to;
  if (last.op === '<<' || last.op === '<<-') { const doc = acc.docs?.get(target); return doc ? { text: () => doc.content, doc } : UNKNOWN_INPUT; }
  if (last.op === '<<<') return { text: () => (hasVariable(target) ? null : target) };
  if (target === '/dev/null') return { text: () => '' };
  return last.op === '<' ? { text: fromHere(acc, () => scriptText(target, state, acc)) } : UNKNOWN_INPUT;
}
// A file or pipe is opened where the command line is, also when a shell on another machine reads it.
export function fromHere(acc, read) {
  const { remote } = acc;
  return () => {
    const now = acc.remote;
    if (acc.pipes > PIPE_MAX) return null; // cat | cat | cat …
    acc.remote = remote;
    acc.pipes++;
    try { return read(); } finally { acc.remote = now; acc.pipes--; }
  };
}

// A function or alias can give echo and cat another meaning; then their output is not certain.
export const REDEFINES = /\b(?:echo|printf|cat|tee)[ \t]*\([ \t]*\)|\bfunction[ \t]+(?:echo|printf|cat|tee)\b|(?:^|[\n;&|({]|\b(?:then|do|else|builtin|command)[ \t])[ \t]*(?:alias|enable|hash)[ \t]/;
// The text a finished part writes to its output when that is certain: echo and printf of fixed text, cat of files or of its
// own input. A shell behind the pipe then runs exactly that.
export function outputOf({ c, a, input }, state, acc) {
  if (a.some(hasVariable)) return null;
  if (c === 'echo' || c === 'printf') return printedText(c, a);
  if (c !== 'cat' && c !== 'tee') return null;
  const files = c === 'cat' ? a.filter((x) => x !== '-') : [];
  if (files.some((x) => x.startsWith('-'))) return null;
  if (!files.length) return input ? input.text() : null;
  const texts = files.map((f) => scriptText(f, state, acc));
  return texts.includes(null) ? null : texts.join('');
}
function printedText(c, a) {
  const words = a[0] === '-n' && c === 'echo' ? a.slice(1) : a;
  if (words.some((x) => x.includes('\\')) && !(c === 'printf' && words.length === 1)) return null;
  if (c === 'echo') return /^-[neE]+$/.test(words[0] ?? '') ? null : words.join(' '); // nosemgrep: regex_dos — anchored, on one shell word
  if (words.length === 1) return /%|\\(?!n)/.test(words[0]) ? null : words[0].replace(/\\n/g, '\n'); // nosemgrep: regex_dos — two characters
  return null;
}

// awk, sed, sqlite3 …: their own language can run commands.
export function runProgramText({ commands, hidden, writes, hosts = [] }, acc, d, c = '') {
  for (const text of commands) analysis(text, acc, d + 1);
  for (const h of hosts) hostTarget(h, acc, c);
  if (hidden) doubt(acc, F.commandIn(c));
  if (writes || commands.length) worksHere(acc);
}
