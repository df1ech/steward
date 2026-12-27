// Heredoc content that no shell or interpreter read by itself: who gets it, and is it commands, code or data?
import { INTERPRETER, SHELL, baseName, parse, sshShare, sshpassOptions } from './shell.js';
import { skipPrefixes } from './prefixes.js';
import { docCommands } from './shell-scan.js';
import { inputText } from './text-programs.js';
import { commandChangesState, isSqliteCommand } from './own-state.js';
import { analysis, changesState, firstCommand, tooMuch, watchesState } from './context.js';
import { codeTargets } from './code.js';
import { runProgramText } from './input.js';

const STDIN_MAX_DEPTH = 4;
export const isGuestExec = (c, a) => (c === 'pct' && a[0] === 'exec') || (c === 'qm' && a[0] === 'guest' && a[1] === 'exec');
export const guestCommand = (c, a) => { const s = a.indexOf('--'); return s >= 0 ? a.slice(s + 1) : a.slice(c === 'pct' ? 2 : 3); };

// Where does the standard input of this command go when no shell or interpreter reads it itself: 'shell' (commands), 'code'
// (interpreter) or 'data'.
function stdinKind(w, d = 0) {
  if (d > STDIN_MAX_DEPTH) return 'shell';
  const k = skipPrefixes(w);
  if (k >= w.length) return 'data';
  const c = baseName(w[k]), a = w.slice(k + 1).filter((x) => !/^\d*[<>]/.test(x));
  if (SHELL.test(c)) {
    const i = a.findIndex((x) => /^-\w*c\w*$/.test(x));
    if (i < 0) return 'shell';
    const inside = firstCommand(a[i + 1] || '');
    return inside ? stdinKind(inside, d + 1) : 'data';
  }
  if (['ssh', 'sshpass', 'autossh', 'mosh'].includes(c)) return sshStdin(c, a, d);
  if (isGuestExec(c, a)) return stdinKind(guestCommand(c, a), d + 1);
  if (['eval', 'source', '.', 'xargs', 'parallel', 'at', 'batch', 'expect'].includes(c)) return 'shell';
  if (INTERPRETER.test(c)) return 'code';
  return argumentStdin(a, d);
}
function sshStdin(c, a, d) {
  if (c === 'sshpass') return stdinKind(a.slice(sshpassOptions(a)), d + 1);
  const { rest } = sshShare(a, c);
  const inside = rest.length ? firstCommand(rest.join(' ')) : null;
  return inside ? stdinKind(inside, d + 1) : 'shell';
}
// An argument that is itself a command (su - x -c "bash -s", runuser -c '…', docker exec x sh -c '…'), or an unknown
// program with a shell as argument (docker exec -i x sh, chroot /m bash, lxc-attach -- bash …).
function argumentStdin(a, d) {
  for (const x of a) {
    if (!/\s/.test(x)) continue;
    const inside = parse(x);
    const s = inside.length && !inside.open ? stdinKind(inside[0], d + 1) : 'shell';
    if (s !== 'data') return s;
  }
  if (a.some((x) => SHELL.test(baseName(x)) || ['ssh', 'pct', 'qm'].includes(x))) return 'shell';
  if (a.some((x) => INTERPRETER.test(baseName(x)))) return 'code';
  return 'data';
}
// The line of a heredoc with the marker taken out, and the index of the part the heredoc belongs to.
function heredocLine(doc) {
  const head = doc.line.slice(0, doc.pos);
  return { parts: parse(`${head} ${doc.line.slice(doc.pos + doc.marker.length)}`), before: parse(head).length };
}
// The SQL that sqlite3 gets this way.
function sqlChangesState(w, stdin, state) {
  const k = skipPrefixes(w);
  return isSqliteCommand(w[k] ?? '') && commandChangesState({ c: 'sqlite3', a: w.slice(k + 1), cwd: state.cwd ?? undefined, stdin });
}
export function heredocTarget(doc, acc, d, state) {
  if (tooMuch(acc, d, doc.line.length + doc.content.length)) return;
  if (!doc.quoted) for (const s of docCommands(doc.content)) analysis(s, acc, d + 1, { state }); // bash runs these before the content goes anywhere
  if (doc.used) return;
  const { parts, before } = heredocLine(doc);
  // The part with the heredoc, plus everything it is piped to.
  const pipe = doc.line.includes('|', doc.pos);
  const recipients = parts.slice(Math.max(0, before - 1), pipe ? parts.length : before || 1);
  const kinds = new Set(recipients.map((w) => stdinKind(w)));
  if (parts.open === 'quote') kinds.add('shell'); // a $( may well close on a later line: MSG=$(cat <<EOF
  if (kinds.has('shell')) analysis(doc.content, acc, d + 1);
  if (kinds.has('code')) codeTargets(doc.content, acc, { via: recipients.flat().map(baseName).find((x) => INTERPRETER.test(x)) || 'code' });
  if (watchesState(acc) && recipients.some((w) => sqlChangesState(w, doc.content, state))) changesState(acc);
  for (const w of recipients) runProgramText(inputText(baseName(w[skipPrefixes(w)] ?? ''), doc.content), acc, d);
}
