// Shell text parsing for the target analysis: words and parts, quotes, prefixes, heredocs, ssh options.
import { randomUUID } from 'node:crypto';
import { SPEC, readOptions } from './options.js';
import { NOT_FOLLOWED, afterContinuation, closeArithmetic, closeMark, closeOf, heredocsIn, mayHaveHeredoc, tickCommands } from './shell-scan.js';

export const INTERPRETER = /^(python[\d.]*|perl|ruby|node|nodejs|php|deno|bun|osascript)$/;
export const SHELL = /^(ba|z|da|k|fi|c|tc)?sh$/;
export const baseName = (p) => p.replace(/^.*\//, '');

const CONTROL = /(?![\t\n])\p{Cc}/u;
const LOOKS_BLANK = /[^\S \t\n]/; // a blank to the reader, an ordinary character to bash
// Words after which bash still reads "{" as the start of a group.
const BEFORE_GROUP = /^(then|do|else|elif|if|while|until|!|time|-p)$/;
const GLUED_TO_REDIRECTION = /^(?:\d+|&|\d*<<?|(?:\d*|&)>)$/; // the text before < or > in 2>f, &>f, >>f, <<<x, <>f
// A "$" before one of these is just a dollar sign: grep x$ f, grep "x$" f.
const PLAIN_DOLLAR = { bare: ' \t\n|&;)', quoted: '" \t\n|&;)/\\.,:%=+~^]}<>\'' };
const BRACED_NAME = /\{\w{1,200}\}/y;
const GROUPS_MAX = 100; // "((" that turns out to be no arithmetic: each look at one can run to the end of the text
const ANSI_CHAR = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
const ANSI_CODE = /\\(?:([0-7]{1,3})|x(?:([\da-fA-F]{1,2})|\{([\da-fA-F]+)\}?)|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|c([\s\S]))/y;

// Shell parsing that follows bash: parts between | || && ; & ( ) newline and the group brackets { }, words without
// quotes. Only blank and tab separate words; a redirection is a word of its own (">f", "2>&1", or ">" with the file as
// the next word); an expansion stays one piece of its word ($( … ), ${ … }, ` … `: part() parses the commands in it).
// What bash still does with the words afterwards is not followed, so the result says when that matters:
//   open     'quote' or 'expansion' does not close, or 'unknown': an expansion with a form that is not followed here;
//            do not trust the parts
//   odd      bash does not run the words as they stand here ($( … ), $'…', braces, a function, look-alike blanks)
//   comment  a comment was left out
// and per part:
//   expands   the positions of the words with a plain variable or parameter in them ($x, ${x}, "$1", $?), which can become
//             any other text, or no word or several words, but never a command of its own
//   bare      the ones of these outside quotes: bash splits their value into words
//   literals  the positions of the words with a "$" that is only text ('$x', \$x)
//   globs     the positions of the words with * ? or [ outside quotes, which bash replaces by file names
//   commands  the texts of the $( … ) and ` … ` in its words, which bash runs first
//   quotes    the positions of the words with a quote or a backslash in them: 'if' is no keyword
//   braces    the positions of the words with { or } outside quotes: {a,b} becomes two words
//   redirects the positions of the words that are a redirection, or start one (">" with the file as the next word)
//   pattern   true for words bash does not run: the pattern of a case branch, the values of an array
//   array     true for the part that ends in the name of an array (x=( … ))
//   ops       what stands between it and the part before it: | || && ; & newline, the brackets ( ) { } and
//             )) for the end of a case pattern
//   scope     the innermost group it is in, null outside every group
// Heredoc content is not followed (see splitHeredocs); bashReads() therefore refuses << up front.
/**
 * The parts of a command line, each a list of words.
 * @typedef {{ kind: '(' | '{', array: boolean, body: boolean, depth: number, parent: ShellScope | null }} ShellScope body: in a function
 * @typedef {string[] & { expands?: number[], bare?: number[], literals?: number[], globs?: number[], quotes?: number[], braces?: number[], redirects?: number[], commands?: string[], pattern?: boolean, array?: boolean, ops?: string[], scope?: ShellScope | null }} ShellWords
 * @typedef {ShellWords[] & { open?: false | 'quote' | 'expansion' | 'unknown', odd?: boolean, comment?: boolean }} ParsedCommand
 */
/** @param {string} cmd @returns {ParsedCommand} */
export function parse(cmd) {
  /** @type {ParsedCommand} */
  const parts = [];
  parts.open = false;
  parts.odd = CONTROL.test(cmd); // nosemgrep: regex_dos — one character
  parts.comment = false;
  // cases: how many case … esac are open in this group, outerCases: the same for the groups around it;
  // w: the word so far; quoted: a piece of it was quoted or escaped; op: it ends in a redirection operator;
  // q: the quote we are in; cut: a NUL ended this $'…' early; groups: see GROUPS_MAX.
  /** @type {{ words: ShellWords } & Record<string, any>} */
  const s = { cmd, parts, words: [], ...emptyMarks(), ops: [], scope: null, cases: 0, outerCases: [], test: false, w: null, quoted: false, op: false, q: null, cut: false, groups: 0 };
  for (let i = 0; i < cmd.length; i++) i = s.q ? inQuote(s, i) : outsideQuote(s, i);
  if (s.q !== null && s.parts.open !== 'unknown') parts.open = 'quote';
  endPart(s);
  return parts;
}
// The properties of a part that are lists, see above; left out when they stay empty.
const emptyMarks = () => ({ expands: [], bare: [], literals: [], globs: [], quotes: [], braces: [], redirects: [], commands: [] });
const MARKS = Object.keys(emptyMarks());
function add(s, text) { s.w = (s.w ?? '') + text; s.op = false; }
function addVariable(s, text) {
  s.expands.push(s.words.length);
  if (!s.q) s.bare.push(s.words.length);
  add(s, text);
}
function addText(s, c) {
  if (c === '$') s.literals.push(s.words.length);
  add(s, c);
}
function openGroup(s, kind, array = false) {
  const body = Boolean(s.scope?.body) || (kind === '{' && (s.ops.slice(-3).join('') === '(){' || s.parts.at(-1)?.[0] === 'function'));
  s.scope = { kind, array, body, depth: (s.scope?.depth ?? 0) + 1, parent: s.scope };
  s.outerCases.push(s.cases);
  s.cases = 0;
}
function closeGroup(s, kind) {
  if (s.scope?.kind !== kind) return;
  s.scope = s.scope.parent;
  s.cases = s.outerCases.pop();
}
function openQuote(s, q) { s.w ??= ''; s.q = q; s.quoted = true; s.op = false; s.cut = false; }
function groupStartsAfter(words) {
  return words.every((x) => BEFORE_GROUP.test(x)) || (words[0] === 'function' && words.length === 2) || (words[0] === 'coproc' && words.length <= 2); // nosemgrep: regex_dos — anchored literals
}
function endWord(s) {
  const { w, quoted } = s;
  s.w = null; s.quoted = false; s.op = false;
  if (w === null) return;
  if (quoted) s.quotes.push(s.words.length);
  if (quoted || (w !== '{' && w !== '}') || !groupStartsAfter(s.words)) {
    if (!quoted && w === '[[' && groupStartsAfter(s.words)) s.test = true;
    if (!quoted && w === ']]') s.test = false;
    s.words.push(w);
    return;
  }
  endPart(s); // the bracket itself is no word
  s.ops.push(w);
  if (w === '{') openGroup(s, w); else closeGroup(s, '{');
}
function endPart(s) {
  endWord(s);
  if (s.words.length) {
    for (const mark of MARKS) if (s[mark].length) s.words[mark] = s[mark];
    s.words.ops = s.ops;
    s.words.scope = s.scope;
    if (s.scope?.array) s.words.pattern = true;
    const at = s.words.findIndex((x) => !BEFORE_GROUP.test(x)), keyword = s.quotes.includes(at) ? '' : s.words[at]; // nosemgrep: regex_dos — anchored literals
    if (keyword === 'case') s.cases++;
    if (keyword === 'esac' && s.cases) s.cases--;
    s.parts.push(s.words);
    s.ops = [];
  }
  s.words = [];
  s.test = false;
  Object.assign(s, emptyMarks());
}

// Each function below handles the character at i and returns the index of the last character it used.
function inQuote(s, i) {
  const c = s.cmd[i];
  if (c === s.q[s.q.length - 1]) { s.q = null; return i; }
  if (s.q === "$'" && c === '\\') return ansiEscape(s, i);
  if (s.q === '"') {
    if (c === '\\') return quotedEscape(s, i);
    if (c === '$') return dollar(s, i);
    if (c === '`') return backticks(s, i);
  }
  if (!s.cut) addText(s, c);
  return i;
}
function outsideQuote(s, i) {
  const c = s.cmd[i];
  if (c === '\\') return escaped(s, i);
  if (c === '$') return dollar(s, i);
  if (c === '`') return backticks(s, i);
  if (c === "'" || c === '"') { openQuote(s, c); return i; }
  if (c === '#' && s.w === null) return comment(s, i);
  if (s.test && '()|&<>'.includes(c)) { s.parts.odd = true; add(s, c); return i; } // an operator or a regex inside [[ … ]]
  if (c === '<' || c === '>') return redirection(s, i);
  if ('|&;\n()'.includes(c)) return separator(s, i);
  if (c === ' ' || c === '\t') { endWord(s); return i; }
  if (c === '{' || c === '}' || LOOKS_BLANK.test(c)) s.parts.odd = true; // nosemgrep: regex_dos — one character
  if (c === '*' || c === '?' || c === '[') s.globs.push(s.words.length);
  if (c === '{' || c === '}') s.braces.push(s.words.length);
  add(s, c);
  return i;
}
function comment(s, i) {
  s.parts.comment = true;
  const n = s.cmd.indexOf('\n', i);
  return (n < 0 ? s.cmd.length : n) - 1;
}
function escaped(s, i) {
  const n = s.cmd[i + 1];
  if (n === '\n') return i + 1; // line continuation: both characters vanish
  if (n === undefined) { s.parts.odd = true; add(s, '\\'); return i; }
  addText(s, n);
  s.quoted = true;
  return i + 1;
}
// Inside "…" a backslash escapes only these four; before anything else it stays.
function quotedEscape(s, i) {
  const n = s.cmd[i + 1];
  if (n === '\n') return i + 1;
  if (n !== undefined && '$`"\\'.includes(n)) { addText(s, n); return i + 1; }
  add(s, '\\');
  return i;
}
function redirection(s, i) {
  if (!s.op && s.cmd[i + 1] === '(') return expansion(s, i + 1, s.cmd[i]); // a<( … ) is one word, the name of a file
  if (s.w !== null && (s.quoted || !GLUED_TO_REDIRECTION.test(s.w))) endWord(s); // nosemgrep: regex_dos — anchored, on one shell word
  if (!s.op) s.redirects.push(s.words.length);
  add(s, s.cmd[i]);
  s.op = true;
  return i;
}
function separator(s, i) {
  const c = s.cmd[i], next = s.cmd[i + 1];
  if (s.op && (c === '&' || (c === '|' && s.w.endsWith('>')))) { add(s, c); return i; } // 2>&1, >|f
  if (c === '&' && next === '>') { endWord(s); add(s, c); return i; } // &>f, the redirection starts at the next character
  if (c === '(') return bracket(s, i);
  if (c === ')') { closeBracket(s); return i; }
  endPart(s);
  const twice = next === c && (c === '&' || c === '|');
  s.ops.push(twice ? c + c : c);
  return twice || (c === '|' && next === '&') ? i + 1 : i; // |& is | for the standard error too
}
// "(": a process substitution, arithmetic, the values of an array, or a group (also behind the name of a function).
function bracket(s, i) {
  if (s.op && /^\d*[<>]$/.test(s.w)) return expansion(s, i, ''); // <( … ); nosemgrep: regex_dos — anchored, on one shell word
  if (s.cmd[i + 1] === '(' && s.w === null && (groupStartsAfter(s.words) || (s.words[0] === 'for' && s.words.length === 1))) {
    const end = arithmetic(s, i);
    if (end >= 0) return end;
  }
  if (s.w !== null || s.words.length) s.parts.odd = true; // a function, an array, a glob
  const array = !s.quoted && /^\w+(?:\[[^\]]*\])?\+?=$/.test(s.w ?? ''); // nosemgrep: regex_dos — anchored, on one shell word
  endPart(s);
  if (array) s.parts[s.parts.length - 1].array = true;
  openGroup(s, '(', array);
  s.ops.push('(');
  return i;
}
// ")" closes a group, or between case and esac it ends a pattern.
function closeBracket(s) {
  endPart(s);
  const pattern = s.cases > 0;
  if (pattern) markPattern(s.parts); else closeGroup(s, '(');
  s.ops.push(pattern ? '))' : ')');
}
// The part before the ")" of a case branch, and the ones joined to it with "|" (a|b). The first pattern stands in the part
// with the "case x in" itself.
function markPattern(parts) {
  for (let k = parts.length - 1; k >= 0 && !parts[k].includes('case'); k--) {
    parts[k].pattern = true;
    if (parts[k].ops?.join() !== '|') break;
  }
}
// (( … )) with its first bracket at i: the word "((", without its text. → its last index, -1 when it is a group of commands.
function arithmetic(s, i) {
  const { cmd, parts } = s, end = parts.open ? -1 : closeArithmetic(cmd, i, s.commands);
  if (end >= 0) s.words.push('((');
  else if (end === NOT_FOLLOWED || ++s.groups > GROUPS_MAX) parts.open ||= 'unknown';
  parts.odd = true;
  return end;
}
function dollar(s, i) {
  const { cmd, parts } = s, j = afterContinuation(cmd, i + 1), n = cmd[j] ?? '';
  if (j > i + 1 && n === '(' && cmd[j + 1] === '(') parts.open ||= 'unknown'; // "$\<newline>((": arithmetic to bash
  BRACED_NAME.lastIndex = j;
  const braced = n === '{' && BRACED_NAME.exec(cmd);
  if (braced) { // ${x} is $x
    if (j > i + 1) parts.odd = true;
    addVariable(s, `$${braced[0]}`);
    return j + braced[0].length - 1;
  }
  if (n && '({['.includes(n)) return expansion(s, j, '$');
  if (!s.q && (n === "'" || n === '"')) { parts.odd = true; openQuote(s, n === '"' ? n : "$'"); return j; }
  if (n === '$') { addVariable(s, '$$'); return j; } // the process number: the second $ starts nothing
  if (j > i + 1) parts.odd = true;
  if (/[\w@*#?!-]/.test(n)) { addVariable(s, '$'); return j - 1; } // nosemgrep: regex_dos — one character
  if (!PLAIN_DOLLAR[s.q ? 'quoted' : 'bare'].includes(n)) parts.odd = true;
  addText(s, '$');
  return j - 1;
}
// $( … ), ${ … }, $[ … ] or <( … ), with the opening character at j and the sign before it when that is not in the word
// yet. After one that does not close no other is looked for: bash refuses the whole text too, and each search runs to
// the end of it.
function expansion(s, j, sign) {
  const { cmd, parts } = s, end = parts.open ? -1 : closeOf(cmd, j, s.q === '"', s.commands);
  parts.odd = true;
  if (!sign) s.redirects.pop(); // <( … ) is an argument, no redirection
  if (end >= 0) { add(s, sign + cmd.slice(j, end + 1)); return end; }
  parts.open ||= end === NOT_FOLLOWED ? 'unknown' : 'expansion';
  if (!sign) { endPart(s); return j; }
  add(s, sign);
  return j - 1;
}
function backticks(s, i) {
  const { cmd, parts } = s, end = parts.open ? -1 : closeMark(cmd, i, '`');
  parts.odd = true;
  if (end >= 0) {
    s.commands.push(tickCommands(cmd.slice(i + 1, end), s.q === '"'));
    add(s, cmd.slice(i, end + 1));
    return end;
  }
  parts.open ||= 'expansion';
  if (s.q) add(s, '`'); else endPart(s);
  return i;
}
// One escape inside $'…'; the text after a NUL is dropped, as bash does.
function ansiEscape(s, i) {
  ANSI_CODE.lastIndex = i;
  const m = ANSI_CODE.exec(s.cmd);
  if (!m) {
    const n = s.cmd[i + 1] ?? '';
    if (!s.cut) add(s, ANSI_CHAR[n] ?? `\\${n}`);
    return i + 1;
  }
  const code = ansiCode(m);
  if (code === 0) s.cut = true;
  if (!s.cut && code <= 0x10ffff) add(s, String.fromCodePoint(code));
  return i + m[0].length - 1;
}
/** @param {RegExpExecArray} match a match of ANSI_CODE @returns {number} */
function ansiCode(match) {
  const [, octal, hex, longHex, short, long, control] = match;
  if (octal) return parseInt(octal, 8) & 0xff;
  if (control) return control.toUpperCase().charCodeAt(0) & 0x1f;
  if (short || long) return parseInt(short ?? long, 16);
  return parseInt(hex ?? longHex.slice(-2), 16);
}

// The words at these positions as a part of their own, with their marks.
const WORD_MARKS = ['expands', 'bare', 'literals', 'globs', 'quotes', 'braces', 'redirects'];
const marksOf = (w) => WORD_MARKS.filter((mark) => w[mark]).map((mark) => [mark, new Set(w[mark])]);
/** @param {ShellWords} w @param {number[]} positions @param {any[]} [marks] @returns {ShellWords} */
export function pickWords(w, positions, marks = marksOf(w)) {
  /** @type {ShellWords} */
  const out = positions.map((i) => w[i]), lists = /** @type {any} */ (out);
  for (const [mark, at] of marks) {
    const kept = positions.flatMap((from, to) => (at.has(from) ? [to] : []));
    if (kept.length) lists[mark] = kept;
  }
  return out;
}
// A part without its redirections, and those apart. A quoted ">" is an ordinary word, so only the parser knows which is one.
/** @typedef {{ op: string, fd: string, target: ShellWords }} Redirection op: < > >> <> >& <& << <<- <<< >| */
const REDIRECTION = /^(\d*|&)(<<<|<<-?|<>|>&|<&|>>?\|?|<)([\s\S]*)$/;
/** @param {ShellWords} w @returns {{ words: ShellWords, redirections: Redirection[] }} */
export function takeRedirections(w) {
  if (!w.redirects) return { words: w, redirections: [] };
  const starts = new Set(w.redirects), marks = marksOf(w), kept = [], redirections = [];
  for (let i = 0; i < w.length; i++) {
    const m = starts.has(i) && REDIRECTION.exec(w[i]); // nosemgrep: regex_dos — anchored, on one shell word
    if (!m) { kept.push(i); continue; }
    const target = pickWords(w, [m[3] ? i : ++i].filter((n) => n < w.length), marks);
    if (m[3]) target[0] = m[3];
    redirections.push({ fd: m[1], op: m[2], target });
  }
  return { words: pickWords(w, kept, marks), redirections };
}

// Heredocs: the text stays without their content, and the content goes along separately with the command line it belongs
// to. Without an end word nothing is removed. In place of a marker comes an end word that no text can hold, so that no
// later line can be taken for its end.
const TAKEN_OUT = `%${randomUUID()}-`;
let takenOut = 0;
// unfollowed: the scan stopped somewhere, so content of a heredoc may still stand in bare as if it were commands.
export function splitHeredocs(cmd) {
  const docs = [];
  if (!mayHaveHeredoc(cmd)) return { bare: cmd, docs, unfollowed: false };
  /** @type {[number, number, string][]} */
  const cuts = []; // from, to, what comes in its place
  const found = heredocsIn(cmd);
  for (const { at, marker, quoted, line, lineEnd, from, end, next } of found) {
    const id = `${TAKEN_OUT}${++takenOut}`; // the word behind << in the text that stays
    docs.push({ id, line: cmd.slice(line, lineEnd), pos: at - line, marker, quoted, content: cmd.slice(from, Math.max(from, end - 1)) });
    cuts.push([at, at + marker.length, `<<${id} `], [from, next, '']);
  }
  cuts.sort((a, b) => a[0] - b[0]);
  let bare = '', done = 0;
  for (const [from, to, text] of cuts) { bare += cmd.slice(done, from) + text; done = to; }
  return { bare: bare + cmd.slice(done), docs, unfollowed: found.unfollowed };
}
// What looks like a command inside a word whose quotes are gone: $( … ), ` … ` and ${ …; }. In '$(x)' it is only text, but
// the program that gets the word may still run it (sh -c '…'). One that does not close counts to the end of the word.
export function substitutions(s) {
  const found = [];
  for (let i = 0; i < s.length; i++) {
    const opens = s[i] === '$' ? s[i + 1] : '';
    if (s[i] !== '`' && opens !== '(' && !(opens === '{' && ' \t\n|'.includes(s[i + 2] ?? 'x'))) continue;
    const { texts, end } = substitutionAt(s, i, opens);
    found.push(...texts);
    if (end < 0) break;
    i = end;
  }
  return found;
}
function substitutionAt(s, i, opens) {
  if (!opens) {
    const end = closeMark(s, i, '`');
    return { texts: [tickCommands(s.slice(i + 1, end < 0 ? s.length : end), false)], end };
  }
  const inside = [], end = closeOf(s, i + 1, false, inside);
  // $( … ) gives its own text, $(( … )) only the commands in it.
  return { texts: end >= 0 && opens === '(' ? inside : [s.slice(i + 2, end < 0 ? s.length : end)], end };
}

export function sshpassOptions(a) { let i = 0; while (i < a.length && a[i].startsWith('-')) i += /^-[pfdP]$/.test(a[i]) ? 2 : 1; return i; }
// ssh options that make it go somewhere else than the host on the command line, or run a program here. ssh also takes the
// option name in double quotes. canonical…: ssh first looks the name up in other domains.
const SSH_HIDING_OPTION = /^[\s"]*(proxycommand|proxyusefdpass|hostname|localcommand|permitlocalcommand|remotecommand|knownhostscommand|include|match|tag|hostkeyalias|pkcs11provider|securitykeyprovider|xauthlocation|canonical\w*)\b/i;
const SSH_PROXY_JUMP = /^[\s"]*proxyjump"?\s*[= ]\s*"?([^"]*)/i;
// A control socket belongs to whichever connection made it. With the host in its name (%h, %n, %C, %k) it is this one.
const SSH_CONTROL_PATH = /^[\s"]*controlpath"?\s*[= ]\s*(?!"?none\b)(?!.*%[hnCk])/i;
const ownSocket = (path) => /^none$|%[hnCk]/.test(path);
// Options with which ssh also does something on this machine: listen on a port, write a log.
const SSH_LOCAL = new Set(['L', 'R', 'D', 'E', 'w']);
// -H/--host (over ssh) and -M/--machine (a container) make the systemd programs work on another machine. They read options
// with getopt_long, so these count anywhere before "--" (systemd-run: before the command), bundled (-qH host), glued to
// their value (-Hhost) and as the beginning of the long name (--hos=x). Per program the other letters that take a value.
const SYSTEMD_VALUES = { systemctl: 'CPnopst', 'systemd-run': 'CEpu', busctl: 'CN', loginctl: 'Pnops', hostnamectl: '', timedatectl: 'Pp', localectl: '', machinectl: 'EPnops', homectl: 'GIbcdeksu',
  portablectl: 'p', 'systemd-analyze': 'CU', 'systemd-mount': 'opt', 'systemd-cgls': 'u', 'systemd-cgtop': 'dn', journalctl: 'DFSTUcgioptu' };
export const isSystemdProgram = (c) => Object.hasOwn(SYSTEMD_VALUES, c);
export const systemdOptions = (a, program) => readOptions(a, { value: `HM${SYSTEMD_VALUES[program]}`, glued: program === 'journalctl' ? 'n' : '', long: ['host', 'machine'], abbreviated: true, permute: program !== 'systemd-run' });
// → { value, machine } (value: the word behind the flag, '' when it is missing; machine: a container) or null.
export function systemdRemote(a, program = 'systemctl') {
  const { options } = systemdOptions(a, program), found = options.find(({ name }) => ['H', 'host', 'M', 'machine'].includes(name));
  return found ? { value: found.value ?? '', machine: found.name === 'M' || found.name === 'machine' } : null;
}
// ssh reads options before the host and, after it, once more before the command.
// → the host, the words of the command, the other hosts it goes through or connects to (-J, -W), whether an option
// hides the target, and whether it also does something here.
export function sshShare(a, program = 'ssh') {
  const spec = SPEC[program] ?? SPEC.ssh, before = readOptions(a, spec), [host, ...after] = before.words;
  const behind = readOptions(after, spec);
  const options = [...before.options, ...behind.options], found = sshOptions(options);
  if (options.some(({ name, value }) => name === 'I' || name === 'P' || (name === 'S' && !ownSocket(value)))) found.hidden = true;
  return { host, rest: behind.words, ...found };
}
// What the options that ssh, scp and sftp have in common say about the target. plain: without the settings of the user.
export function sshOptions(options) {
  const found = { jumps: /** @type {string[]} */ ([]), hidden: false, local: false, plain: false };
  for (const { name, value } of options) {
    const v = value ?? '';
    if (name === 'J') found.jumps.push(...v.split(','));
    if (name === 'W') found.jumps.push(v);
    if (name === 'o') sshSetting(v, found);
    if (name === 'F') { if (v === '/dev/null') found.plain = true; else found.hidden = true; }
    if (SSH_LOCAL.has(name)) found.local = true;
  }
  return found;
}
function sshSetting(v, found) {
  const jump = SSH_PROXY_JUMP.exec(v); // nosemgrep: regex_dos — anchored literals, on one option
  if (jump) { if (jump[1] !== 'none') found.jumps.push(...jump[1].split(',')); }
  else if (SSH_HIDING_OPTION.test(v) || SSH_CONTROL_PATH.test(v)) found.hidden = true; // nosemgrep: regex_dos — anchored literals, on one option
}
