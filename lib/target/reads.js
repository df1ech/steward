// Read-only checks: does a tool call only read (for the read-only level and read rules on a machine)?
import path from 'node:path';
import { MCP_READONLY, READ_ONLY_COMMANDS } from './machines.js';
import { baseName, parse, systemdRemote } from './shell.js';
import { looksUp, outsideLookups } from './lookups.js';
import { SYSTEM_DIRS, gitOnlyReads, plantedProgram } from './planted.js';
import { STEWARD_HOME, WORKDIR } from '../paths.js';
import { browserReads } from '../browser-tool.js';
import { shellCommand } from './tools.js';
import { sshHost, sshName } from './ssh-config.js';
import { readsSecrets, toolReadsSecrets } from './secret-paths.js';

// Bash commands that only read. Deliberately strict: every piece (between | ; & && ||) must start with such a command,
// and redirections to files, $( ), backticks, sudo and ssh never count as reading. A form that is not known is not
// reading. env and less are not in the list (env executes, less can write a log file); some commands get an argument
// check (ip link set, ss -K, date -s, …), and one that looks a name up only reads when the name stays inside. A program of
// the same name that somebody put on the PATH here, or a function with that name, is not that command (lib/target/planted.js).
const READCOMMAND = new Set(['cat', 'ls', 'head', 'tail', 'wc', 'grep', 'egrep', 'zgrep', 'cut', 'tr', 'column',
  'df', 'du', 'free', 'uptime', 'ps', 'pgrep', 'whoami', 'id', 'uname', 'stat', 'which', 'type',
  'pwd', 'echo', 'printf', 'lsblk', 'lscpu', 'nproc', 'getent', 'dig', 'host', 'nslookup', 'ping', 'jq', 'md5sum', 'sha256sum',
  'diff', 'readlink', 'realpath', 'basename', 'dirname', 'true', 'test']);
// Does one of the letters in `bad` occur in a short option (-xyz), before a letter that takes a value?
function shortOption(args, bad, withValue = '') {
  return args.some((a) => {
    if (!/^-[^-]/.test(a)) return false;
    for (const ch of a.slice(1)) { if (bad.includes(ch)) return true; if (withValue.includes(ch)) return false; }
    return false;
  });
}
// Does a long option name one of `bad`? getopt_long takes every unambiguous abbreviation (--rota, --vac=1G), so each
// beginning of such a name counts, except when it is the full name of another option (`harmless`).
function longOption(args, bad, harmless = []) {
  return args.some((a) => {
    const name = /^--([^=]+)/.exec(a)?.[1];
    return name !== undefined && !harmless.includes(name) && bad.some((b) => b.startsWith(name));
  });
}
const IP_OPTION = /^-(4|6|0|s+|d|j|p|br|brief|c|color|o|oneline|h|human|r|resolve|details|stats|statistics|json|pretty)$/;
const IP_OBJECT = /^(a|ad|addr|address|l|li|link|r|ro|route|n|ne|neigh|neighbor|neighbour|ru|rule|maddr|mr|mroute|tun|tunnel|nexthop|nh|vrf|netconf|tcpmetrics|tcp_metrics)$/;
function dateReads(a) {
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (/^--s/.test(x) || shortOption([x], 's', 'dfIr')) return false;
    if (/^(--(date|file|reference)|-[^-]*[dfr])$/.test(x)) i++;
    else if (!x.startsWith('-') && !x.startsWith('+')) return false; // date MMDDhhmm sets the clock
  }
  return true;
}
function uniqReads(a) {
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--') { n += a.length - i - 1; break; }
    if (/^-[fsw]$|^--(skip-fields|skip-chars|check-chars)$/.test(a[i])) i++;
    else if (a[i] === '-' || !a[i].startsWith('-')) n++;
  }
  return n <= 1; // uniq in out: the second file is written
}
const JOURNAL_WRITES = ['vacuum-size', 'vacuum-time', 'vacuum-files', 'rotate', 'flush', 'sync', 'setup-keys', 'relinquish-var',
  'smart-relinquish-var', 'update-catalog', 'cursor-file'];
