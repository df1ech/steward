// What a git command reaches besides the repository it works in: the addresses on its command line, and the programs that
// git starts for an option or a setting (core.sshCommand, an alias with !, --upload-pack, submodule foreach …). Without an address
// it goes to a remote of the repository; which one that is stands in its settings (lib/target/git-remotes.js).
import { hasOption, readOptions, valuesOf } from './options.js';
import { addressTarget } from './git-remotes.js';

const GLOBAL = { value: 'Cc', long: ['git-dir', 'work-tree', 'namespace', 'config-env', 'super-prefix', 'attr-source'] };
// The sub-commands that talk to another repository, with their options that take a value: that value is not the repository, and the
// repository can stand behind it. For the other sub-commands an address is text (a commit message, a pattern).
const FETCH_LONG = ['upload-pack', 'depth', 'deepen', 'shallow-since', 'shallow-exclude', 'refmap', 'server-option', 'negotiation-tip', 'filter', 'jobs', 'recurse-submodules-default'];
/** @type {Record<string, import('./options.js').OptionSpec>} */
const NETWORK = {
  clone: { value: 'bocju', long: ['origin', 'branch', 'revision', 'upload-pack', 'config', 'depth', 'shallow-since', 'shallow-exclude', 'reference', 'reference-if-able', 'separate-git-dir', 'jobs', 'filter', 'template', 'server-option', 'bundle-uri', 'ref-format'] },
  fetch: { value: 'jo', long: FETCH_LONG },
  pull: { value: 'josX', glued: 'Sr', long: [...FETCH_LONG, 'strategy', 'strategy-option', 'cleanup'] },
  push: { value: 'o', long: ['repo', 'receive-pack', 'exec', 'push-option'] },
  'ls-remote': { value: 'o', long: ['upload-pack', 'exec', 'server-option', 'sort'] },
  remote: { value: 'tm' },
  submodule: { value: 'bj', long: ['branch', 'name', 'reference', 'depth', 'jobs', 'filter'] },
  archive: { value: 'o', long: ['format', 'prefix', 'output', 'remote', 'exec', 'add-file', 'add-virtual-file', 'mtime'] },
  'fetch-pack': {}, 'send-pack': { long: ['receive-pack', 'exec', 'remote', 'push-option'] }, 'http-fetch': {}, 'http-push': {}, 'request-pull': {}, svn: {}, cvsimport: {}, p4: {}, 'send-email': {}, lfs: {}, annex: {}, bundle: {}, daemon: {}, 'imap-send': {},
};
// Sub-commands of these that connect to a server whose address stands somewhere in the settings.
const ELSEWHERE = { svn: /^(?:fetch|rebase|dcommit|branch|tag|info|log|propget|proplist|show-externals|mkdirs)$/, p4: /^(?:sync|clone|rebase|submit)$/, annex: /^(?:sync|assist|satisfy|get|copy|move|drop|push|pull|import|export|testremote|p2p|enableremote|initremote)$/ };
const LFS_NETWORK = /^(?:push|pull|fetch|clone|locks?|unlock)$/;
// Settings whose value git runs, and the ones that send it to another address or through another server.
const RUNS = /^(?:core\.(?:sshcommand|gitproxy|fsmonitor|editor|pager|askpass|alternaterefscommand)|sequence\.editor|diff\.(?:external|.*\.(?:command|textconv))|merge\..*\.driver|(?:difftool|mergetool|browser|man)\..*\.(?:cmd|path)|filter\..*\.(?:clean|smudge|process)|gpg\.(?:.*\.)?program|credential\.(?:.*\.)?helper|pager\..*|trailer\..*\.(?:command|cmd)|uploadpack\.packobjectshook|remote\..*\.(?:uploadpack|receivepack|vcs)|interactive\.difffilter)$/i;
const MOVES = /^(?:url\..*\.(?:insteadof|pushinsteadof)|(?:http|https|remote)\.(?:.*\.)?(?:proxy|url|pushurl|curloptresolve)|protocol\..*|include(?:if\..*)?\.path)$/i;
const PROGRAM_OPTION = /^(?:--(?:upload-pack|receive-pack|exec|remote-exec|extcmd|tree-filter|index-filter|msg-filter|env-filter|commit-filter|parent-filter|tag-name-filter|open-files-in-pager|smtp-server|sendmail-cmd|to-cmd|cc-cmd)|-x|-u)$/;

