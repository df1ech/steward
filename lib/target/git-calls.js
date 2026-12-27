// What a git command reaches besides the repository it works in: the addresses on its command line, and the programs that
// git starts for an option or a setting (core.sshCommand, an alias with !, --upload-pack, submodule foreach …).
import { readOptions } from './options.js';

const GLOBAL = { value: 'Cc', long: ['git-dir', 'work-tree', 'namespace', 'config-env', 'super-prefix', 'attr-source'] };
// The sub-commands that talk to another repository; for the others an address is text (a commit message, a pattern).
const NETWORK = new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote', 'remote', 'submodule', 'archive', 'svn', 'cvsimport', 'p4', 'fetch-pack', 'send-pack', 'http-fetch', 'http-push', 'request-pull', 'send-email', 'lfs', 'annex', 'bundle', 'daemon', 'imap-send']);
// Settings whose value git runs, and the ones that send it to another address or through another server.
const RUNS = /^(?:core\.(?:sshcommand|gitproxy|fsmonitor|editor|pager|askpass|alternaterefscommand)|sequence\.editor|diff\.(?:external|.*\.(?:command|textconv))|merge\..*\.driver|(?:difftool|mergetool|browser|man)\..*\.(?:cmd|path)|filter\..*\.(?:clean|smudge|process)|gpg\.(?:.*\.)?program|credential\.(?:.*\.)?helper|pager\..*|trailer\..*\.(?:command|cmd)|uploadpack\.packobjectshook|remote\..*\.(?:uploadpack|receivepack|vcs)|interactive\.difffilter)$/i;
const MOVES = /^(?:url\..*\.(?:insteadof|pushinsteadof)|(?:http|https|remote)\.(?:.*\.)?(?:proxy|url|pushurl|curloptresolve)|protocol\..*|include(?:if\..*)?\.path)$/i;
const PROGRAM_OPTION = /^(?:--(?:upload-pack|receive-pack|exec|remote-exec|extcmd|tree-filter|index-filter|msg-filter|env-filter|commit-filter|parent-filter|tag-name-filter|open-files-in-pager|smtp-server|sendmail-cmd|to-cmd|cc-cmd)|-x|-u)$/;
const COLON_ADDRESS = /^(?:[\w.-]+@)?(\[[\da-f:]+\]|[\w.-]+):(?!\/\/|:).+$/i;

/**
 * @typedef {{ commands: string[], hidden: boolean, hosts: string[], words: string[] }} GitCalls
 *   commands: shell texts git runs; hidden: it goes somewhere that cannot be seen; words: the arguments that may hold an address
 */
/** @param {string[]} a the arguments of git @returns {GitCalls} */
export function gitCalls(a) {
  const { options, words: [sub = '', ...args] } = readOptions(a, GLOBAL);
  /** @type {GitCalls} */
  const found = { commands: [], hidden: false, hosts: [], words: [] };
  for (const { name, value } of options) {
    if (name === 'c') setting(value ?? '', found);
    if (name === 'config-env' && /^([^=]+)=/.test(value ?? '') && [RUNS, MOVES].some((re) => re.test(value.split('=')[0]))) found.hidden = true; // nosemgrep: regex_dos — on one option
  }
  if (sub === 'config') configCommand(args, found);
  if (NETWORK.has(sub)) addresses(sub, args, found);
  programs(sub, args, found);
  return found;
}
function setting(text, found) {
  const at = text.indexOf('='), key = at < 0 ? text : text.slice(0, at), value = at < 0 ? '' : text.slice(at + 1);
  if (/^alias\./i.test(key)) { if (value.startsWith('!')) found.commands.push(value.slice(1)); }
  else if (MOVES.test(key)) found.hidden = true; // nosemgrep: regex_dos — on one option
  else if (RUNS.test(key) && !/^(?:true|false|cat|less|)$/.test(value)) found.commands.push(value.replace(/^!/, '')); // nosemgrep: regex_dos — on one option
}
function configCommand(args, found) {
  const { words } = readOptions(args, { value: 'ft', long: ['file', 'blob', 'type', 'default', 'comment', 'value'] });
  const [key, ...values] = ['set', 'add', 'get', 'unset', 'list'].includes(words[0]) ? words.slice(1) : words;
  if (key && values.length) setting(`${key}=${values[0]}`, found);
}
function addresses(sub, args, found) {
  const words = args.filter((x) => !x.startsWith('-'));
  // The repository is the first word; behind it come refspecs, which look like host:path too.
  const place = sub === 'remote' ? words[2] : sub === 'submodule' ? words.at(-2) : words[0];
  for (const x of args) {
    const helper = /^(\w+)::(.*)$/s.exec(x); // nosemgrep: regex_dos — anchored, on one shell word
    if (helper) { found.hidden = true; if (helper[1] === 'ext') found.commands.push(helper[2].replace(/%[ sSgGV]/g, ' ')); }
  }
  const colon = place && COLON_ADDRESS.exec(place); // nosemgrep: regex_dos — anchored, on one shell word
  if (colon) found.hosts.push(colon[1]);
  found.words.push(...args);
}
function programs(sub, args, found) {
  if (sub === 'submodule' && args[0] === 'foreach') found.commands.push(args.slice(1).filter((x) => !x.startsWith('--')).join(' '));
  if (sub === 'bisect' && args[0] === 'run') found.commands.push(args.slice(1).join(' '));
  args.forEach((x, i) => {
    const at = x.indexOf('='), name = at > 0 ? x.slice(0, at) : x;
    if (!PROGRAM_OPTION.test(name) || (name === '-u' && !['clone', 'archive'].includes(sub)) || (name === '-x' && !['rebase', 'difftool'].includes(sub))) return; // nosemgrep: regex_dos — anchored literals
    found.commands.push(at > 0 ? x.slice(at + 1) : args[i + 1] ?? '');
  });
}
