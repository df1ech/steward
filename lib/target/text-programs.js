// Programs whose own little language can run a command: awk, sed, sqlite3, mysql, psql, gdb, ed, vi, ftp and crontab lines.
// Each reader takes the program text and tells which commands it runs, whether some of them cannot be seen, and whether it
// writes files here. What a reader cannot follow counts as "cannot be seen".
import { readOptions, valuesOf, hasOption } from './options.js';

/** @typedef {{ commands: string[], hidden: boolean, writes: boolean, hosts: string[], texts: string[], edits: [string, string][] }} ProgramText
 *   texts: what sed puts in; edits: its s/from/to/ with a plain text to look for */
/** @returns {ProgramText} */
const nothing = () => ({ commands: [], hidden: false, writes: false, hosts: [], texts: [], edits: [] });

// ---- awk ----
const AWK_TOKEN = /"(?:[^"\\\n]|\\[\s\S])*"|#[^\n]*|\|\||\|&?|>>?|\bsystem\b\s*\(?|\bgetline\b|[A-Za-z_]\w*|\s+|\d[\w.]*|[\s\S]/g;
const AWK_REGEX = /\/(?:[^/\\\n[]|\\.|\[\]?[^\]\n]*\])+\//y;
const REGEX_AFTER = /^$|[(,{};!~&|?:\n=]$|^(?:return|print|in|case)$/;
const awkString = (token) => (token?.startsWith('"') ? token.slice(1, -1).replace(/\\(["\\/])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t') : null);
function awkTokens(text) {
  const tokens = [];
  let last = '';
  for (let i = 0; i < text.length;) {
    AWK_REGEX.lastIndex = i;
    const regex = text[i] === '/' && REGEX_AFTER.test(last) && AWK_REGEX.exec(text); // nosemgrep: regex_dos — on one token; a regex literal is read once
    AWK_TOKEN.lastIndex = i;
    const token = regex ? regex[0] : AWK_TOKEN.exec(text)?.[0] ?? text[i];
    i += token.length;
    if (regex) { last = 'x'; tokens.push('/'); continue; }
    if (/^#|^[ \t\r]+$/.test(token)) continue; // nosemgrep: regex_dos — anchored, on one token
    last = token.trim() || '\n';
    tokens.push(last);
  }
  return tokens;
}
/** @param {string} text @returns {ProgramText} */
export function awkProgram(text) {
  const found = nothing(), tokens = awkTokens(text);
  const run = (token, alone) => { const s = awkString(token); if (s === null || !alone) found.hidden = true; else found.commands.push(s); };
  let printing = false;
  tokens.forEach((token, i) => {
    if (/^system\b/.test(token)) run(tokens[i + 1], tokens[i + 2] === ')'); // nosemgrep: regex_dos — anchored literal
    else if (/^\|&?$/.test(token)) { // "cmd" | getline, print … | "cmd"
      if (tokens[i + 1] === 'getline') run(tokens[i - 1], !awkString(tokens[i - 2]) && !/^[\w)$\]]/.test(tokens[i - 2] ?? '')); // nosemgrep: regex_dos — one character
      else run(tokens[i + 1], /^[;}\n)]?$/.test(tokens[i + 2] ?? '')); // nosemgrep: regex_dos — one character
    } else if (/^>>?$/.test(token) && printing) found.writes ||= tokens[i + 1] !== '"/dev/stderr"' && tokens[i + 1] !== '"/dev/null"';
    else if (/^@(?:load)?$/.test(token)) found.hidden = true;
    if (/^printf?$/.test(token)) printing = true;
    if (/^[;}\n]$/.test(token)) printing = false;
  });
  for (const m of text.matchAll(/\/inet[46]?\/(?:tcp|udp)\/[^/\s"]*\/([^/\s"]*)/g)) { if (m[1]) found.hosts.push(m[1]); else found.hidden = true; }
  return found;
}

