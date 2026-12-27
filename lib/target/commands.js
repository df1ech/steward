// Per kind of command: where does it go, and is what it does on this machine counted?
import path from 'node:path';
import { HYPERVISOR, PORTS, TMUX, table } from './machines.js';
import { INTERPRETER, SHELL, baseName, sshOptions, sshShare, sshpassOptions, systemdOptions, systemdRemote } from './shell.js';
import { SPEC, hasOption, readOptions, valuesOf } from './options.js';
import { skipPrefixes } from './prefixes.js';
import { NO_STATE, firstVariable, resolvePath } from './variables.js';
import { looksUp, outsideLookups } from './lookups.js';
import { hostOf, isUrl, webRequest } from './outbound.js';
import { WORKDIR } from '../paths.js';
import { addMachine, clean, hostTarget, unsure } from './labels.js';
import { L, F } from './label-words.js';
import { inputText, isTextProgram, programText } from './text-programs.js';
import { choosesProgram } from './local-work.js';
import { GIT_SETTING, HOST_SETTING, PROGRAM_SETTING, PROXY_SETTING, SCRIPT_SETTING } from './environment.js';
import { gitCalls } from './git-calls.js';
import { remoteTargets } from './git-remotes.js';
import { sshHost, sshName } from './ssh-config.js';
import { NAME_MAX, analysis, doubt, hasVariable, firstCommand, inRemote, part, worksHere } from './context.js';
import { STDIN_FILE, exists, placeKey, scriptText } from './files.js';
import { commandsFromInput, readInput, runProgramText } from './input.js';
import { ownScript, unitTargets } from './scripts.js';
import { codeTargets } from './code.js';
import { looseArguments } from './addresses.js';
import { guestCommand, isGuestExec } from './heredocs.js';

export const LAUNCHER = new Set(['tmux', 'screen', 'systemd-run', 'su', 'runuser', 'flock', 'script', 'watch', 'at', 'batch', 'chroot',
  'nsenter', 'unshare', 'docker', 'podman', 'lxc-attach', 'kubectl', 'parallel', 'sg', 'chpst', 'daemonize', 'start-stop-daemon',
  'firejail', 'proxychains', 'proxychains4', 'torsocks', 'tsocks', 'busybox', 'expect', 'cron', 'systemd-cat', 'machinectl', 'run0',
  'strace', 'ltrace', 'perf', 'numactl', 'prlimit', 'setpriv', 'fakeroot', 'dbus-run-session', 'dbus-launch', 'xvfb-run', 'systemd-inhibit', 'cgexec', 'runcon', 'ssh-agent', 'entr',
  'eatmydata', 'faketime', 'rlwrap', 'bwrap']);
export const PROXMOX = new Set(['pct', 'qm', 'pvesh', 'vzdump', 'pvesm', 'pveam', 'pvecm', 'pveum', 'pveversion', 'pve-firewall', 'pvenode',
  'pvesr', 'pvesubscription', 'ha-manager', 'pveceph', 'pvereport', 'pveperf', 'qmrestore', 'pct-restore', 'pvedaemon', 'pveproxy']);
const NETCAT = new Set(['nc', 'ncat', 'netcat', 'socat', 'telnet', 'ftp', 'lftp', 'nmap', 'ssh-keyscan', 'ssh-copy-id']);
const SSH = new Set(['ssh', 'autossh', 'mosh']);
const UNIT_START = /^(start|restart|reload|try-restart|reload-or-restart|try-reload-or-restart)$/;
const NETCAT_VALUE = /^-[psiwqxXeEcgGOTIbBJoFPS]$/;
const SOCAT_ADDRESS = /^(?:tcp|tcp4|tcp6|udp|udp4|udp6|openssl|ssl|tcp-connect|socks\w*|proxy)[\w-]*:(?:[^:]*@)?([^:,]+)(?::([^:,]+))?/i;
const SOCAT_RUNS = /^(?:exec|system|shell):([^,]+)/i;

// Each command kind below gets the words of one command and says where it goes. It returns true when what the command does on
// this machine is already counted (worksHere() where needed); otherwise part() counts the command itself as work here.
/** @typedef {{ c: string, word: string, a: string[], state: import('./variables.js').ShellState, acc: any, d: number }} Command */

