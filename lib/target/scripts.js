// Own scripts. Whatever in this command goes to a file as fixed text (cat > f <<EOF, tee f, echo … > f) or is on local disk,
// and is then executed, is parsed as well. Inside ssh/pct exec only the texts written there or here (a path on another
// machine is not the local file).
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { OWN_BIN_DIR } from '../paths.js';
import { NAME_IN_SCRIPT } from './machines.js';
import { SHELL, baseName } from './shell.js';
import { fillVars, firstVariable, resolvePath } from './variables.js';
import { addMachine, clean } from './labels.js';
import { F } from './label-words.js';
import { rootOwned, targetVars, trustedDeclarations } from './declared.js';
import { NAME_MAX, SCRIPT_WORK, analysis, doubt, hasVariable, tooMuch } from './context.js';
import { STDIN_FILE, diskText, exists, filePlace, fileText, placeKey } from './files.js';
import { commandsFromInput, withInput } from './input.js';
import { codeTargets } from './code.js';

const OWN_FOLDERS = ['/usr/local/sbin', '/usr/local/bin', OWN_BIN_DIR];
const UNIT_FOLDERS = ['/etc/systemd/system', '/usr/local/lib/systemd/system'];
// Run the text of a script file: → 'installed' when only root can change it and it goes where its name or its text says.
// interp: the interpreter named on the command line; bare: a command name without a path (looked up in OWN_FOLDERS).
/** @typedef {{ interp?: string | null, bare?: boolean, args?: string[], soft?: boolean }} ScriptOptions */
/** @param {string} filePath @param {{ state: any, acc: any, d: number }} context @param {ScriptOptions} [options] @returns {'installed' | null} */
export function ownScript(filePath, context, options = {}) {
  const { acc, d } = context, { interp = null, bare = false } = options;
  if (interp && STDIN_FILE.test(filePath)) { if (SHELL.test(interp)) commandsFromInput(acc, d); return null; }
  if (/[*?]/.test(filePath) && interp && !acc.remote && !hasVariable(filePath)) return scriptFiles(filePath, context, options);
  if (hasVariable(filePath) ? !acc.written.has(placeKey(filePath, acc)) : /^[<{]|[*?]/.test(filePath)) { // a script that is not known; nosemgrep: regex_dos — one character
    if (!acc.remote) doubt(acc, F.commandFrom(firstVariable(filePath) ?? '$(…)'));
    return null;
  }
  const file = (bare ? installedPath(filePath, acc, d) : namedPath(filePath, context)) ?? null;
  return acc.tooMuch ? null : knownScript(filePath, file, context, options);
}
/** @param {string} filePath @param {string | null} file @param {any} context @param {ScriptOptions} options @returns {'installed' | null} */
function knownScript(filePath, file, context, options) {
  const { acc } = context, said = (file ?? filePath).toLowerCase(), named = namesIn(said);
  for (const m of named) addMachine(acc, m); // <home>/checkmk/x.py → Checkmk
  const installed = !acc.remote && file && rootOwned(file) ? 'installed' : null;
  if (installed && namesIn(baseName(said)).length) return installed; // an installed site script with a target word in its name: the name says it all
  scriptTargets({ filePath, file, installed, named: named.length > 0 }, context, options);
  return installed;
}
const namesIn = (text) => NAME_IN_SCRIPT.filter(([, re]) => re.test(text)).map(([m]) => m); // nosemgrep: regex_dos — escaped literal words on a path
function scriptTargets({ filePath, file, installed, named }, { state, acc, d }, { interp = null, bare = false, args = [], soft = false }) {
  const { text, sure } = file ? fileText(file, state, acc) : { text: null, sure: true };
  if ((text === null || (!sure && !isCode(text, interp))) && !bare && !soft && !named) unreadable(filePath, file, { state, acc }, interp);
  if (text === null) return; // a text that is only about right still says where it went before
  if (text.includes('\0') || acc.seen.get(file) === text) return;
  acc.seen.set(file, text);
  runScript({ text, file, name: baseName(filePath), interp, args, installed, named }, acc, d);
}
// The place a path names; each one costs a look at the disk.
const namedPath = (filePath, { state, acc, d }) => (tooMuch(acc, d, SCRIPT_WORK) ? null : filePlace(filePath, state));
// Where a command without a path stands in OWN_FOLDERS, undefined when it is no own script.
function installedPath(name, acc, d) {
  if (acc.remote) return undefined;
  if (!acc.installed.has(name)) acc.installed.set(name, tooMuch(acc, d, SCRIPT_WORK) ? undefined : OWN_FOLDERS.map((m) => `${m}/${name}`).find(exists));
  return acc.installed.get(name);
}
// node test-*.mjs: every file the pattern names, as far as the folder is known and it is not too much to read.
const PATTERN_FILES_MAX = 60;
function scriptFiles(pattern, { state, acc, d }, options) {
  const full = resolvePath(pattern, state.cwd), folder = path.dirname(full ?? '/');
  let names = null;
  try { names = full === null || /[*?[]/.test(folder) ? null : readdirSync(folder).filter((n) => path.matchesGlob(n, path.basename(full))); } catch { /* no such folder */ }
  if (!names?.length || names.length > PATTERN_FILES_MAX) { doubt(acc, F.script(clean(path.basename(pattern), NAME_MAX))); return null; }
  for (const n of names) ownScript(`${folder}/${n}`, { state, acc, d }, options);
  return null;
}
// Is this program a shell script that is read from the local disk? Those read files with settings, which are shell text too.
export function isShellScript(word, { state, acc, d }) {
  const file = word.includes('/') ? namedPath(word, { state, acc, d }) : installedPath(word, acc, d), text = file ? diskText(file) : null;
  return text !== null && !text.includes('\0') && !isCode(text, null);
}
// Is the script code for an interpreter, not for a shell? By the program that runs it, or its first line.
function isCode(text, interp) {
  const head = text.slice(0, text.indexOf('\n') >>> 0);
  return interp ? !SHELL.test(interp) : /^#!/.test(head) && !/\b(ba|z|da|k)?sh\b/.test(head); // nosemgrep: regex_dos — literals, on the first line
}
function runScript({ text, file, name, interp, args, installed, named }, acc, d) {
  const declared = acc.remote ? null : trustedDeclarations(file, text);
  const outer = { scriptArgs: acc.scriptArgs, trusted: acc.trusted, inFile: acc.inFile };
  acc.scriptArgs = args; // "$*", "$@" and $1 in the script are these arguments
  acc.trusted = outer.trusted || Boolean(installed);
  acc.inFile = true;
  try {
    const known = declared && targetVars();
    if (declared) for (const cmd of declared) analysis(fillVars(cmd, { value: (n) => known[n] }), acc, d + 1); // #235: a root-owned script says where it goes; its body is not parsed
    else if (isCode(text, interp)) codeTargets(text, acc, { via: name, script: true, named });
    else withInput(acc, acc.stdin, () => analysis(text, acc, d + 1));
  } finally { Object.assign(acc, outer); }
}
// A script that will run but cannot be read: written by this command in a way that cannot be followed, in a folder that is not
// known, not there yet, or too large; a program is no script. A relative path counts from the work folder: every command of
// the CLI starts there (lib/cli.js, #664). guessing: only text that looks like a command (sed 's/`a.js`/b/'), so
// there a relative path has to come behind a cd.
function unreadable(filePath, file, { state, acc }, interp) {
  if (acc.remote || (acc.guessing && !/^(?:\/|~\/)/.test(filePath) && typeof state.cwd !== 'string')) return; // nosemgrep: regex_dos — anchored literals
  if (file === null || acc.written.has(placeKey(file, acc)) || (interp ? !isFolder(file) : !exists(file))) doubt(acc, F.script(clean(baseName(filePath), NAME_MAX)));
}
const isFolder = (file) => { try { return statSync(file).isDirectory(); } catch { return false; } };

// systemctl start/restart of an own unit: the name (vzdump-naar-<target>.service) and the ExecStart lines count.
export function unitTargets(units, acc, d) {
  for (const u0 of units) {
    const u = /\.\w+$/.test(u0) ? u0 : `${u0}.service`;
    const named = NAME_IN_SCRIPT.filter(([, re]) => re.test(u.toLowerCase()));
    for (const [m] of named) addMachine(acc, m);
    if (acc.remote || named.length) continue;
    const text = UNIT_FOLDERS.map((folder) => diskText(`${folder}/${u}`)).find((t) => t !== null);
    for (const r of (text ?? '').matchAll(/^Exec(?:Start|StartPre|StartPost|Stop)=[-@:+!]*(.+)$/gm)) analysis(r[1], acc, d + 1);
  }
}