// ---- sed ----
// Reads the commands of a sed script one by one; the text of a, i, c and the file names of r, w run to the end of the line.
const SED_ADDRESS = /(?:\d+(?:~\d+)?|\$|\/(?:[^/\\\n]|\\.)*\/[IM]*|\\([^\n\\])(?:(?!\1)[^\\\n]|\\.)*\1[IM]*|[+~]\d+)?/y;
export const lineEnd = (s, i) => { const n = s.indexOf('\n', i); return n < 0 ? s.length : n; };
// The end of the part of s/…/…/ or y/…/…/ that starts at i, -1 without a closing delimiter.
function sedPart(s, i, delimiter) {
  for (let closes = true; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === delimiter) return i;
    else if (s[i] === '[' && closes) { // the delimiter is an ordinary character in [/]
      const end = bracketEnd(s, i);
      closes = end > i; // no "]" behind this one, so none behind the next ones either
      i = end;
    }
  }
  return -1;
}
// The "]" of the bracket expression at i ([]a], [^/], [[:alpha:]]), or i itself when it does not close.
function bracketEnd(s, i) {
  let j = s[i + 1] === '^' ? i + 2 : i + 1;
  if (s[j] === ']') j++;
  for (; j < s.length && s[j] !== '\n'; j++) {
    if (s[j] === ']') return j;
    const close = s[j] === '[' && '.:='.includes(s[j + 1] ?? 'x') ? s.indexOf(`${s[j + 1]}]`, j + 2) : -1;
    if (close > 0) j = close + 1;
  }
  return i;
}
/** @param {string} s @returns {ProgramText} */
export function sedProgram(s) {
  const found = nothing();
  for (let i = 0; i < s.length;) {
    if (/[\s;{}]/.test(s[i])) { i++; continue; } // nosemgrep: regex_dos — one character
    i = sedCommandStart(s, i);
    const next = sedCommand(s, i, found);
    if (next < 0) { found.hidden = true; break; }
    i = next;
  }
  return found;
}
function sedCommandStart(s, i) {
  SED_ADDRESS.lastIndex = i;
  i += SED_ADDRESS.exec(s)?.[0].length ?? 0; // nosemgrep: regex_dos — an address is read once
  while (' \t'.includes(s[i] ?? 'x')) i++;
  if (s[i] === ',') {
    i++;
    while (' \t'.includes(s[i] ?? 'x')) i++;
    SED_ADDRESS.lastIndex = i;
    i += SED_ADDRESS.exec(s)?.[0].length ?? 0; // nosemgrep: regex_dos — as above
  }
  while (' \t!'.includes(s[i] ?? 'x')) i++;
  return i;
}
// The command at i. → the index behind it, -1 when it cannot be followed.
function sedCommand(s, i, found) {
  const c = s[i];
  if (c === undefined || c === '}' || c === '{') return i + 1;
  if ('aic'.includes(c)) { found.texts.push(s.slice(i + 1, sedTextEnd(s, i)).replace(/\\\n/g, '\n')); return sedTextEnd(s, i); }
  if ('#rR:btTv'.includes(c)) return 'btT'.includes(c) ? s.slice(i).search(/[;}\n]|$/) + i : lineEnd(s, i); // nosemgrep: regex_dos — one character class
  if (c === 'w' || c === 'W') { found.writes ||= !/^\s*\/dev\/std(?:out|err)\s*$/.test(s.slice(i + 1, lineEnd(s, i))); return lineEnd(s, i); } // nosemgrep: regex_dos — anchored literals
  if (c === 'e') {
    const text = s.slice(i + 1, lineEnd(s, i)).trim();
    if (text) found.commands.push(text); else found.hidden = true; // without a text it runs the line it read
    return lineEnd(s, i);
  }
  if (c === 's' || c === 'y') return sedSubstitute(s, i, found);
  return /[=dDgGhHlLnNpPqQxzF]/.test(c) ? i + 1 + (/^\s*\d+/.exec(s.slice(i + 1, i + 12))?.[0].length ?? 0) : -1; // nosemgrep: regex_dos — one character; twelve characters
}
// The text of a, i and c goes on as long as its lines end in a backslash.
function sedTextEnd(s, i) {
  let end = lineEnd(s, i);
  while (end < s.length && s[end - 1] === '\\') end = lineEnd(s, end + 1);
  return end;
}
function sedSubstitute(s, i, found) {
  const delimiter = s[i + 1];
  if (!delimiter || delimiter === '\n' || delimiter === '\\') return -1;
  const middle = sedPart(s, i + 2, delimiter), end = middle < 0 ? -1 : sedReplacementEnd(s, middle + 1, delimiter);
  if (end < 0) return -1;
  if (s[i] === 'y') return end + 1;
  const from = s.slice(i + 2, middle), to = s.slice(middle + 1, end);
  found.texts.push(to);
  if (/^[\w @:/=,-]+$/.test(from)) found.edits.push([from, to]); // nosemgrep: regex_dos — one character class
  const flags = /^[\dgpiImMe]*/.exec(s.slice(end + 1, end + 40))[0]; // nosemgrep: regex_dos — forty characters
  if (flags.includes('e')) found.hidden = true;
  const at = end + 1 + flags.length;
  if (s[at] === 'w') { found.writes = true; return lineEnd(s, at); }
  return at;
}
function sedReplacementEnd(s, i, delimiter) {
  for (; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === delimiter) return i;
  }
  return -1;
}