/**
 * @typedef {import('./git-remotes.js').GitTargets & { words: string[], use: import('./git-remotes.js').GitUse | null, folders: string[], sub: string }} GitCalls
 *   words: the arguments that may hold an address; use: the repositories it talks to, as far as the settings say where they are;
 *   folders: the -C and --git-dir it works in, one after the other
 */
/** @param {string[]} a the arguments of git @returns {GitCalls} */
export function gitCalls(a) {
  const { options, words: [sub = '', ...args] } = readOptions(a, GLOBAL);
  /** @type {GitCalls} */
  const found = { commands: [], hidden: false, hosts: [], web: [], words: [], use: null, sub, folders: [...options.filter(({ name }) => name === 'C'), ...options.filter(({ name }) => name === 'git-dir')].map(({ value }) => value ?? '') };
  for (const { name, value } of options) {
    if (name === 'c') setting(value ?? '', found);
    if (name === 'config-env' && /^([^=]+)=/.test(value ?? '') && [RUNS, MOVES].some((re) => re.test(value.split('=')[0]))) found.hidden = true; // nosemgrep: regex_dos — on one option
  }
  if (sub === 'config') configCommand(args, found);
  if (Object.hasOwn(NETWORK, sub)) addresses(sub, args, found);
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
  const read = readOptions(args, { ...NETWORK[sub], abbreviated: true, permute: true }), use = Object.hasOwn(USES, sub) ? USES[sub](read) : null;
  for (const x of use?.places ?? []) addressTarget(x, found);
  for (const x of args) if (/^\w+::/.test(x) && !use?.places.includes(x)) addressTarget(x, found); // nosemgrep: regex_dos — anchored, on one shell word
  if (Object.hasOwn(ELSEWHERE, sub) ? ELSEWHERE[sub].test(read.words[0] ?? '') : sub === 'cvsimport' || sub === 'imap-send' || (sub === 'send-email' && !hasOption(read, 'dry-run', 'smtp-server'))) found.hidden ||= !args.some((x) => /:\/\//.test(x)); // nosemgrep: regex_dos — anchored literals
  found.use = use;
  found.words.push(...args.filter((x) => !use?.places.includes(x)));
}
const first = ({ words }) => ({ places: words.slice(0, 1) });
/** Which repositories does this sub-command talk to? @type {Record<string, (read: import('./options.js').ParsedOptions) => import('./git-remotes.js').GitUse | null>} */
const USES = {
  clone: (read) => (read.words.length ? first(read) : null),
  fetch: (read) => ({ places: hasOption(read, 'multiple') ? read.words : read.words.slice(0, 1), all: hasOption(read, 'all', 'multiple') }),
  pull: (read) => ({ ...first(read), all: hasOption(read, 'all') }),
  push: (read) => ({ places: read.words.length ? read.words.slice(0, 1) : valuesOf(read, 'repo').slice(-1), push: true }),
  'ls-remote': first, 'fetch-pack': first, 'http-fetch': first,
  'send-pack': (read) => ({ ...first(read), push: true }), 'http-push': (read) => ({ ...first(read), push: true }),
  archive: (read) => { const places = valuesOf(read, 'remote'); return places.length ? { places } : null; },
  'request-pull': ({ words }) => ({ places: words.slice(1, 2) }),
  lfs: ({ words: [op = '', ...words] }) => (LFS_NETWORK.test(op) ? { places: /^(?:un)?lock/.test(op) ? [] : words.slice(0, 1), push: op === 'push', lfs: true } : null), // nosemgrep: regex_dos — anchored literals
  submodule: ({ words }) => submoduleUse(words),
  remote: remoteUse,
};
/** @param {string[]} words */
function submoduleUse([op, ...words]) {
  if (op === 'add') return words.length ? { places: words.slice(0, 1) } : null;
  if (op === 'set-url') return words.length ? { places: words.slice(-1) } : null;
  return op === 'update' ? { places: [], submodules: true } : null;
}
function remoteUse(read) {
  const [op, ...words] = read.words;
  if (op === 'add') return { places: words.slice(1, 2) };
  if (op === 'set-url') return hasOption(read, 'delete') ? null : { places: words.slice(1, 2) };
  if (op === 'update') return { places: words, all: true };
  if (op === 'prune' || (op === 'show' && !hasOption(read, 'n')) || (op === 'set-head' && hasOption(read, 'a', 'auto'))) return words.length ? { places: op === 'set-head' ? words.slice(0, 1) : words } : null;
  return null;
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