function sourceCommand({ a, state, acc, d }) { if (a[0]) return ownScript(a[0], { state, acc, d }, { interp: 'sh', args: a.slice(1) }) !== null; }
function systemctlCommand({ a, acc, d }) {
  const i = a.findIndex((x) => !x.startsWith('-'));
  if (i >= 0 && UNIT_START.test(a[i])) unitTargets(a.slice(i + 1).filter((x) => !x.startsWith('-')), acc, d);
}
// The systemd programs with -H/-M: the machine behind the flag is the target; a container name is never "this machine".
export function systemdTarget(c, a, acc, d) {
  const remote = systemdRemote(a, c), flag = remote?.machine ? '-M' : '-H';
  if (!remote) return false;
  const hits = acc.hits;
  if (remote.machine) hostTarget(remote.value, acc, `${c} ${flag}`); else sshTarget(remote.value, acc, `${c} ${flag}`); // -H goes over ssh
  if (remote.machine && acc.hits === hits) unsure(acc, 'text', F.notInList(clean(`${c} ${flag} ${remote.value}`, NAME_MAX)));
  const { words } = systemdOptions(a, c);
  if (c === 'systemd-run' && words.length) inRemote(acc, () => part(words, NO_STATE, acc, d + 1));
  return true;
}
function proxmoxCommand({ c, a, acc, d }) {
  if (HYPERVISOR) addMachine(acc, HYPERVISOR);
  const id = c === 'qm' && a[0] === 'guest' ? a[2] : a[1];
  if (/^(pct|qm)$/.test(c) && table.guest[id]) addMachine(acc, table.guest[id]);
  const inside = isGuestExec(c, a) ? guestCommand(c, a) : [];
  if (inside.length) inRemote(acc, () => part(inside, NO_STATE, acc, d + 1));
  return HYPERVISOR !== null;
}
// A host that ssh connects to: the settings of the user can make another address of the name, go through another machine or start
// a program here (#743). What ssh does on another machine is up to the settings there. depth: a jump host is such a name too.
const JUMPS_MAX = 5;
export function sshTarget(word, acc, via, { plain = false, depth = 0 } = {}) {
  const name = sshName(word);
  if (acc.remote || plain || !name || hasVariable(name)) { hostTarget(word, acc, via); return; }
  const { host, jumps, hidden } = sshHost(name);
  if (hidden || depth > JUMPS_MAX) { unsure(acc, 'text', L.sshHidden); worksHere(acc); } else for (const h of jumps) sshTarget(h, acc, `${via.split(' ')[0]} -J`, { depth: depth + 1 });
  hostTarget(host === name ? word : host.includes(':') ? `[${host}]` : host, acc, via);
}
function sshCommand({ c, a, acc, d }) {
  const { host, rest, jumps, hidden, local, plain } = sshShare(a, c);
  if (hidden || (c === 'mosh' && hasOption(readOptions(a, SPEC.mosh), 'ssh', 'client'))) unsure(acc, 'text', L.sshHidden);
  for (const h of jumps) sshTarget(h, acc, `${c} -J`, { plain });
  if (local) worksHere(acc);
  if (host === undefined) { unsure(acc, 'text', F.noTarget(c)); return true; }
  const hits = acc.hits;
  sshTarget(host.replace(/^ssh:\/\//, ''), acc, c, { plain });
  if (acc.hits === hits) worksHere(acc); // ssh to this machine itself
  if (rest.length) inRemote(acc, () => analysis(rest.join(' '), acc, d + 1));
  else inRemote(acc, () => commandsFromInput(acc, d)); // the login shell there reads them
  return true;
}
function sshpassCommand({ a, acc, d }) {
  const i = sshpassOptions(a);
  if (i < a.length) return part(a.slice(i), NO_STATE, acc, d + 1).counted;
  unsure(acc, 'text', F.noTarget('sshpass'));
}
// A program that rsync, scp or git starts here to reach the other side: ssh with its options, or something else.
function remoteShell(text, acc, d) {
  const words = firstCommand(text) ?? [], k = skipPrefixes(words);
  if (!SSH.has(baseName(words[k] ?? ''))) { worksHere(acc); analysis(text, acc, d + 1); return; }
  const { host, jumps, hidden, local, plain } = sshShare(words.slice(k + 1));
  if (hidden) unsure(acc, 'text', L.sshHidden);
  for (const h of [...jumps, ...(host === undefined ? [] : [host])]) sshTarget(h, acc, 'ssh', { plain });
  if (local) worksHere(acc);
}
// host of an scp/rsync/sshfs argument (rsync://host/…, host:path), or null for a local path.
function copyHost(x) {
  if (/^(rsync|scp|sftp|ssh):\/\//.test(x)) return hostOf(x);
  return /^(?![/.~-])(?:[^@/\s]*@)?(\[[^\]\s]+\]|[^:/\s]*):/.exec(x)?.[1] ?? null; // nosemgrep: regex_dos — anchored, on one shell word
}
function copyCommand({ c, a, state, acc, d }) {
  const read = readOptions(a, SPEC[c]);
  if (c === 'rsync') rsyncOptions(read, acc, d); else sshCopyOptions(c, read, { state, acc, d });
  const plain = c !== 'rsync' && sshOptions(read.options).plain, daemon = (x) => c === 'rsync' && (/^rsync:/.test(x) || x.includes('::')); // rsync talks to a server of its own there
  const hosts = read.words.map((x, i) => (c === 'sftp' && i === 0 && !copyHost(x) ? hostOf(x) : copyHost(x)));
  hosts.forEach((h, i) => { if (h !== null) sshTarget(h, acc, c, { plain: plain || daemon(read.words[i]) }); });
  const goesOut = hosts.some((h) => h !== null);
  if (!goesOut && c !== 'rsync') unsure(acc, 'text', F.noTarget(c));
  // A copy to here, or a mount, changes this machine; so does an upload that removes its source.
  if (c === 'sshfs' || c === 'sftp' || (goesOut && read.words.length > 1 && hosts.at(-1) === null)) worksHere(acc);
  return goesOut;
}
function rsyncOptions(read, acc, d) {
  for (const text of valuesOf(read, 'e', 'rsh')) remoteShell(text, acc, d);
  for (const h of valuesOf(read, 'files-from').map(copyHost)) if (h) hostTarget(h, acc, 'rsync');
  if (hasOption(read, 'log-file', 'write-batch', 'only-write-batch', 'remove-source-files', 'remove-sent-files')) worksHere(acc);
}
function sshCopyOptions(c, read, { state, acc, d }) {
  const settings = c === 'sshfs' ? read.options.flatMap((o) => (o.name === 'o' ? (o.value ?? '').split(',').map((value) => ({ name: 'o', value })) : [o])) : read.options;
  const { jumps, hidden, plain } = sshOptions(settings);
  if (hidden || (c === 'sshfs' && settings.some(({ value }) => /^\s*(ssh_command|sftp_server|directport|passive|slave)\b/i.test(value ?? '')))) unsure(acc, 'text', L.sshHidden); // nosemgrep: regex_dos — anchored literals
  for (const h of jumps) sshTarget(h, acc, `${c} -J`, { plain });
  if (c === 'sshfs') return;
  for (const text of valuesOf(read, 'S', 'D')) { worksHere(acc); analysis(text, acc, d + 1); } // another program instead of ssh, a local sftp server
  if (c === 'sftp') for (const f of valuesOf(read, 'b')) batchFile(f, { state, acc, d });
}
function batchFile(file, { state, acc, d }) {
  const text = STDIN_FILE.test(file) ? acc.stdin?.text() ?? '' : scriptText(file, state, acc);
  if (text === null) unsure(acc, 'text', F.commandIn('sftp')); else runProgramText(inputText('sftp', text), acc, d);
}
function netcatHosts(c, x) {
  if (c === 'socat') return SOCAT_ADDRESS.exec(x)?.slice(1, /^(?:socks|proxy)/i.test(x) ? 3 : 2).filter(Boolean) ?? [];
  if (/^\d+$/.test(x)) return [];
  return [isUrl(x) ? hostOf(x) : x.replace(/:\d+$/, '')];
}
function netcatCommand({ c, a, acc, d }) {
  let found = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (NETCAT_VALUE.test(x)) netcatOption(c, x, a[++i] ?? '', acc, d);
    else if (!x.startsWith('-')) for (const h of netcatHosts(c, x)) { found = true; hostTarget(h, acc, c); }
  }
  if (c === 'socat') socatAddresses(a, acc, d);
  else if (/ftp$/.test(c) || a.some((x) => /^-\w*[lLeEo]/.test(x))) worksHere(acc); // listens, starts a program or writes; nosemgrep: regex_dos — anchored, on one shell word
  if (isTextProgram(c)) runProgramText(programText(c, a, () => null), acc, d);
  if (!found) unsure(acc, 'text', F.noTarget(c));
  return true;
}
function netcatOption(c, x, value, acc, d) {
  if (x === '-J' || x === '-x') hostTarget(value, acc, c);
  if (/^-[ecE]$/.test(x) && c !== 'telnet') { worksHere(acc); analysis(value, acc, d + 1); }
}
// socat connects two addresses: a program, a file or a listening port is work on this machine.
function socatAddresses(a, acc, d) {
  for (const x of a) {
    const runs = SOCAT_RUNS.exec(x);
    if (runs) analysis(runs[1], acc, d + 1);
    if (!/^(?:-|stdio|stdin|stdout)/i.test(x) && !SOCAT_ADDRESS.test(x)) worksHere(acc); // nosemgrep: regex_dos — anchored literals
  }
}
function webCommand({ c, a, acc }) {
  const { urls, proxies, hidden, socket, writes } = webRequest(c, a);
  if (hidden) unsure(acc, 'text', F.hiddenTarget(c));
  if (writes) worksHere(acc);
  if (socket) return false; // everything goes to a socket on this machine
  const hits = acc.hits;
  for (const x of proxies) if (hostOf(x)) hostTarget(hostOf(x), acc, c);
  for (const x of urls) urlTarget(c, x, acc);
  return acc.hits !== hits;
}
// Without the text of $( … ) and ${ … }, which bash takes out.
const URL_MAX = 4000;
function withoutExpansions(x) {
  for (let at = x.length > URL_MAX ? -1 : x.length; at > 0;) { // from the innermost one outwards
    at = Math.max(x.lastIndexOf('$(', at - 1), x.lastIndexOf('${', at - 1));
    if (at < 0) break;
    const end = x.indexOf(x[at + 1] === '(' ? ')' : '}', at);
    x = x.slice(0, at) + (end < 0 ? '' : x.slice(end + 1));
  }
  return x.replace(/`[^`]*`/g, '');
}
function urlTarget(c, x, acc) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a URL with a blank or control character is read differently per program (#744)
  if (/[\s\u0000-\u001f\u007f]/.test(withoutExpansions(x))) { unsure(acc, 'text', F.to(c, clean(x, NAME_MAX))); return; } // nosemgrep: regex_dos — one character
  if (/^[$`]/.test(x)) { unsure(acc, 'text', F.to(c, firstVariable(x) ?? '$(…)')); return; } // URL from a variable or a command
  const h = hostOf(x);
  if (!h) return;
  hostTarget(h, acc, c);
  for (const [n, re] of PORTS) if (re.test(x)) addMachine(acc, n);
}
// A shell: -c text, a script file, or commands from its standard input.
const SHELL_SPEC = { value: 'oO', long: ['rcfile', 'init-file'] };
function shellCommand({ c, a, state, acc, d }) {
  const read = readOptions(a.map((x) => (/^\+\w/.test(x) ? `-${x.slice(1)}` : x)), SHELL_SPEC), [first, ...args] = read.words;
  for (const file of valuesOf(read, 'rcfile', 'init-file')) ownScript(file, { state, acc, d }, { interp: c });
  if (hasOption(read, 'version', 'help')) return true;
  if (hasOption(read, 'c')) {
    if (first === undefined) { doubt(acc, L.stdin); return true; } // xargs sh -c
    withArguments(acc, args.slice(1), () => analysis(first, acc, d + 1));
    return true;
  }
  if (hasOption(read, 'n')) return true; // only checks the syntax
  if (first === undefined || hasOption(read, 's')) { commandsFromInput(acc, d); return acc.stdin !== undefined; }
  part([first, ...args], NO_STATE, acc, d + 1, { soft: true, named: true }); // script as command: a site script, name-in-script
  return ownScript(first, { state, acc, d }, { interp: c, args }) !== null;
}
function withArguments(acc, args, fn) {
  const outer = acc.scriptArgs;
  acc.scriptArgs = args;
  try { fn(); } finally { acc.scriptArgs = outer; }
}
function evalCommand({ a, state, acc, d }) { analysis(a.join(' '), acc, d + 1, { state }); return true; }
// Commands that keep a text to run it later: trap 'cmd' EXIT, alias x='cmd', mapfile -C cmd.
function keepsCommand({ c, a, acc, d }) {
  const texts = c === 'alias' ? a.filter((x) => x.includes('=')).map((x) => x.slice(x.indexOf('=') + 1))
    : c === 'trap' ? readOptions(a).words.slice(0, 1).filter((x) => x !== '-') : a.filter((_, i) => /^-\w*C$/.test(a[i - 1] ?? ''));
  for (const text of texts) analysis(text, acc, d + 1);
  return true;
}