// ---- programs that read commands line by line ----
// Per program the lines that run a command; group 1 is that command.
const LINES = {
  sqlite3: /^\s*\.(?:sh\w*|sy\w*)\s+(.*)$|^\s*\.(?:import|output|once|read|excel|open|www)\b[^|]*?(?:"\|([^"]*)"|'\|([^']*)'|\|(.*)$)/,
  mysql: /^\s*(?:\\!|system\s)\s*(.*)$|^\s*(?:\\P|pager\s)\s*(.*)$/i,
  psql: /\\!\s*(.*)$|\\(?:o|out|g|gx|w|copy|setenv\s+(?:PAGER|EDITOR))\b[^|]*\|\s*(.*)$|\bprogram\s+'((?:[^']|'')*)'/i,
  gdb: /^\s*(?:shell|!|make|pipe|\|)\s*(.*)$/,
  ed: /^[^!]{0,40}!\s*(.*)$/,
  vi: /^[:\s]*(?:sil\w*!?\s+)?[^!'"]{0,20}!\s*(.*)$|\bsystem\w*\(\s*["'](.*)["']\s*\)/,
  ftp: /^\s*!\s*(.*)$|^\s*(?:pipe|get|put)\b[^|]*\|(.*)$/,
  crontab: /^\s*(?:@\w+|(?:[\d*,/a-zA-Z-]+\s+){5})\s*(.*)$/,
};
const KIND = { sqlite: 'sqlite3', mariadb: 'mysql', mysqldump: 'mysql', ex: 'vi', vim: 'vi', nvim: 'vi', view: 'vi', lftp: 'ftp', sftp: 'ftp', red: 'ed' };
const lineKind = (c) => (Object.hasOwn(LINES, c) ? c : Object.hasOwn(KIND, c) ? KIND[c] : undefined); // a command can be called constructor
function lineProgram(kind, text) {
  const found = nothing(), re = LINES[kind];
  for (const line of text.split('\n')) {
    const m = line.length < 4000 ? re.exec(line) : null; // nosemgrep: regex_dos — bounded parts, on one line of at most 4000 characters
    if (line.length >= 4000 && line.includes('!')) found.hidden = true;
    const command = m?.slice(1).find((x) => x !== undefined);
    if (command) found.commands.push(command.replace(/["']$/, ''));
  }
  return found;
}

// ---- where the program text stands ----
const AWK = new Set(['awk', 'gawk', 'mawk', 'nawk', 'original-awk']);
const SPECS = {
  awk: { value: 'eEfFilvW', long: ['file', 'field-separator', 'assign', 'source', 'exec', 'include', 'load'] },
  sed: { value: 'efl', glued: 'i', long: ['expression', 'file', 'line-length'], abbreviated: true, permute: true },
};
export const isTextProgram = (c) => AWK.has(c) || c === 'sed' || lineKind(c) !== undefined;
/**
 * What a text program runs, from its arguments and its standard input.
 * @param {string} c the program @param {string[]} a its arguments
 * @param {(file: string) => string | null} readFile the text of a script file, null when it cannot be read
 * @returns {ProgramText}
 */
export function programText(c, a, readFile) {
  if (AWK.has(c) || c === 'sed') return scriptText(AWK.has(c) ? 'awk' : 'sed', a, readFile);
  const kind = lineKind(c), found = kind === 'crontab' ? crontabText(a, readFile) : nothing();
  if (kind !== 'crontab') for (const x of a) merge(found, lineProgram(kind, x.replace(/^(?:--?\w[\w-]*=|\+)/, '')));
  return found;
}
/** @param {string} c @param {string} text @returns {ProgramText} */
export const inputText = (c, text) => (lineKind(c) ? lineProgram(lineKind(c), text) : nothing());
function crontabText(a, readFile) {
  const { words, options } = readOptions(a, { value: 'u', permute: true }), file = words[0];
  if (!file || file === '-' || options.some(({ name }) => 'lreT'.includes(name))) return nothing();
  const text = readFile(file);
  return text === null ? { ...nothing(), hidden: true } : lineProgram('crontab', text);
}
function scriptText(kind, a, readFile) {
  const read = readOptions(a, SPECS[kind]), found = nothing(), program = kind === 'awk' ? awkProgram : sedProgram;
  const files = valuesOf(read, 'f', 'file', 'E', 'exec'), texts = valuesOf(read, 'e', 'expression', 'source');
  if (!files.length && !texts.length && read.words.length) texts.push(read.words[0]);
  for (const file of files) { const text = readFile(file); if (text === null) found.hidden = true; else texts.push(text); }
  if (texts.length) merge(found, program(texts.map(withoutExpansions).join('\n'))); // several -e are the lines of one script
  if (kind === 'sed' && hasOption(read, 'i', 'in-place')) found.writes = true;
  if (kind === 'awk' && hasOption(read, 'l', 'load', 'i', 'include')) found.writes = true;
  return found;
}
// "$n,$((n + 9))p": what the shell fills in is not known here, but it is a number or a word in a script that is otherwise
// there to read. A script that is nothing but a variable stays hidden, and "$d" is the sed command d on the last line.
const EXPANSION = String.raw`\$(?:\(\([^()]*(?:\([^()]*\)[^()]*)?\)\)|\([^()]*\)|\{\w+\}|\d|[A-Za-z_]\w+)`;
const ONLY_EXPANSION = new RegExp(`^${EXPANSION}\\s*$`), EXPANSIONS = new RegExp(EXPANSION, 'g');
const withoutExpansions = (text) => (ONLY_EXPANSION.test(text) ? text : text.replace(EXPANSIONS, '0')); // nosemgrep: regex_dos — bounded nesting, on one shell word
function merge(into, from) {
  into.commands.push(...from.commands);
  into.hosts.push(...from.hosts);
  into.texts.push(...from.texts);
  into.edits.push(...from.edits);
  into.hidden ||= from.hidden;
  into.writes ||= from.writes;
}
