// The target analysis of a Bash command: a text into parts, a part into its command, and from there the kinds of command in
// lib/target/commands.js, which come back here for a command inside a command.
import { config } from '../config.js';
import { SELF_NAME, SERIAL, NAME_IN_SCRIPT, MCP, SELF_HOST, table, loadMachines, machineOfHost } from './machines.js';
import { INTERPRETER, SHELL, baseName, isSystemdProgram, parse, splitHeredocs, substitutions, takeRedirections } from './shell.js';
import { hasOption, valuesOf } from './options.js';
import { readPrefixes, skipPrefixes } from './prefixes.js';
import { expandWords, firstVariable, loopVariable, resolvePath, shellStates, withValue } from './variables.js';
import { envSplit, inlineCode, networkCode, toOtherMachine } from './outbound.js';
import { addMachine, clean, hostTarget, labels, newFindings, safetyNet, unsure } from './labels.js';
import { L, F, OWN_STATE } from './label-words.js';
import { commandChangesState, toolChangesState } from './own-state.js';
import { isTextProgram } from './text-programs.js';
import { harmless, writesFile } from './local-work.js';
import { plantedProgram } from './planted.js';
import { launcherSets, leavesSetting, unknownSetting } from './environment.js';
import { rootOwned } from './declared.js';
import { NAME_MAX, PART_WORK, TEXT_WORK, VIA_MAX, WORD_WORK, SCRIPT_WORK, doubt, hasVariable, inOwnShell, inRemote, startState, changesState, tooMuch, watchesState, worksHere } from './context.js';
import { noteFiles, noteWritten, scriptText } from './files.js';
import { REDEFINES, UNKNOWN_INPUT, commandsFromInput, fromHere, outputOf, ownInput, withInput } from './input.js';
import { isShellScript, ownScript } from './scripts.js';
import { heredocTarget } from './heredocs.js';
import { TEXT, addSerial, guestWord, looseArguments } from './addresses.js';
import { COMMAND_KINDS, LAUNCHER, PROXMOX, environment, sshTarget, systemdTarget } from './commands.js';
import { sshHost, sshName } from './ssh-config.js';
import { browserHost } from '../browser-tool.js';
import { opensSocket, shellCommand, urlHost, worksLocally } from './tools.js';

