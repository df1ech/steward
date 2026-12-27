// The files a command text writes and runs: what is in them after each command, or on the local disk.
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { firstVariable, resolvePath } from './variables.js';
import { baseName } from './shell.js';
import { programText } from './text-programs.js';
import { hasVariable } from './context.js';
import { TEXT } from './addresses.js';

const SCRIPT_MAX = 256 * 1024;
export const STDIN_FILE = /^(?:-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/;
export const placeKey = (file, acc) => `${acc.remote ? 'remote' : 'here'}:${file}`;
// The file a word names. A path that starts with the output of one command (T=$(mktemp -d); … $T/x) is the same file each time
// it is used, although it is not known which; one with a variable that is not certain is not.
// When the folder is not certain, the likely one is used, when there is one.
export const filePlace = (file, state) => (hasVariable(file) ? (firstVariable(file) ? null : file) : resolvePath(file, state.cwd) ?? resolvePath(file, state.guess ?? null));
// Remember what a file holds after this part; text null: it changed, but how cannot be seen. sure: false when the text is only
// about right (a program changed the file); that will do for code, which is judged roughly anyway, not for a shell script.
export function noteWritten(file, text, state, acc, { append = false, sure = true } = {}) {
  const full = filePlace(file, state);
  if (full === null) return;
  const key = placeKey(full, acc);
  if (append && text !== null) { const old = scriptText(file, state, acc); text = old === null && acc.written.has(key) ? null : `${old ?? ''}\n${text}`; }
  acc.written.set(key, { text, sure });
}
// → the text of a file, as this command left it or from the local disk; null when it cannot be read.
export function fileText(file, state, acc) {
  const full = filePlace(file, state);
  if (full === null) return { text: null, sure: true };
  const written = acc.written.get(placeKey(full, acc));
  if (written) return written;
  if (acc.remote) { // copied there by scp, perhaps: the text written here under the same name
    for (const [k, found] of acc.written) if (found.text !== null && baseName(k) === baseName(full)) return found;
    return { text: null, sure: true };
  }
  return { text: path.isAbsolute(full) ? diskText(full) : null, sure: true };
}
export function scriptText(file, state, acc) {
  const { text, sure } = fileText(file, state, acc);
  return sure ? text : null;
}
export function diskText(file) {
  if (/^\/(?:proc|sys|dev)\//.test(file)) return null; // reading one of these can wait forever
  try {
    const s = statSync(file);
    return s.isFile() && s.size <= SCRIPT_MAX ? readFileSync(file, 'utf8') : null;
  } catch { return null; /* does not exist or is not readable */ }
}
export const exists = (file) => { try { return statSync(file).isFile(); } catch { return false; } };

// Files a command changes by name, for a script that runs later in the same text.
const LEAVES_FILES = /^(?:chmod|chown|chgrp|touch|mkdir|rm|ls|cat|stat|test|\[|shellcheck|bash|sh|dash|zsh|source|\.|echo|printf|cd|grep|head|tail|wc|diff|file|less|readlink|realpath|dirname|basename|git|scp|rsync|ssh|sudo)$/;
const EDITS_IN_PLACE = /^(?:-[nErsuz]*i|--in-place)/;
export function noteFiles({ c, a, input }, state, acc) {
  const files = a.filter((x) => !x.startsWith('-') && !hasVariable(x)), fromInput = () => (input ? input.text() : null);
  if (c === 'tee') for (const f of files) noteWritten(f, fromInput(), state, acc, { append: a.includes('-a') });
  else if (c === 'dd') noteWritten(a.find((x) => x.startsWith('of='))?.slice(3) ?? '/dev/null', a.some((x) => x.startsWith('if=')) ? null : fromInput(), state, acc);
  else if (/^(?:cp|mv|install|ln)$/.test(c) && files.length === 2) noteWritten(files[1], scriptText(files[0], state, acc), state, acc); // nosemgrep: regex_dos — anchored literals
  else if (c === 'sed') { if (a.some((x) => EDITS_IN_PLACE.test(x))) noteChanged(files, programText(c, a, () => null), state, acc); } // nosemgrep: regex_dos — anchored, on one shell word
  else if (!LEAVES_FILES.test(c) && !TEXT.has(c)) noteChanged(files, { edits: [], texts: [] }, state, acc); // nosemgrep: regex_dos — anchored literals
}
// These files may have changed; edits, texts: what sed replaced and put in, as far as it stands in its script.
/** @param {string[]} files @param {{ edits: [string, string][], texts: string[] }} change @param {any} state @param {any} acc */
function noteChanged(files, { edits, texts }, state, acc) {
  for (const f of files) {
    if (!f.includes('/') && !/\.\w+$/.test(f)) continue; // nosemgrep: regex_dos — anchored, on one shell word
    let { text } = fileText(f, state, acc);
    if (text !== null) for (const [from, to] of edits) text = text.replaceAll(from, to);
    noteWritten(f, text === null ? null : [text, ...texts].join('\n'), state, acc, { sure: false });
  }
}
