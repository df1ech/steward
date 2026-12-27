// Reading the wait loops in a shell command for the wait watchdog (#221, lib/workplan/wait-watch.js): which until/while/for
// loops does the shell itself run, what does each one wait for, and which sleep does it use. Pure text, nothing is run.
// Only a condition that can be judged from outside gets a target: "kill -0 <pid>" / "[ -e /proc/<pid> ]" and
// "[ -e <absolute file> ]" / "test -f <file>" (also negated). A variable, a glob, a relative path or a compound condition
// has no target: such a loop is never called finished. Text in quotes, in a heredoc or in a comment is not run by this
// shell: a loop in the argument of ssh, run-on or pct exec waits on another machine, one for bash -c is a process of its own.
import { lineEnd } from '../target/text-programs.js';

const LOOP_WORD = /\b(until|while|for|select|done|wacht-tot)\b/g;
const AT_COMMAND = /(?:^|[;&|(){}\n!]|\b(?:do|then|else|elif|if|time))\s*$/;
const HEREDOC = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/;
const CONDITION = /^(!\s*)?(?:kill\s+-0\s+(\d+)|(?:\[\[?\s+|test\s+)(!\s*)?-([efsd])\s+(["']?)([^\s"';&|]+)\5(?:\s+\]\]?)?)((?:\s*(?:\d?>>?|&>)\s*\S+)*)\s*;?\s*$/;
const DO = /[;\n]\s{0,200}do\b/g;
const SCRIPT_MAX = 64_000; // a longer command is read up to here
const NOT_LITERAL = /[$`*?[\]{}~\\]/;

// The quoted (") or plain word that starts at i → { value, end }: '…', "…" and \x glued together, like the shell does.
function shellWord(text, i) {
  let value = '';
  while (i < text.length && !/[\s;&|<>()]/.test(text[i])) {
    const c = text[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== c; j++) { if (c === '"' && text[j] === '\\' && /["\\$`]/.test(text[j + 1] || '')) j++; value += text[j]; }
      i = j + 1;
    } else if (c === '\\') { value += text[i + 1] ?? ''; i += 2; } else { value += c; i++; }
  }
  return { value, end: i };
}