const SCRIPT_START_MAX = 10;
const DEV_TCP = /\/dev\/(?:tcp|udp)\/([^/\s'"]+)/g;


// runs: the commands bash runs to make the words of a part; maybe: what looks like one in a quoted word, because the program that
// gets the word may still run it (sh -c '…'). Not when that program takes it as text (grep '`') or as code of its own, or for x='…'.
const BACKTICK_IS_TEXT = /^(?:python[\d.]*|node|nodejs|deno|bun)$/;
function commandsInside(w) {
  const runs = new Set(w.commands), maybe = new Set(), c = w[skipPrefixes(w)];
  if (c === undefined || (TEXT.has(c) && !isTextProgram(c)) || BACKTICK_IS_TEXT.test(baseName(c))) return { runs, maybe }; // nosemgrep: regex_dos — anchored literals
  for (const x of w) if (/\$\(|`|\$\{[ \t\n|]/.test(x)) for (const s of substitutions(x)) if (!runs.has(s)) maybe.add(s);
  return { runs, maybe };
}
function runInside(w, state, acc, d) {
  const { runs, maybe } = commandsInside(w), { guessing } = acc;
  inOwnShell(acc, () => {
    for (const s of runs) analysis(s, acc, d + 1, { state });
    acc.guessing = true;
    for (const s of maybe) analysis(s, acc, d + 1, { state });
  });
  acc.guessing = guessing;
}

// What xargs adds stands for anything: in place of its replacement text, otherwise behind the last word.
function withXargs(w, prefixes) {
  const xargs = prefixes.find(({ name }) => name === 'xargs');
  if (!xargs) return w;
  const replace = xargs.options.find(({ name }) => ['I', 'i', 'replace'].includes(name));
  return replace ? w.map((x) => x.replaceAll(replace.value || '{}', '$(xargs)')) : [...w, '$(xargs)'];
}

// One command: its words with what bash fills in. soft: only a possible start of a command (an argument of a launcher), so a
// command that cannot be seen is not reported, the caller reports the whole. input: what a pipe brings in.
// → what is needed to follow its output, and whether its work on this machine is counted.
/** @typedef {{ c: string, a: string[], input: import('./input.js').Input | undefined, counted: boolean, installed?: boolean, state?: import('./variables.js').ShellState }} PartResult
 *   installed: only root can change the program; state: the one its arguments are read in, when that is another folder (env -C) */
/** @typedef {{ soft?: boolean, named?: boolean, input?: import('./input.js').Input }} PartOptions named: the word is the file name of a script */
/**
 * @param {import('./shell.js').ShellWords} w0 @param {import('./variables.js').ShellState} state @param {any} acc @param {number} d
 * @param {PartOptions} [options] @returns {PartResult}
 */
function part(w0, state, acc, d, options = {}) {
  /** @type {PartResult} */
  const nothing = { c: '', a: [], input: undefined, counted: true };
  if (tooMuch(acc, d, PART_WORK + w0.length * WORD_WORK)) return nothing;
  const { words: w1, redirections: found } = takeRedirections(w0), loop = loopVariable(w0, state);
  if (loop && (!harmless(w1) || found.some(({ op }) => op.includes('>')))) { // the same command for each value
    const [name, values] = loop, results = values.map((value) => part(w0, withValue(state, name, value), acc, d, options));
    return { ...nothing, a: ['$'], c: results[0].c, counted: results.every((r) => r.counted) };
  }
  runInside(w0, state, acc, d);
  const words = expandWords(w1, state), redirections = found.map((r) => ({ ...r, to: expandWords(r.target, state).join(' ') }));
  // bash network redirection </dev/tcp/host/port, also without a command.
  for (const x of [...words, ...redirections.map(({ to }) => to)]) for (const r of x.matchAll(DEV_TCP)) hostTarget(r[1], acc, '/dev/tcp');
  const result = { ...nothing, input: ownInput(redirections, state, acc) ?? options.input ?? acc.stdin };
  withInput(acc, result.input, () => Object.assign(result, behindPrefixes(words, state, acc, d, options)));
  if (!options.soft && !result.counted && !harmless(w1)) worksHere(acc);
  if (watchesState(acc)) {
    const written = redirections.filter((r) => writesFile(r, r.to)).map(({ to }) => to), inputs = redirections.filter(({ op }) => op === '<' || op === '<>').map(({ to }) => to), heredoc = redirections.some(({ op }) => op === '<<' || op === '<<-');
    if (commandChangesState({ c: '', a: [], written, ...placeOf(state) }) || commandChangesState({ c: result.c, a: result.a, inputs, ...placeOf(result.state ?? state), stdin: heredoc ? '' : null })) changesState(acc);
  }
  noteRedirections(redirections, result, state, acc);
  if (result.c) noteFiles(result, result.state ?? state, acc);
  return result;
}
// These run in the shell itself: what they export stays. Every other command only hands its settings to what it starts.
const SAME_SHELL = new Set(['eval', 'source', '.']);
// Where a command runs, undefined: the work folder. lost: after a cd to a folder that is not known.
/** @param {import('./variables.js').ShellState} state */
const placeOf = ({ cwd, guess }) => ({ cwd: cwd === null ? guess ?? undefined : cwd, lost: cwd === null && !guess });
// env -C folder, sudo -D folder: the command runs there.
function inFolderOf(prefixes, state) {
  const folders = prefixes.flatMap((p) => (p.name === 'env' || p.name === 'sudo' ? valuesOf(p, p.name === 'env' ? 'C' : 'D', 'chdir').slice(-1) : [])); // the last one counts
  if (!folders.length) return state;
  let { cwd } = state;
  for (const dir of folders) cwd = hasVariable(dir) ? null : resolvePath(dir, cwd);
  return { ...state, cwd, guess: null };
}
// The command behind the words in front of it (sudo, env, FOO=1); nothing when there is none. A setting that is not known makes
// a target that is found uncertain, and an installed script too: what that does with it is not looked at.
function behindPrefixes(words, outerState, acc, d, { soft = false, named = false }) {
  const { at, prefixes, assignments, unknown } = readPrefixes(words), state = inFolderOf(prefixes, outerState);
  environment(assignments, outerState, acc, d);
  if (prefixes.some((p) => p.name === 'env' && hasOption(p, 'S', 'split-string'))) unsure(acc, 'text', L.envS);
  if (unknown && !soft) doubt(acc, L.option);
  if (at < words.length) {
    const { environment: outer, folder, hits } = acc;
    const changed = !acc.trusted && (outer || assignments.some(unknownSetting) || (LAUNCHER.has(baseName(words[at])) && launcherSets(words)));
    acc.environment = changed;
    acc.folder = state;
    const result = command(withXargs(words.slice(at), prefixes), state, acc, d, { soft, named });
    if (changed && (acc.hits !== hits || (result.installed && isShellScript(words[at], { state, acc, d })))) unsure(acc, 'text', L.environment);
    if (!SAME_SHELL.has(result.c)) acc.environment = outer;
    acc.folder = folder;
    return state === outerState ? result : { ...result, state };
  }
  if (prefixes.some((p) => p.name === 'sudo' && hasOption(p, 'i', 's', 'login', 'shell'))) commandsFromInput(acc, d); // sudo -s
  return {};
}
// Files that a redirection writes, and a serial console behind one.
function noteRedirections(redirections, result, state, acc) {
  for (const r of redirections) {
    const console = SERIAL.some(([, re]) => re.test(r.to)); // nosemgrep: regex_dos — escaped device names
    if (console) addSerial([r.to], acc);
    if (console || !writesFile(r, r.to)) continue;
    worksHere(acc);
    noteWritten(r.to, r.fd === '' || r.fd === '1' ? outputOf(result, state, acc) : null, state, acc, { append: r.op === '>>', sure: !acc.redefined });
  }
}

// The command itself, without what stands in front of it.
function command([word, ...a], state, acc, d, { soft, named }) {
  const c = baseName(word), result = { c, a, counted: true };
  if (/^\$(?:[*@]|\d|\{\d\})$/.test(word) && acc.scriptArgs) { scriptArgCommands(acc, d); return result; } // nosemgrep: regex_dos — anchored
  if (cannotBeSeen(word)) {
    const name = firstVariable(word) ?? (hasVariable(word) || acc.inFile ? '$(…)' : clean(word, NAME_MAX)); // what a file holds stays out of the label
    if (!soft || /^\{.*,/.test(word)) doubt(acc, F.commandFrom(name)); // nosemgrep: regex_dos — anchored, on one shell word
    return result;
  }
  const installed = named ? null : commandSelf({ c, word, a, state, acc, d }, soft);
  const remote = isSystemdProgram(c) && systemdTarget(c, a, acc, d);
  const kind = COMMAND_KINDS.find(([test]) => test(c));
  if (named && kind) return result;
  const hits = acc.hits;
  let counted = false;
  if (kind) counted = kind[1]({ c, word, a, state, acc, d }) === true; else looseArguments(c, a, acc);
  // An installed program that goes to another machine does its work there.
  const worksThere = installed !== null && (acc.hits !== hits || installed === 'goes');
  return { ...result, installed: installed !== null, counted: (counted || remote || worksThere) && !isOwnProgram(word, state, acc) };
}
// A program that others than root can put there, also under the name of a known one (/tmp/x/ssh pve): it can do anything here.
function isOwnProgram(word, state, acc) {
  if (acc.remote || acc.local) return false;
  return word.includes('/') ? !rootOwned(resolvePath(word, state.cwd) ?? '') : plantedProgram(word);
}
// A command from a variable, a pattern (/usr/bin/ss?) or braces ({ssh,host}); [ and [[ are commands.
const cannotBeSeen = (word) => hasVariable(word) || (/[*?[{]/.test(word) && !/^\[\[?$/.test(word)); // nosemgrep: regex_dos — one character
// What the command itself says: a serial console, a machine in its name, an own script it runs.
// → 'goes' when an installed program goes to another machine by its name or its text, 'installed' when it does not, null for
// everything that is not such a program.
function commandSelf({ c, word, a, state, acc, d }, soft) {
  const hits = acc.hits, bare = !word.includes('/');
  if (!TEXT.has(c) || c === 'stty') addSerial(a, acc);
  const named = NAME_IN_SCRIPT.filter(([, re]) => re.test(c.toLowerCase()));
  for (const [m] of named) addMachine(acc, m);
  if (c === 'stty' && acc.hits !== hits) return 'goes';
  if (TEXT.has(c) || PROXMOX.has(c) || INTERPRETER.test(c) || SHELL.test(c) || LAUNCHER.has(c)) return null;
  const seen = acc.o.length;
  const installed = ownScript(word, { state, acc, d }, { bare, args: a, soft }) ?? (bare && (SITE_COMMANDS.has(c) || (named.length && !soft && /^[\w.-]+$/.test(c))) ? 'installed' : null); // nosemgrep: regex_dos — anchored, on one shell word
  if (installed && acc.hits !== hits) namedByArguments(a, seen, acc, d);
  return installed && acc.hits !== hits ? 'goes' : installed;
}
// An installed program that goes to a machine it takes from its arguments (run-on pve 'ls'): the argument says which, and
// what follows it, or comes in on the standard input, are commands for that machine, as with ssh.
function namedByArguments(a, seen, acc, d) {
  if (a.length && a.every((x) => /^(?:-h|--help|--version)$/.test(x))) acc.o.length = seen; // it only shows its usage; nosemgrep: regex_dos — anchored literals
  const at = a.findIndex((x) => !/\s/.test(x) && !x.startsWith('-') && x.split(',').filter((part) => machineWord(part, acc)).length > 0); // nosemgrep: regex_dos — one character
  if (at >= 0) {
    acc.o = acc.o.filter(([kind], i) => i < seen || kind !== 'text');
    const rest = a.slice(at + 1);
    inRemote(acc, () => { if (rest.length) analysis(rest.join(' '), acc, d + 1); else commandsFromInput(acc, d); });
  }
  acc.unknown = acc.o.length > 0;
}
// Counts the machine an argument names (pve, root@pve, ct:113). → false when it names none.
function machineWord(x, acc) {
  if (guestWord(x, acc)) return true;
  const m = machineOfHost(x);
  if (m === null || m === SELF_HOST) return false;
  const name = sshName(x), { host, jumps, hidden } = sshHost(name); // such a program goes there with ssh
  if (host !== name || jumps.length || hidden) sshTarget(x, acc, 'ssh'); else addMachine(acc, m);
  return true;
}
const SITE_COMMANDS = new Set(Object.values(config.target).flatMap((t) => t.commands));
// "$@" or $1 as the command inside a script: every possible start (after shift) is parsed as a command.
function scriptArgCommands(acc, d) {
  const args = acc.scriptArgs;
  for (let i = 0; i < Math.min(args.length, SCRIPT_START_MAX); i++) analysis(args.slice(i).join(' '), acc, d + 1);
}

const pipedInto = (w) => [...(w.ops ?? [])].reverse().find((op) => op === '|' || op === '&&' || op === '||') === '|';
// Input for a whole group ({ …; } <f, … | while read x; do …) can reach every command in it.
function groupInput(parts) {
  return parts.some((w, k) => {
    if (w.redirects && takeRedirections(w).words.length === 0) return true;
    return pipedInto(w) && (w.scope !== parts[k - 1]?.scope || /^(?:while|until|for|if|case|select)$/.test(w[0]));
  });
}
// Whole command text: heredocs separately, then each part. Depth limits the nesting (ssh in ssh in bash -c …). state: the
// variables of the text around it, for a text that the same shell runs.
function analysis(cmd, acc, d = 0, { state = startState(acc) } = {}) {
  cmd = String(cmd);
  if (tooMuch(acc, d, cmd.length * TEXT_WORK)) return;
  const { bare, docs, unfollowed } = splitHeredocs(cmd);
  for (const doc of docs) acc.docs.set(doc.id, doc);
  acc.redefined ||= REDEFINES.test(cmd); // nosemgrep: regex_dos — literal words
  const parts = parse(bare);
  // Cannot be parsed to the end, or a heredoc is not followed (its content can put the quotes out of step, which hides what
  // comes after it): also the strict mention check; bash does run the lines before it.
  if (parts.open || unfollowed) {
    for (const m of table.machines) if (m.test.test(cmd)) addMachine(acc, m.name); // nosemgrep: regex_dos — machine patterns built from escaped addresses and names, measured linear
    if (unfollowed || parts.open === 'unknown' || toOtherMachine(cmd)) safetyNet(cmd, acc, L.open);
    worksHere(acc);
  }
  acc.environment ||= !acc.trusted && parts.some(leavesSetting); // also for what stands before it: a loop comes back there
  const stateAt = shellStates(parts, bare, { outer: state, args: acc.scriptArgs, isLocal: !acc.remote, movesFolder: (words, at) => movesFolder(words, at, acc, d) });
  const { folder } = acc;
  withInput(acc, groupInput(parts) ? UNKNOWN_INPUT : acc.stdin, () => {
    let before = null, last = state;
    parts.forEach((w, k) => {
      last = stateAt(k);
      acc.folder = last;
      if (w.pattern) { runInside(w, last, acc, d); return; }
      const from = before, at = last, sameGroup = w.scope === parts[k - 1]?.scope;
      const piped = { text: fromHere(acc, () => (from && sameGroup && !acc.redefined ? outputOf(from, at, acc) : null)), doc: from?.input?.doc };
      before = part(w, last, acc, d, { input: pipedInto(w) ? piped : undefined });
    });
    for (const doc of docs) heredocTarget(doc, acc, d, last);
  });
  acc.folder = folder;
}
// Is there a cd in the text that source or eval runs in this shell? Yes as well when the text cannot be read.
/** @param {string[]} words */
function movesFolder([c = '', ...a], state, acc, d) {
  if (acc.remote || tooMuch(acc, d, SCRIPT_WORK)) return true;
  const text = c === 'eval' ? a.join(' ') : scriptText(a[0] ?? '', state, acc);
  return text === null || /\b(?:cd|pushd|popd)\b/.test(text); // nosemgrep: regex_dos — literal words
}

// #129: a browser visit goes to the host of its URL: a known machine, Steward itself, or an uncertain internet host. So does
// a WebSocket (#658).
function pageTarget(host, via) {
  loadMachines();
  const acc = newFindings();
  hostTarget(host.includes(':') ? `[${host}]` : host, acc, via); // an IPv6 address, or its first colon would start a port
  const names = [...acc.m];
  if (acc.unknown) names.push(...labels(acc));
  return names.length ? names.join(' + ') : SELF_NAME;
}
// Monitor with a WebSocket; the CLI takes no command next to it, but one that is there counts.
function socketTarget(input) {
  const page = pageTarget(urlHost(input.ws.url), 'WebSocket');
  return input.command ? [...new Set([...page.split(' + '), ...commandTarget(String(input.command)).split(' + ')])].join(' + ') : page;
}
export function targetMachine(tool, input = {}) {
  const page = browserHost(tool, input);
  if (page !== null) return pageTarget(page, 'browser');
  if (tool.startsWith('mcp__')) {
    const server = tool.split('__')[1];
    return MCP[server] || F.mcp(clean(server));
  }
  if (tool === 'WebFetch' || tool === 'WebSearch') return 'internet';
  if (opensSocket(tool, input)) return socketTarget(input);
  const command = shellCommand(tool, input);
  if (command !== null) return commandTarget(command);
  if (toolChangesState(tool, input)) return OWN_STATE;
  return worksLocally(tool, input) ? SELF_NAME : F.tool(clean(tool)); // a label: no rule ever fits a tool Steward cannot place
}
// The machines a shell command ends up on.
function commandTarget(cmd) {
  loadMachines();
  const acc = { ...newFindings(), run: { analysis, part }, docs: new Map(), written: new Map(), seen: new Map(), installed: new Map(), stdin: undefined, pipes: 0, scriptArgs: null, trusted: false, inFile: false, ownState: false };
  analysis(cmd, acc);
  // Safety net: what the strict check sees as going out and the analysis could not place anywhere stays uncertain.
  if (!acc.m.size && !acc.unknown && toOtherMachine(cmd)) {
    const interpreter = inlineCode(cmd);
    const label = interpreter && networkCode(cmd) ? F.localNetwork(clean(interpreter, VIA_MAX)) : envSplit(cmd) ? L.envS : L.nothing;
    safetyNet(cmd, acc, label);
  }
  const names = table.machines.map((m) => m.name).filter((n) => acc.m.has(n));
  // This machine is named next to another one or a host outside the list; a target that cannot be seen may be anything already.
  if (acc.local && (names.length || acc.o.some(([kind]) => kind !== 'text'))) names.unshift(SELF_NAME);
  if (acc.ownState) names.push(OWN_STATE);
  if (acc.unknown) names.push(...labels(acc));
  return names.length ? names.join(' + ') : SELF_NAME;
}
