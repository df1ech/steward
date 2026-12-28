// Where quotes and expansions end in shell text, read the way bash reads it. One pass, no recursion: the text comes
// from a model and may be hostile.

// "\<newline>" disappears before bash looks at the text, also between "$" and what follows it.
export function afterContinuation(s, i) {
  while (s[i] === '\\' && s[i + 1] === '\n') i += 2;
  return i;
}
// The ' that closes the single quote at i (ansi: $'…', where \' does not close it); -1 if it stays open.
function closeSingle(s, i, ansi) {
  return ansi ? closeMark(s, i, "'") : s.indexOf("'", i + 1);
}
// Can the text hold "<<"? bash also takes a "<\<newline><" for it.
export const mayHaveHeredoc = (s) => /<(?:\\\n)*</.test(s);
// The next `mark` (a quote or a backtick) after i that is not escaped; -1 if there is none.
export function closeMark(s, i, mark) {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === mark) return j;
  }
  return -1;
}
// The commands in the text between backticks: there \` \\ \$ lose their backslash first, inside "…" also \".
export const tickCommands = (text, quoted) => text.replace(quoted ? /\\([\\`$"])/g : /\\([\\`$])/g, '$1');

// What closeOf() can be inside of: "(" commands, "=" the parentheses of arithmetic, "{" ${ }, "d" the default value in
// "${x:-…}" (where ' is an ordinary character), "[" $[ ], '"' and "`".
const CLOSES = { '(': ')', '=': ')', '{': '}', d: '}', '[': ']', '"': '"', '`': '`' };
// The words after which bash still expects a command, and the ones that begin and end a case.
const KEYWORD = /(?:(case)(?=[ \t\n])|(esac)(?=[ \t\n;&|)]|$)|(?:then|do|else|elif|if|while|until|time|!|\{)(?=[ \t\n]))/y;
const DEFAULT_VALUE = /\{[!#]?(?:\w{1,200}|[@*#?$!-])(?:\[[^\]]{0,200}\])?:?[-=?+]/y;

export const NOT_FOLLOWED = -2;
// The character that closes the expansion opened at pos ("(", "{" or "[" right after a "$"); -1 if it does not close,
// NOT_FOLLOWED if it holds a form this scan does not know. quoted: the expansion stands inside "…". The texts of the
// commands in it (not the ones nested in those) are added to `commands`.
export function closeOf(s, pos, quoted = false, commands = []) {
  return run(newScan(s, quoted, commands), pos);
}
// The last ")" of the arithmetic command that starts with "((" at pos; -1 if it is none, else as closeOf().
export function closeArithmetic(s, pos, commands = []) {
  const scan = newScan(s, false, commands), end = arithmeticEnd(scan, pos);
  return end < 0 ? scan.failed || -1 : run(scan, pos, '=');
}
function newScan(s, quoted, commands) {
  return { s, i: 0, frames: quoted ? [{ kind: '"', double: true }] : [], commands, nested: 0, word: false, command: false, docs: [], missing: 0, heredocs: [], failed: 0, arithmetic: new Map() };
}
function run(scan, pos, kind) {
  const base = scan.frames.length;
  scan.i = pos;
  enter(scan, scan.s[pos], kind);
  for (scan.i = pos + 1; scan.i < scan.s.length && !scan.failed; scan.i++) {
    step(scan);
    if (scan.frames.length === base) return scan.i;
  }
  return scan.failed || -1;
}
/**
 * The heredocs of a whole command, without those inside "…" and ` … ` and up to a place that cannot be followed.
 * line, lineEnd: the command line it is in; at, marker: its <<WORD; from: its content; end: the line with the end word;
 * next: what follows that line. unfollowed (on the list): the scan stopped, later heredocs are not in it.
 * @typedef {{ line: number, lineEnd: number, at: number, marker: string, quoted: boolean, from: number, end: number, next: number }} Heredoc
 */
/** @param {string} s @returns {Heredoc[] & { unfollowed: boolean }} */
export function heredocsIn(s) {
  const scan = newScan(s, false, []);
  scan.frames.push({ kind: 'text', from: 0, report: false, cases: 0, double: false, plain: true });
  scan.command = true;
  for (; scan.i < s.length && !scan.failed; scan.i++) step(scan);
  return Object.assign(scan.heredocs, { unfollowed: Boolean(scan.failed) });
}
// "((" is arithmetic when its two brackets close together, otherwise bash reads a group of commands in another one.
// Every place is looked at once, and not too many of them: each look can run to the end of the text.
const ARITHMETIC_MAX = 100;
function arithmeticEnd(scan, pos) {
  const { s, arithmetic } = scan;
  if (!arithmetic.has(pos)) {
    if (arithmetic.size >= ARITHMETIC_MAX) { scan.failed = NOT_FOLLOWED; return -1; }
    arithmetic.set(pos, -1);
    const inner = run({ ...newScan(s, false, []), arithmetic }, pos + 1, '=');
    if (inner > 0 && s[inner + 1] === ')') {
      arithmetic.set(pos, inner + 1);
      if (s[pos - 1] === '$' && !staysArithmetic(s, pos + 2, inner)) scan.failed = NOT_FOLLOWED;
    }
    // For a group, bash reads the text a second time, and then handles heredocs and another "((" in it differently.
    else if (s.includes('<<', pos) || s.includes('((', pos + 1)) scan.failed = NOT_FOLLOWED;
  }
  return arithmetic.get(pos);
}
// Before bash calculates $(( … )) it counts the brackets once more, and then '…' ends at the next quote, also in $'\''. When
// they do not match that way, it runs the text as commands after all.
function staysArithmetic(s, from, to) {
  let open = 0;
  for (let i = from; i < to && open >= 0; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === "'" || c === '"') {
      const end = c === "'" ? s.indexOf(c, i + 1) : closeMark(s, i, c);
      i = end < 0 ? to : end;
    } else if (c === '(') open++;
    else if (c === ')') open--;
  }
  return open === 0;
}
function kindOf(scan, c) {
  const { s, i } = scan, before = s[i - 1];
  if (c === '{') return braceKind(scan);
  // "(\<newline>(" is "((" to bash, and the "<<" in it a shift: not followed.
  if (c === '(' && s[i + 1] === '\\' && s[afterContinuation(s, i + 1)] === '(') scan.failed = NOT_FOLLOWED;
  const mayBeArithmetic = c === '(' && s[i + 1] === '(' && (before === '$' || (before !== '<' && before !== '>' && (scan.command || ARITHMETIC_AFTER.test(s.slice(Math.max(0, i - NEAR), i)))));
  return mayBeArithmetic && arithmeticEnd(scan, i) >= 0 ? '=' : c;
}
// Where "((" is arithmetic too, although no new command starts there: for ((, f() ((, function f ((, coproc ((, time -p ((.
const ARITHMETIC_AFTER = /(?:\)|(?<![\w.-])(?:for|coproc(?:[ \t]+\w{1,100})?|function[ \t]+[^ \t\n;]{1,100}|time[ \t]+-p))(?:[ \t\n]|\\\n){0,20}$/;
// kind, from: where its text starts; report: its text is a command that no outer command holds; cases: open case words;
// group: ( … ) as a command of its own, after which a new word starts; double: in "…", at most with ${ } around it;
// plain: only commands around it; line: where its current command line starts, after its first one.
function enter(scan, c, kind = kindOf(scan, c)) {
  const { i, frames } = scan;
  const double = kind === '"' || ((kind === '{' || kind === 'd') && insideDouble(frames));
  const plain = kind === '(' && frames.at(-1)?.plain === true;
  frames.push({ kind, from: i + 1, report: scan.nested === 0 && (kind === '(' || kind === '`'), cases: 0, double, plain });
  if (kind === '(' || kind === '`') scan.nested++;
  scan.word = false;
  scan.command = true;
}
function leave(scan) {
  const { s, i, frames, commands } = scan, { kind, from, report, group } = frames.pop();
  if (kind === '(' || kind === '`') scan.nested--;
  if (report) commands.push(kind === '`' ? tickCommands(s.slice(from, i), insideDouble(frames)) : s.slice(from, i));
  scan.word = !group;
  scan.command = Boolean(group && frames.at(-1)?.cases); // behind the "(a)" of a case pattern
}
function braceKind(scan) {
  const { s, i } = scan;
  if (' \t\n|'.includes(s[i + 1] ?? 'x')) scan.failed = NOT_FOLLOWED; // ${ command; }
  DEFAULT_VALUE.lastIndex = i;
  return insideDouble(scan.frames) && DEFAULT_VALUE.test(s) ? 'd' : '{';
}
const insideDouble = (frames) => frames.at(-1)?.double === true;
function inWord(scan) { scan.word = true; scan.command = false; }
function newCommand(scan) { scan.word = false; scan.command = true; }
function step(scan) {
  const { s, frames } = scan, c = s[scan.i], top = frames[frames.length - 1];
  if (c === '\\') { scan.i++; if (s[scan.i] !== '\n') inWord(scan); return; }
  if (c === CLOSES[top.kind]) { if (top.cases) newCommand(scan); else leave(scan); return; } // in a case, ")" ends a pattern
  if (top.kind === '`') return;
  if (c === '$') dollar(scan, top.kind);
  else if (c === '`') enter(scan, c);
  else if (top.kind !== '"') bareCharacter(scan, c, top);
}
// A character that is not inside "…".
function bareCharacter(scan, c, frame) {
  const { kind } = frame;
  if (c === '"') enter(scan, c);
  else if (c === "'") { if (kind !== 'd') single(scan, scan.i, false); }
  else if (kind === '(' || kind === 'text') commandText(scan, c, frame);
  else if ((kind === '=' && c === '(') || (kind === '[' && c === '[')) scan.frames.push({ kind, from: 0, report: false, cases: 0, double: false, plain: false });
}
function dollar(scan, kind) {
  const j = afterContinuation(scan.s, scan.i + 1), n = scan.s[j];
  inWord(scan);
  if (n === '(' && scan.s[j + 1] === '(' && scan.s[j - 1] !== '$') scan.failed = NOT_FOLLOWED; // "$\<newline>(("
  else if (n === '(' || n === '{' || n === '[') { scan.i = j; enter(scan, n); }
  else if (n === '$') scan.i = j;
  else if (n === "'" && kind !== '"' && kind !== 'd') {
    if (insideDouble(scan.frames)) scan.failed = NOT_FOLLOWED; // $'…' in "${x#…}" depends on the bash version
    else single(scan, j, true);
  }
}
function single(scan, i, ansi) {
  const end = closeSingle(scan.s, i, ansi);
  if (end < 0) scan.failed = -1;
  else { scan.i = end; inWord(scan); }
}
// One unquoted character of the commands inside $( … ).
function commandText(scan, c, frame) {
  const { s, i } = scan;
  if (c === '(') { enter(scan, c); scan.frames.at(-1).group = !'<>'.includes(s[i - 1]); }
  else if (c === '\n') { newCommand(scan); skipDocs(scan); frame.line = scan.i + 1; }
  else if (c === ';' || c === '&' || c === '|' || c === ')') newCommand(scan); // ")": of a case pattern
  else if (c === '<' && s[afterContinuation(s, i + 1)] === '<') docMarker(scan, frame);
  else if (c === ' ' || c === '\t' || c === '<' || c === '>') scan.word = false;
  else if (!scan.word) wordStart(scan, c, frame);
}
function wordStart(scan, c, frame) {
  const { s, i } = scan;
  if (c === '#') { const n = s.indexOf('\n', i); scan.i = (n < 0 ? s.length : n) - 1; return; }
  KEYWORD.lastIndex = i;
  const [, begins, ends] = (scan.command && KEYWORD.exec(s)) || [null];
  if (begins) frame.cases++;
  if (ends && frame.cases) frame.cases--;
  scan.word = true;
  scan.command = scan.command && !begins && !ends && KEYWORD.lastIndex > i;
}
const NEAR = 2000;
const MAYBE_NO_HEREDOC = /\w\[[^\]]*$|(?:^|[ \t;&|(!])\[\[[ \t](?![^\n]*\]\])/;
function docMarker(scan, frame) {
  scan.word = false;
  const second = afterContinuation(scan.s, scan.i + 1), third = afterContinuation(scan.s, second + 1);
  if (scan.s[third] === '<') { scan.i = third; return; } // here-string
  // In a subscript (a[1<<2]=x) or in [[ … ]] "<<" need not be a heredoc.
  const before = scan.s.slice(Math.max(0, scan.i - NEAR), scan.i);
  if (MAYBE_NO_HEREDOC.test(before.slice(before.lastIndexOf('\n') + 1))) { scan.failed = NOT_FOLLOWED; return; }
  const found = docWord(scan.s, second + 1);
  if (!found) { scan.failed = NOT_FOLLOWED; return; }
  const { word, tabs, quoted, end } = found;
  scan.docs.push({ word, tabs, plain: frame.plain, line: frame.line ?? frame.from, at: scan.i, marker: scan.s.slice(scan.i, end), quoted });
  scan.i = end - 1;
}
// The end word behind "<<": up to a blank or an operator, without its quotes. A quote or backslash anywhere in it means that
// bash leaves the content as it is. tabs: "<<-", which allows tabs before the end word. null when it is not followed here.
function docWord(s, i) {
  i = afterContinuation(s, i);
  const tabs = s[i] === '-';
  let word = '', quoted = false;
  if (tabs) i++;
  i = afterContinuation(s, i);
  while (s[i] === ' ' || s[i] === '\t') i = afterContinuation(s, i + 1);
  const from = i;
  let end = i;
  while (i < s.length && !' \t\n;|&<>()'.includes(s[i])) {
    const piece = docWordPiece(s, i);
    if (!piece) return null;
    word += piece.text;
    quoted ||= piece.quoted;
    end = piece.next;
    i = afterContinuation(s, end);
  }
  return end === from || word.includes('\n') ? null : { word, tabs, quoted, end };
}
// One character of it, or one quoted stretch; an expansion is only text there, but not one with brackets or quotes.
function docWordPiece(s, i) {
  const c = s[i];
  if (c === '`' || (c === '$' && '({[\'"'.includes(s[i + 1] ?? 'x'))) return null;
  if (c === '\\') return { text: s[i + 1] ?? '', quoted: true, next: i + 2 };
  if (c !== "'" && c !== '"') return { text: c, quoted: false, next: i + 1 };
  const end = c === "'" ? s.indexOf(c, i + 1) : closeMark(s, i, c);
  const raw = s.slice(i + 1, end), text = c === '"' ? raw.replaceAll('\\\n', '') : raw; // in "…" bash joins the lines
  return end < 0 || (c === '"' && /[\\$`]/.test(text)) ? null : { text, quoted: true, next: end + 1 };
}
// At a newline: skip the contents of the heredocs of this line. Without an end word nothing is skipped (splitHeredocs()
// already took the contents out). A search that finds none runs to the end of the text, so there is a limit to those.
const MISSING_MAX = 50;
function skipDocs(scan) {
  const lineEnd = scan.i;
  for (const { word, tabs, plain, ...doc } of scan.docs) {
    const from = scan.i + 1, [end, next] = endLine(scan.s, from, word, tabs, doc.quoted);
    if (end >= 0) {
      if (plain) scan.heredocs.push({ ...doc, lineEnd, from, end, next });
      scan.i = next - 1;
    } else if (++scan.missing > MISSING_MAX) { scan.failed = NOT_FOLLOWED; break; }
  }
  scan.docs = [];
}
// Where the line that is exactly the end word of a heredoc starts, and what follows it; [-1, -1] if there is none. A line
// that only looks like it (a blank behind the word) does not end it: what follows is still content to bash. With a bare
// end word bash first joins a line that ends in "\" with the next one, so the end word can be split over lines, and the
// line after such a "\" does not end the content.
function endLine(s, from, word, tabs, quoted) {
  while (from <= s.length) {
    let start = from, line = '', n;
    for (;;) {
      n = s.indexOf('\n', start);
      line += s.slice(start, n < 0 ? s.length : n);
      if (quoted || n < 0 || !continues(line)) break;
      line = line.slice(0, -1);
      start = n + 1;
    }
    if ((tabs ? line.replace(/^\t+/, '') : line) === word) return [from, n < 0 ? s.length : n + 1]; // nosemgrep: regex_dos — anchored, one character
    if (n < 0) break;
    from = n + 1;
  }
  return [-1, -1];
}
// An odd number of backslashes at the end: the last one takes the newline away.
function continues(line) {
  let n = 0;
  while (line[line.length - 1 - n] === '\\') n++;
  return n % 2 === 1;
}
// The commands in the text of a heredoc with a bare end word: there only \, $ and ` are special, quotes are not.
export function docCommands(text) {
  const commands = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    const tick = text[i] === '`', j = afterContinuation(text, i + 1);
    if (!tick && !(text[i] === '$' && '({['.includes(text[j] ?? 'x'))) continue;
    const end = tick ? closeMark(text, i, '`') : closeOf(text, j, true, commands);
    if (tick || end < 0) commands.push(tickCommands(text.slice(i + 1, end < 0 ? text.length : end), tick));
    if (end < 0) break;
    i = end;
  }
  return commands;
}