// The script a shell process runs: the text after -c. The Claude CLI wraps a command as "… && eval '<command>' …"; then
// the command itself. '' for a shell that runs a script file (its text is not in the arguments).
export function scriptOf(argv) {
  const c = argv.findIndex((a, i) => i > 0 && /^-[a-z]*c$/.test(a));
  const text = c < 0 ? '' : argv.slice(c + 1).find((a) => !/^[-+]/.test(a)) || '';
  const wrapped = /(?:^|[;&\s\\])eval\s+(?=')/.exec(text);
  return wrapped ? shellWord(text, wrapped.index + wrapped[0].length).value : text;
}

// Index after the heredoc bodies that start on the line that ends at `eol`.
function skipHeredocs(text, eol, pending) {
  let at = eol + 1;
  for (const { word, tabs } of pending) {
    while (at < text.length) {
      let end = text.indexOf('\n', at);
      if (end < 0) end = text.length;
      const line = text.slice(at, end);
      at = end + 1;
      if ((tabs ? line.replace(/^\t+/, '') : line) === word) break;
    }
  }
  return Math.min(at, text.length);
}
// The pieces of a script the shell does not run itself: → the index after the piece that starts at i, or i when none does.
const closing = (text, i) => { const c = text[i]; let j = i + 1; while (j < text.length && text[j] !== c) j += c === '"' && text[j] === '\\' ? 2 : 1; return j + 1; };
function skipPiece(text, i, pending) {
  const c = text[i];
  if (c === '\\') return i + 2;
  if (c === "'" || c === '"') return closing(text, i);
  if (c === '#') return i === 0 || /[\s;&|()]/.test(text[i - 1]) ? lineEnd(text, i) : i;
  if (c !== '<' || text[i + 1] !== '<') return i;
  if (text[i + 2] === '<') return i + 3; // <<<
  const m = HEREDOC.exec(text.slice(i, i + 200));
  if (m) pending.push({ word: m[2] ?? m[3] ?? m[4], tabs: m[1] === '-' }); // its body starts on the next line
  return i + (m ? m[0].length : 2);
}
// The text with quotes, comments and heredoc bodies blanked to spaces; same length, so an index fits both texts.
function ownCode(text) {
  let out = '', pending = [];
  while (out.length < text.length) {
    const i = out.length;
    let to = skipPiece(text, i, pending);
    if (to > i) { out += ' '.repeat(Math.min(to, text.length) - i); continue; }
    out += text[i];
    if (text[i] !== '\n' || !pending.length) continue;
    to = skipHeredocs(text, i, pending); pending = [];
    if (to > i + 1) out += `${' '.repeat(to - i - 2)}\n`; // the line break after the last body line stays
  }
  return out;
}

/** @typedef {{ pid?: number, file?: string, wantExists?: boolean, filled?: boolean }} Target */
// What the loop waits for → { pid } (until it ends) | { file, wantExists } | null (cannot be judged).
/** @param {string} condition @param {boolean} untilLoop @returns {Target | null} */
function targetOf(condition, untilLoop) {
  const m = CONDITION.exec(condition.trim());
  if (!m) return null;
  const untilTrue = untilLoop !== (!!m[1] !== !!m[3]); // the loop ends when the test becomes true
  const pid = m[2] || /^\/proc\/(\d+)\/?$/.exec(m[6] || '')?.[1];
  if (pid) return untilTrue ? null : { pid: Number(pid) };
  if (!m[6].startsWith('/') || NOT_LITERAL.test(m[6])) return null;
  return { file: m[6], wantExists: untilTrue, ...(m[4] === 's' ? { filled: true } : {}) };
}

// The arguments of a "wacht-tot <seconds> <command…>" call from `at` on, as one command text.
function helperCommand(text, at) {
  const words = [];
  let i = at;
  for (;;) {
    while (text[i] === ' ' || text[i] === '\t') i++;
    if (i >= text.length || /[\n;&|)]/.test(text[i])) break;
    if (/[<>]/.test(text[i])) { i++; continue; }
    const w = shellWord(text, i);
    if (w.end === i) break;
    words.push(w.value); i = w.end;
  }
  return /^\d+$/.test(words[0] || '') ? words.slice(1).join(' ') : '';
}

// Every loop this shell text runs itself, in order: { target | null, body, helper }. helper = a wacht-tot call.
export function waitLoops(text) {
  text = String(text || '').slice(0, SCRIPT_MAX);
  const code = ownCode(text), loops = [], open = [];
  for (const m of code.matchAll(LOOP_WORD)) {
    if (!AT_COMMAND.test(code.slice(Math.max(0, m.index - 40), m.index))) continue;
    const after = m.index + m[0].length;
    if (m[1] === 'done') { const l = open.pop(); if (l) l.body = text.slice(l.from, m.index); continue; }
    if (m[1] === 'wacht-tot') { loops.push({ target: targetOf(helperCommand(text, after), true), body: '', helper: true }); continue; }
    DO.lastIndex = after;
    const at = DO.exec(code);
    const condition = at ? text.slice(after, at.index) : '';
    const loop = { target: m[1] === 'until' || m[1] === 'while' ? targetOf(condition, m[1] === 'until') : null, from: after, body: text.slice(after), helper: false };
    loops.push(loop); open.push(loop);
  }
  return loops.map(({ target, body, helper }) => ({ target, body, helper }));
}
/** What a wacht-tot process waits for: its arguments after the seconds are the command. @param {string[]} argv */
export function helperLoop(argv) {
  const at = argv.findIndex((a) => /(?:^|\/)wacht-tot$/.test(a));
  return { target: at < 0 ? null : targetOf(argv.slice(at + 2).join(' '), true), body: '', helper: true };
}
// The targets that can be judged (tests, evidence).
export const pollTargets = (text) => waitLoops(text).map((l) => l.target).filter(Boolean);