// Interpreters: which options hold code, take another value or load a file first, and the script after them.
const LOADS = ['r', 'require', 'import', 'loader', 'experimental-loader'];
const CODE_SPEC = {
  python: { spec: { value: 'cmWX' }, code: ['c'], other: ['m'] },
  perl: { spec: { value: 'eEI', glued: '0CdDFilmMxV' }, code: ['e', 'E'] },
  ruby: { spec: { value: 'eICEr', glued: '0FiKTWx' }, code: ['e'] },
  node: { spec: { value: 'eprC', long: ['eval', 'print', 'title', 'conditions', 'env-file', 'env-file-if-exists', 'input-type', 'test-reporter', 'test-reporter-destination', 'test-name-pattern', ...LOADS.slice(1)] }, code: ['e', 'eval', 'p', 'print'], loads: LOADS },
  php: { spec: { value: 'rRBEFfcdzS', long: ['run', 'process-code', 'process-begin', 'process-end', 'file', 'php-ini', 'define'] }, code: ['r', 'run', 'R', 'B', 'E', 'process-code'], loads: ['f', 'F', 'file'] },
};
function interpreterCommand({ c, a, state, acc, d }) {
  const kind = /^python/.test(c) ? 'python' : Object.hasOwn(CODE_SPEC, c) ? c : 'node', { spec, code, other = [], loads = [] } = CODE_SPEC[kind];
  const read = readOptions(kind === 'node' ? nodeArguments(c, a) : a, spec), texts = valuesOf(read, ...code), context = { state, acc, d };
  for (const text of texts) {
    if (/^(?:\$\w+|\$\{\w+\}|\$\(.*\))$/s.test(text)) doubt(acc, F.commandFrom(firstVariable(text) ?? '$(…)')); // code that is nothing but a variable; nosemgrep: regex_dos — anchored
    codeTargets(text, acc, { via: c });
  }
  for (const file of valuesOf(read, ...loads)) if (/^[./~]/.test(file)) ownScript(file, context, { interp: c });
  looseArguments(c, a, acc);
  if (texts.length || hasOption(read, ...other, 'version', 'V', 'v', 'help', 'h', 'check', 'l')) return false;
  const script = read.words[0];
  if (script !== undefined && !STDIN_FILE.test(script)) return ownScript(script, context, { interp: c }) !== null;
  readInput(acc, (text) => codeTargets(text, acc, { via: c }));
}
// deno run x, bun -e x: the sub-command goes. node -pe is -e, and -p only takes the next word when that is no option.
function nodeArguments(c, a) {
  const sub = /^(?:deno|bun)$/.test(c) && /^(?:run|test|eval|x|exec)$/.test(a[0] ?? '') ? a[0] : null; // nosemgrep: regex_dos — anchored literals
  const rest = sub === 'eval' || sub === 'exec' ? ['-e', ...a.slice(1)] : a.slice(sub ? 1 : 0);
  return rest.flatMap((x, i) => (/^(?:-p|--print)$/.test(x) && rest[i + 1]?.startsWith('-') ? [] : [/^-(?:pe|ep)$/.test(x) ? '-e' : x])); // nosemgrep: regex_dos — anchored literals
}
function findCommand({ a, state, acc, d }) {
  let counted = !a.some((x) => /^-(delete|rm|fprint0?|fprintf|fls)$/.test(x)); // nosemgrep: regex_dos — anchored literals on one word
  a.forEach((x, i) => {
    if (!/^-(exec|execdir|ok|okdir)$/.test(x)) return;
    const j = a.findIndex((y, n) => n > i && /^(;|\+)$/.test(y)); // nosemgrep: regex_dos — anchored literals on one word
    const inside = part(a.slice(i + 1, j < 0 ? a.length : j), state, acc, d + 1);
    counted &&= inside.counted;
  });
  return counted;
}
// Launchers whose option -c holds a command text, and the ones whose first word is the command they start.
const isCommandText = (c, option = '') => /^(?:su|runuser|sg|script|flock)$/.test(c) && /^(?:-\w*c|--(?:session-)?command)$/.test(option); // nosemgrep: regex_dos — anchored, on one shell word
const STARTS_FIRST_WORD = new Set(['watch', 'strace', 'ltrace', 'fakeroot', 'xvfb-run', 'eatmydata', 'torsocks', 'tsocks', 'proxychains', 'proxychains4', 'firejail', 'dbus-run-session', 'rlwrap', 'systemd-run', 'run0', 'ssh-agent', 'busybox', 'entr', 'chpst']);
// Programs that start another command given in their arguments: every word can be the first word of it.
function launcherCommand({ c, a, state, acc, d }) {
  const sessions = c === 'tmux' ? TMUX.filter(([, session]) => a.some((x) => x.includes(session))) : [];
  for (const [n] of sessions) addMachine(acc, n);
  const code = a.findIndex((x) => INTERPRETER.test(baseName(x))); // what follows is code or arguments, read as such below
  let counted = sessions.length > 0;
  a.forEach((x, i) => {
    const hits = acc.hits;
    let inside = true;
    if (/\s/.test(x) || isCommandText(c, a[i - 1])) { if (code < 0 || i < code) oneWordCommand(x, acc, d); } // nosemgrep: regex_dos — one character
    else if (!x.startsWith('-')) inside = part(a.slice(i), state, acc, d + 1, { soft: true }).counted;
    counted ||= acc.hits !== hits && inside;
  });
  const first = STARTS_FIRST_WORD.has(c) ? a.find((x) => !/^(?:-|\d)/.test(x)) ?? '' : ''; // nosemgrep: regex_dos — one character
  if (hasVariable(first)) doubt(acc, F.commandFrom(firstVariable(first) ?? '$(…)'));
  if (readsCommands(c, a)) commandsFromInput(acc, d);
  looseArguments(c, a, acc);
  return counted;
}
// "ssh pve ls", --command="ssh pve ls", ExecStart=ssh pve ls
function oneWordCommand(x, acc, d) {
  for (const text of new Set([x.replace(/^--?[\w-]+=/, ''), x.replace(/^\w+=/, '')])) analysis(text, acc, d + 1); // nosemgrep: regex_dos — anchored, on one shell word
}
// Launchers that take their commands from the standard input when their arguments name none.
function readsCommands(c, a) {
  if (c === 'su') return !a.some((x) => /^-\w*c|^--command/.test(x)); // nosemgrep: regex_dos — anchored, on one shell word
  if (c === 'at' || c === 'batch') return !a.some((x) => /^-\w*[flrdc]/.test(x)); // nosemgrep: regex_dos — anchored, on one shell word
  return (c === 'parallel' || c === 'expect') && a.every((x) => x.startsWith('-'));
}
// A looked-up name outside the network makes the target uncertain, like curl to that host; a known machine or a LAN name
// is only a mention, as in grep.
function lookupCommand({ c, a, acc }) {
  const { hosts, hidden } = outsideLookups(c, a);
  if (hidden) unsure(acc, 'text', F.hiddenTarget(c));
  for (const h of hosts) {
    if (/[$*?{}`()]/.test(h)) hostTarget(h, acc, c); // nosemgrep: regex_dos — one character class
    else unsure(acc, 'internet', h);
  }
  return true;
}

function textProgramCommand({ c, a, state, acc, d }) {
  runProgramText(programText(c, a, (file) => (STDIN_FILE.test(file) ? acc.stdin?.text() ?? null : scriptText(file, state, acc))), acc, d, c);
  if (acc.stdin && !acc.stdin.doc) { const text = acc.stdin.text(); if (text !== null) runProgramText(inputText(c, text), acc, d, c); else if (c === 'crontab' && !a.some((x) => /^-\w*[lre]/.test(x))) unsure(acc, 'text', L.stdin); }
  looseArguments(c, a, acc);
}
function exportCommand({ a, state, acc, d }) { environment(a.filter(isAssignment), state, acc, d); return true; }
// Git also runs what the repository here sets up (hooks, core.sshCommand), so it always counts as work on this machine.
function gitCommand({ c, a, state, acc, d }) {
  const { words, use, folders, ...said } = gitCalls(a), lookup = use && !acc.remote; // which remotes a repository on another machine has is not known
  const found = lookup ? remoteTargets(use, gitFolder(folders, state), (file) => acc.written.has(placeKey(file, acc))) : null;
  for (const text of new Set([...said.commands, ...(found?.commands ?? [])])) remoteShell(text, acc, d);
  if (said.hidden) unsure(acc, 'text', F.hiddenTarget(c)); else if (found?.hidden) doubt(acc, F.hiddenTarget(c));
  for (const h of new Set([...said.hosts, ...(found?.hosts ?? [])])) sshTarget(h, acc, c);
  for (const h of new Set([...said.web, ...(found?.web ?? [])])) hostTarget(h, acc, c);
  looseArguments(c, words, acc);
}
// The folder git works in, null when that is not known.
function gitFolder(folders, { cwd, guess }) {
  let at = cwd === null ? guess ?? null : cwd ?? WORKDIR;
  for (const x of folders) at = at === null || hasVariable(x) ? null : resolvePath(x, at);
  return at;
}
// tar runs programs for some of its options, and reaches another machine for host:archive.
const TAR_RUNS = /^(?:--(?:to-command|use-compress-program|rsh-command|info-script|new-volume-script)=|-I|--checkpoint-action=exec=)(.+)$/s;
function tarCommand({ c, a, acc, d }) {
  a.forEach((x, i) => {
    const text = TAR_RUNS.exec(x)?.[1] ?? (/^(-I|-F|--(?:to-command|use-compress-program|rsh-command|info-script))$/.test(a[i - 1] ?? '') ? x : ''); // nosemgrep: regex_dos — anchored literals
    if (text) analysis(text, acc, d + 1);
  });
  looseArguments(c, a, acc);
}
// npx gets a package from the internet and runs it, sendmail hands a message to a mail server (#912). npm install stays free on
// purpose; npm exec is npx under another name.
const NPX = { value: 'pcw', long: ['package', 'call', 'workspace', 'prefix', 'registry', 'cache', 'userconfig', 'loglevel'] };
function npxCommand({ c, a, state, acc, d }) {
  const [sub, ...rest] = c === 'npm' ? readOptions(a, NPX).words : ['exec', ...a];
  if (!(c === 'npx' || sub === 'exec' || sub === 'x')) return looseArguments(c, a, acc);
  const read = readOptions(c === 'npm' ? a.filter((x) => x !== sub) : a, NPX);
  for (const text of valuesOf(read, 'c', 'call')) analysis(text, acc, d + 1);
  if (!hasOption(read, 'no-install', 'no', 'offline', 'version', 'v', 'help', 'h') && (read.words.length || rest.length) && !(c === 'npx' && !hasOption(read, 'p', 'package') && isInstalled(read.words[0], state, acc))) goesOut(c, acc);
  looseArguments(c, a, acc);
}
// A program in node_modules of the project runs from there: nothing is fetched.
function isInstalled(name, { cwd, guess }, acc) {
  if (acc.remote || !/^[\w.-]+$/.test(name ?? '')) return false;
  for (let dir = cwd === null ? guess ?? null : cwd ?? WORKDIR; dir; dir = dir === path.dirname(dir) ? null : path.dirname(dir)) if (exists(path.join(dir, 'node_modules/.bin', name))) return true;
  return false;
}
function sendmailCommand({ c, a, acc }) { if (!a.some((x) => /^-(?:b[ipVv]|V)/.test(x))) goesOut(c, acc); } // the queue, the version
const goesOut = (c, acc) => unsure(acc, 'text', (acc.remote ? F.network : F.localNetwork)(c));
function loggerCommand({ a, acc }) {
  const read = readOptions(a, { value: 'fnpPtuT', glued: 'i', long: ['file', 'server', 'priority', 'port', 'tag', 'socket', 'id', 'rfc5424', 'sd-id', 'sd-param', 'msgid', 'size'], abbreviated: true, permute: true });
  for (const h of valuesOf(read, 'n', 'server')) hostTarget(h, acc, 'logger');
  return true;
}
// In this order; the first kind that matches handles the command, otherwise looseArguments().
/** @type {[(c: string) => boolean, (command: Command) => any][]} */
export const COMMAND_KINDS = [
  [(c) => looksUp(c), lookupCommand],
  [(c) => c === 'source' || c === '.', sourceCommand],
  [(c) => c === 'systemctl', systemctlCommand],
  [(c) => PROXMOX.has(c), proxmoxCommand],
  [(c) => SSH.has(c), sshCommand],
  [(c) => c === 'sshpass', sshpassCommand],
  [(c) => c === 'scp' || c === 'rsync' || c === 'sshfs' || c === 'sftp', copyCommand],
  [(c) => NETCAT.has(c), netcatCommand],
  [(c) => c === 'curl' || c === 'wget', webCommand],
  [(c) => SHELL.test(c), shellCommand],
  [(c) => c === 'eval', evalCommand],
  [(c) => ['trap', 'alias', 'mapfile', 'readarray', 'compgen', 'complete'].includes(c), keepsCommand],
  [(c) => INTERPRETER.test(c), interpreterCommand],
  [(c) => c === 'find', findCommand],
  [(c) => LAUNCHER.has(c), launcherCommand],
  [(c) => isTextProgram(c), textProgramCommand],
  [(c) => /^(?:export|declare|typeset|local|readonly)$/.test(c), exportCommand],
  [(c) => c === 'git', gitCommand],
  [(c) => /^(bsd|g)?tar$/.test(c), tarCommand],
  [(c) => c === 'logger', loggerCommand],
  [(c) => c === 'npx' || c === 'npm', npxCommand],
  [(c) => c === 'sendmail', sendmailCommand],
];

// Settings in front of a command, or exported for the ones behind it, that send it elsewhere or name a program it starts. The
// ones whose value says nothing here are for lib/target/environment.js.
export function environment(assignments, state, acc, d) {
  for (const x of assignments) {
    if (choosesProgram(x)) { worksHere(acc); acc.redefined = true; }
    const at = x.indexOf('='), value = x.slice(at + 1);
    if (value) settingTarget(x.slice(0, at).replace(/\+$/, ''), value, { state, acc, d });
  }
}
function settingTarget(name, value, { state, acc, d }) {
  if (PROXY_SETTING.test(name) || HOST_SETTING.test(name)) { if (!/^(?:unix:|\/)/.test(value)) hostTarget(hostOf(value), acc, name); }
  else if (PROGRAM_SETTING.test(name)) remoteShell(value, acc, d);
  else if (SCRIPT_SETTING.test(name)) ownScript(value, { state, acc, d }, { interp: 'sh' });
  else if (GIT_SETTING.test(name)) {
    const { commands, hidden } = gitCalls(['-c', `${value}=x`]);
    if (commands.length || hidden || name.endsWith('S')) unsure(acc, 'text', F.commandIn('git'));
  }
}
const isAssignment = (x) => /^\w+\+?=/.test(x);