const ARGCHECK = {
  ip: (a) => {
    let k = 0;
    while (k < a.length && IP_OPTION.test(a[k])) k++;
    return k < a.length && IP_OBJECT.test(a[k]) && (k + 1 >= a.length || /^(show|list|ls|lst|get)$/.test(a[k + 1]));
  },
  ss: (a) => !shortOption(a, 'KD', 'AfFN') && !longOption(a, ['kill', 'diag']),
  date: dateReads,
  hostname: (a) => a.every((x) => /^(--(fqdn|short|domain|all-fqdns|all-ip-addresses|ip-addresses?|alias|long|help|version)|-[AdfIisav]+)$/.test(x)),
  sort: (a) => !shortOption(a, 'o', 'kStT') && !longOption(a, ['output', 'compress-program']),
  uniq: uniqReads,
  find: (a) => !a.some((x) => /^-(exec|execdir|ok|okdir|fprint0?|fprintf|fls|delete|rm)$/.test(x)), // -rm: bfs
  tree: (a) => !shortOption(a, 'oR'), // tree takes a value from the next word and reads on: -Lo 2 file
  rg: (a) => !a.some((x) => /^--(pre|hostname-bin)/.test(x)),
  file: (a) => !shortOption(a, 'C', 'mfFeP') && !longOption(a, ['compile']),
  // -M and -H read the journal of a container or of another machine (#759), as with systemctl.
  journalctl: (a) => !systemdRemote(a, 'journalctl') && !longOption(a, JOURNAL_WRITES, ['cursor']),
  systemctl: (a) => !systemdRemote(a) && /^(status|is-active|is-enabled|is-failed|list-units|list-timers|show|cat)$/.test(a[0] || ''),
  // nft joins its arguments and runs every command in them (list ruleset ; flush ruleset); -f reads commands from a file.
  nft: (a) => a[0] === 'list' && a.every((x) => /^(-[anNsSuypTtj]+|[\w./:@][\w./:@-]*)$/.test(x)),
  // --ext-diff, --textconv and the signature checks start a program; the settings that do so are looked at in partReads().
  git: (a) => /^(status|log|diff|show)$/.test(a[0] || '') && !longOption(a, ['output', 'ext-diff', 'textconv', 'show-signature']) && !a.some((x) => /%G/.test(x)),
  printf: (a) => !a[0]?.startsWith('-') || a[0] === '--', // -v sets a variable, also PATH
  test: (a) => !a.some((x) => /^-[vR]$/.test(x)), // -v x[…] evaluates the text in the brackets, commands included
};
// Only a bare name (looked up through PATH) or a program in a root-owned system folder counts as that command:
// './cat' or '/tmp/x/ls' runs whatever someone put there, whatever its name.
export function trustedProgram(word, remote = false) {
  const w = String(word ?? '');
  const slash = w.lastIndexOf('/');
  if (slash < 0) return w !== '' && w !== '.' && w !== '..' && (remote || !plantedProgram(w));
  return SYSTEM_DIRS.has(w.slice(0, slash)) && w.length > slash + 1 && (remote || !plantedProgram(w)); // a function can be called /usr/bin/cat
}
// "ssh [options] host <command>" only reads if the remote command only reads. Tunnels, agent/X forwarding and ssh
// without a command never. The words after the host go through bashReads again (without ssh, so no nesting).
// No -I: it names a PKCS#11 library that ssh dlopen()s on this machine.
const SSH_WITH_VALUE = new Set('bciJlmopQ'.split(''));
const SSH_FLAGS = new Set('1246aCGgKknqTVvxy'.split('')); // flags without a value that change nothing; tunnels, control socket, forwarding, log file, own config … are not here
// Options that load code (pkcs11/security key provider, xauth), write files, change which config block applies (tag,
// match), send variables along, look the host up in other domains or weaken the check that it is the right one.
const SSH_O_NEVER = /proxy|local|remote|forward|tunnel|control|knownhostscommand|include|identityagent|pkcs11provider|securitykeyprovider|userknownhostsfile|xauthlocation|tag|match|canonical|hostkeyalias|updatehostkeys|setenv|sendenv/i;
const SSH_HOST_CHECK = /stricthostkeychecking(?!["\s]*[=\s]["\s]*(yes|ask)["\s]*$)/i; // anything but yes/ask
const SSH_HOST = /^(ssh:\/\/)?([\w.-]+@)?(\[[\da-f:.]+(%\w+)?\]|[\w.:-]+)\/?$/i;
const INPUT = /^\d*</; // a word that is, or may be, an input redirection
const NO_INPUT = /^0?<(\/dev\/null)?$/;
function sshReads(w) {
  let i = 1;
  for (; i < w.length && w[i].startsWith('-'); i++) {
    const extra = sshReadOption(w, i);
    if (extra < 0) return false;
    i += extra;
  }
  // bash takes a redirection out of the words, so one before the command shifts what is the host and what the command.
  if (i >= w.length || !SSH_HOST.test(w[i]) || w.slice(0, i).some((x) => INPUT.test(x))) return false; // nosemgrep: regex_dos — anchored, on one shell word
  if (sshHost(sshName(w[i])).hidden) return false; // a program of the user's own settings runs here (#743)
  const rest = w.slice(i + 1);
  if (!rest.length || rest.some((x, n) => INPUT.test(x) && !(NO_INPUT.test(x) && (x.endsWith('l') || rest[n + 1] === '/dev/null')))) return false; // nosemgrep: regex_dos — anchored, on one shell word
  return bashReads(rest.join(' '), { remote: true });
}
// How many extra words option w[i] takes, or -1 if the option can change something.
// Bundles (-qlroot, -ql root) are read letter by letter: every letter must be a harmless flag or an option with a value;
// the first option with a value takes the rest of the word, or the next word when nothing follows it. Anything else
// (including -L -R -D -F -O and a lone "-" or "--") refuses.
function sshReadOption(w, i) {
  const word = w[i];
  for (let k = 1; k < word.length; k++) {
    const ch = word[k];
    if (SSH_FLAGS.has(ch)) continue;
    if (!SSH_WITH_VALUE.has(ch)) return -1;
    const glued = word.slice(k + 1);
    if (ch === 'o') {
      const o = glued || w[i + 1];
      if (o === undefined || SSH_O_NEVER.test(o) || SSH_HOST_CHECK.test(o)) return -1; // nosemgrep: regex_dos — literal words on one option
    }
    return glued ? 0 : 1;
  }
  return word.length > 1 ? 0 : -1;
}
// The login shell of another machine need not be bash. csh does not know \" inside "…" and expands !, fish knows \'
// inside '…', and an interactive shell may run what is behind a #: such text is never free there.
const OTHER_SHELL = /\\(["'`$\\\n]|$)|!(?![ \t\n=(]|$)/;
// viaSsh: a read command via ssh also counts as reading (for a read rule on a machine). remote: this is that command.
function bashReads(cmd, { viaSsh = false, remote = false } = {}) {
  cmd = cmd.replace(/[ \t]2>(\/dev\/null|&1)(?=[ \t\n;|&)]|$)/g, ' '); // discarding or merging error messages writes nothing
  // parse() does not follow heredocs like bash: then never free.
  // Also with the lines joined as bash does it: "<\<newline><" is "<<".
  if ([cmd, cmd.replaceAll('\\\n', '')].some((text) => /[>`]|\$\(|<\(|<<|\bsudo\b|\btee\b|-exec\b|-delete\b|--fix\b/.test(text))) return false; // nosemgrep: regex_dos — literal alternatives
  const parts = parse(cmd);
  if (parts.open || parts.odd || !parts.length) return false;
  if (remote && (parts.comment || OTHER_SHELL.test(cmd))) return false; // nosemgrep: regex_dos — two characters
  const folders = parts.filter(plainCd).map((w) => path.resolve(w[1].replace(/^~/, STEWARD_HOME)));
  return parts.every((w) => plainCd(w) || (partReads(w, viaSsh, remote, [WORKDIR, ...folders]) && !(folders.length && usesFolder(w))));
}
// cd /some/folder changes nothing: the next command starts in the work folder again (lib/cli.js). It has to be a full path that
// stands there as it is. What a program does may depend on the folder: git runs what the repository there sets up, and of
// the site's own commands it is not known.
const plainCd = (w) => w.length === 2 && w[0] === 'cd' && /^(?:\/|~\/)/.test(w[1]) && !w.expands && !w.globs && !w.braces && !w.commands; // nosemgrep: regex_dos — anchored literals
const usesFolder = (w) => { const c = baseName(w[0]); return c === 'git' || READ_ONLY_COMMANDS.has(c); };
// A variable can hold any text: -del$1ete is -delete. That only does no harm where every argument is allowed (cat, ls,
// echo; printf after its format), and not in a redirection, which could then become /dev/tcp/….
function variablesAllowed(c, w) {
  if (w.some((x) => INPUT.test(x))) return false; // nosemgrep: regex_dos — anchored, on one shell word
  if (c === 'printf') return Math.min(...w.expands) > 1;
  return c !== 'ssh' && !Object.hasOwn(ARGCHECK, c) && !looksUp(c);
}
// bash puts file names in place of * ? and [, and a file can be called -delete or -oout. So where options are checked, such a
// word has to start with a character that is there to read and no "-", or with a set without one ([::1]). A set with a "["
// in it can hold a class ([[:punct:]], [[.hyphen.]]) that does match "-". For find the option is the whole word, and to
// uniq a second file name is the file it writes.
const FIND_WRITES = ['-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls', '-delete', '-rm'];
function globsAllowed(c, w) {
  if (!w.globs || !Object.hasOwn(ARGCHECK, c)) return true;
  if (c === 'uniq') return false;
  return w.globs.every((i) => !mayBecomeOption(c, w, i));
}
// A set only counts as one without "-" when it stands there bare and holds no "[": a quoted or escaped "]" ([a"]"-] is
// [a]-] by now) does not close it for bash. matchesGlob() reads sets differently from bash, and throws on some.
function mayBecomeOption(c, w, i) {
  const word = w[i];
  if (!/^(?:[-*?]|\[)/.test(word)) return false; // nosemgrep: regex_dos — one character
  if (word[0] === '[') return !/^\[[^[\]!^-]+\]/.test(word) || Boolean(w.quotes?.includes(i)) || (c === 'find' && FIND_WRITES.includes(word)); // nosemgrep: regex_dos — anchored, one class
  return c !== 'find' || /[[\\]/.test(word) || FIND_WRITES.some((x) => path.matchesGlob(x, word)); // nosemgrep: regex_dos — one character
}
// Does one parsed command (its words) only read? remote: it runs on another machine, where nothing can be looked up.
// folders: where it may run here, the work folder first. Reading the credentials of the service is never only reading (#747).
export function partReads(w, viaSsh = false, remote = false, folders = [WORKDIR]) {
  if (!trustedProgram(w[0], remote) || w.some((x) => /\/dev\/(tcp|udp)\//.test(x))) return false; // bash opens a connection for </dev/tcp/…; nosemgrep: regex_dos — literals
  const c = baseName(w[0]), a = w.slice(1);
  if (w.expands && !variablesAllowed(c, w)) return false;
  if (viaSsh && c === 'ssh') return sshReads(w);
  if (!globsAllowed(c, w)) return false;
  if (!remote && readsSecrets(c, a, { folders })) return false;
  if (c === 'git' && (remote || !gitOnlyReads(WORKDIR))) return false;
  if (Object.hasOwn(ARGCHECK, c) && !ARGCHECK[c](a)) return false;
  if (looksUp(c)) {
    const { hosts, hidden } = outsideLookups(c, a);
    if (hosts.length || hidden) return false;
  }
  if (Object.hasOwn(ARGCHECK, c)) return true;
  if (READ_ONLY_COMMANDS.has(c)) return READ_ONLY_COMMANDS.get(c).some((pre) => pre.every((x, i) => a[i] === x));
  return READCOMMAND.has(c);
}
// For a read rule on a machine. The read-only level of a conversation uses onlyRead() and never lets ssh through.
export function onlyReadOnMachine(tool, input = {}) {
  const command = shellCommand(tool, input);
  return command === null ? onlyRead(tool, input) : bashReads(command, { viaSsh: true });
}

const READ = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebSearch', 'TodoWrite', 'ToolSearch']);
export function onlyRead(tool, input = {}) {
  if (READ.has(tool)) return !toolReadsSecrets(tool, input);
  const command = shellCommand(tool, input);
  if (command !== null) return bashReads(command);
  if (browserReads(tool)) return true; // #129: reading the page that is already open
  return MCP_READONLY.some(([prefix, re]) => tool.startsWith(prefix) && re.test(tool.slice(prefix.length))); // nosemgrep: regex_dos — pattern from the root-owned config on a tool name
}
