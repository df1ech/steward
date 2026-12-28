// The strict "does this command go to another machine at all" check, the safety net behind the analysis.
import { config } from '../config.js';
import { ESC, DOMAIN_SUFFIX, SELF_HOSTS, LOCAL_HOST } from './machines.js';
import { baseName, parse, splitHeredocs } from './shell.js';
import { mayHaveHeredoc } from './shell-scan.js';
import { SPEC, hasOption, readOptions, valuesOf } from './options.js';
import { skipPrefixes } from './prefixes.js';
import { expandWords, shellStates } from './variables.js';

const DISTANCE = new Set(['ssh', 'scp', 'sftp', 'sshpass', 'mosh', 'autossh', 'nc', 'ncat', 'netcat', 'socat', 'telnet', 'ftp']);
const LOOSE_WORD = (w) => new RegExp(`(?<![\\w.-])${w}(?![\\w.-])`);
const REMOTE_WORDS = [...DISTANCE, 'rsync'].map(LOOSE_WORD);
export const REMOTE_OR_WEB_WORDS = [...DISTANCE, 'rsync', 'curl', 'wget'].map(LOOSE_WORD);
// The three checks below are scans instead of single regexes: the regex forms backtracked quadratically on crafted
// commands ("import" + 40 000 blanks, "env " or "python -a=" repeated), and one such tool call blocked the event loop
// for seconds. Each scan gives exactly the result of the regex it replaces (bin/test-security.mjs compares them).
const INTERPRETER = /(?<![\w.-])(python[\d.]*|perl|ruby|node|php)/g;
const BLANK = /\s/;
const WORD_CHAR = /\w/;
const CODE_FLAG_LETTER = /[cerE]/;
const AFTER_CODE_FLAG = /[\s'"<]/;
const skipBlanks = (s, i) => { while (i < s.length && BLANK.test(s[i])) i++; return i; }; // nosemgrep: regex_dos — one character
const skipWord = (s, i) => { while (i < s.length && WORD_CHAR.test(s[i])) i++; return i; }; // nosemgrep: regex_dos — one character
const tokenEnd = (s, i) => { while (i < s.length && !BLANK.test(s[i])) i++; return i; }; // nosemgrep: regex_dos — one character
// From position q (right after the interpreter or after one of its options): do the options that follow end in code
// (-c/-e/-r/-E or "-" as a word, or a heredoc "<<")? Every position is decided once (memo), so all starts share it.
function codeFollows(cmd, q, memo) {
  const seen = [];
  let found = false;
  for (;;) {
    if (memo.has(q)) { found = memo.get(q); break; }
    seen.push(q);
    const k = skipBlanks(cmd, q);
    if (cmd.startsWith('<<', k)) { found = true; break; }
    if (k === q || cmd[k] !== '-') break;
    const w = skipWord(cmd, k + 1);
    if ((w === cmd.length || AFTER_CODE_FLAG.test(cmd[w])) && (w === k + 1 || CODE_FLAG_LETTER.test(cmd.slice(k + 1, w)))) { found = true; break; } // nosemgrep: regex_dos — one character and a word without blanks
    const end = tokenEnd(cmd, k + 1);
    if (cmd.slice(k + 2, end).includes('<<')) { found = true; break; }
    q = end;
  }
  for (const p of seen) memo.set(p, found);
  return found;
}
// Inline code given to an interpreter (python -c, node -e, perl - <<EOF …): the interpreter name, or null.
export function inlineCode(cmd) {
  const memo = new Map();
  for (const m of cmd.matchAll(INTERPRETER)) if (codeFollows(cmd, m.index + m[0].length, memo)) return m[1];
  return null;
}
// Only real imports/calls; the word "socket" in text that a script puts into a file does not count.
// fetch() to this machine itself is not network code; the self names come from config [self].
const FETCH_SELF = ['localhost', '127\\.', ...config.self.hostnames.map((h) => `${ESC(h)}${DOMAIN_SUFFIX}`), ...SELF_HOSTS].join('|');
const NETWORK_CALL = new RegExp(`${/\buse\s+(IO::Socket|Net::|LWP|HTTP::)|require\(\s*['"](node:)?(net|http|https|tls|dgram)['"]|from\s+['"](node:)?(net|http|https|tls|dgram)['"]|\bfetch\s*\(\s*['"`]https?:\/\//.source}(?!${FETCH_SELF})${/|['"](ssh|scp|rsync|sshpass|nc|curl|wget)['"]\s*[,\]]/.source}`);
// "import a, b" / "from x import y": the rest of the statement (up to the first character that cannot be in it).
const IMPORT_HEAD = /\b(?:import|from)\s+([\w., ]*)/g;
const NETWORK_MODULE = /\b(?:paramiko|asyncssh|fabric|socket|requests|urllib\d?|httpx|aiohttp|http|ftplib|telnetlib|smtplib|pexpect)\b/;
const LONGEST_KEYWORD = 'import'.length;
function importsNetwork(code) {
  const re = new RegExp(IMPORT_HEAD);
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (NETWORK_MODULE.test(m[1])) return true;
    // A keyword inside this statement sees a tail of it, already tested; only one at its very end can reach further.
    re.lastIndex = Math.max(m.index + 1, re.lastIndex - LONGEST_KEYWORD);
  }
  return false;
}
export const networkCode = (code) => NETWORK_CALL.test(code) || importsNetwork(code);
// Heredoc to a shell: the content is commands. (To python/perl/node: only network code counts, see inlineCode.)
const TO_SHELL = /(?<![\w.-])((ba|z|da|k)?sh|ssh|sshpass|pct|qm|xargs|eval|source)(?![\w.-])/;
// env -S / --split-string: after the blank that follows env, or after a later blank in the same part of the
// command (up to | ; & or the newline that ends it).
const ENV_WORD = /\benv\s/g;
const SEGMENT_END = '|;&\n';
const optionAt = (s, o) => s.startsWith('--split-string', o) || (s[o] === '-' && s.slice(o + 1, skipWord(s, o + 1)).includes('S'));
export function envSplit(cmd) {
  const re = new RegExp(ENV_WORD);
  for (let m = re.exec(cmd); m; m = re.exec(cmd)) {
    const blank = m.index + 3;
    let end = blank + 1;
    while (end < cmd.length && !SEGMENT_END.includes(cmd[end])) end++;
    if (optionAt(cmd, blank + 1)) return true;
    for (let i = blank + 1; i <= Math.min(end, cmd.length - 1); i++) if (BLANK.test(cmd[i]) && optionAt(cmd, i + 1)) return true;
    // A later env in this part sees a subset of these positions; only one that ends at the newline reaches further.
    re.lastIndex = Math.max(m.index + 1, end - 'env'.length);
  }
  return false;
}
// Commands inside commands (bash -c, eval, $( ), backticks, env -S).
const NESTED_COMMAND = /(?<![\w.-])(ba|z|da|k)?sh(\s+-\w+)*\s+-\w*c\b|\beval\b|\$\(|`/;
const nestedCommand = (s) => NESTED_COMMAND.test(s) || envSplit(s);

// The host of a URL or of host[:port][/path], read like curl and wget: the user part ends at the "@" before the first
// / ? or #, also when there is a blank in it (wget, #744), and curl takes one to three slashes behind the scheme.
export const hostOf = (w) => (/^(?:[a-z][\w+.-]*:\/{1,3})?(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/\s?#]+)/i.exec(w) || [])[1] || '';
export const isUrl = (x) => /^[a-z][\w+.-]*:\/\//i.test(x);
const looksLikeHost = (x, h) => x.includes('://') || /^[\w-]+(\.[\w-]+)+$|^\[/.test(h);

// What curl or wget is told: the URLs, the hosts of the proxies and other servers it is sent through, whether the target
// comes from a file or an option that redirects it, whether everything goes to a local socket, and whether it writes files.
const PROXIES = { curl: ['x', 'proxy', 'preproxy', 'socks4', 'socks4a', 'socks5', 'socks5-hostname', 'proxy1.0', 'doh-url', 'ipfs-gateway'], wget: [] };
const HIDDEN_TARGET = { curl: ['K', 'config', 'resolve', 'connect-to', 'dns-servers'], wget: ['i', 'input-file', 'e', 'execute', 'B', 'base', 'config', 'use-askpass'] };
const WRITTEN = {
  curl: ['o', 'output', 'D', 'dump-header', 'c', 'cookie-jar', 'trace', 'trace-ascii', 'stderr', 'hsts', 'alt-svc', 'etag-save', 'libcurl', 'ssl-sessions'],
  wget: ['O', 'output-document', 'o', 'output-file', 'a', 'append-output', 'save-cookies', 'rejected-log', 'warc-file'],
};
const NOWHERE = new Set(['-', '/dev/null', '/dev/stdout', '/dev/stderr']);
/** @param {'curl' | 'wget'} c @param {string[]} a */
export function webRequest(c, a) {
  const read = readOptions(a, SPEC[c]);
  const toFile = valuesOf(read, ...WRITTEN[c]).some((f) => !NOWHERE.has(f));
  // Behind --next (-:) an option such as --unix-socket no longer counts.
  const socket = c === 'curl' && hasOption(read, 'unix-socket', 'abstract-unix-socket') && !hasOption(read, 'next', ':');
  return {
    urls: [...read.words, ...valuesOf(read, 'url')].filter((x) => !/^file:\//i.test(x)), proxies: valuesOf(read, ...PROXIES[c]), hidden: hasOption(read, ...HIDDEN_TARGET[c]), socket,
    writes: toFile || (c === 'curl' ? hasOption(read, 'O', 'remote-name', 'remote-name-all') || valuesOf(read, 'w', 'write-out').some((f) => f.includes('%output{'))
      : !hasOption(read, 'O', 'output-document', 'spider')),
  };
}
function curlToElsewhere(c, args) {
  const { urls, proxies, hidden, socket } = webRequest(c, args);
  if (socket) return false; // goes to a local socket, not to the host in the URL
  return hidden || [...urls, ...proxies].some((x) => { const h = hostOf(x); return h !== '' && !LOCAL_HOST.test(h) && looksLikeHost(x, h); });
}
// A URL starts at the first letter of its run of scheme characters: the lazy look-behind stops at the nearest letter,
// so a long run without :// is no longer tried from every letter (quadratic); the look-ahead keeps the look-behind
// away from positions that are no letter. Same matches as without both.
export const URL_OR_IP = /(?=[a-z])(?<![a-z][\w+.-]*?)[a-z][\w+.-]*:\/\/\S+|\b\d+\.\d+\.\d+\.\d+\b/gi;
// In text (bash -c "…", eval): every URL or IP after curl/wget that is not local.
function curlInText(s) {
  const m = /(?<![\w.-])(curl|wget)(?![\w.-])/.exec(s);
  if (!m) return false;
  return [...s.slice(m.index).matchAll(URL_OR_IP)].some((u) => !LOCAL_HOST.test(hostOf(u[0])));
}
// Does a Bash command go to another machine at all? Text that only ends up in a file (heredoc, quoted text as an
// argument) does not count.
export function toOtherMachine(cmd) {
  if (inlineCode(cmd) && networkCode(cmd)) return true;
  const bare = withoutHeredocs(cmd);
  const mentionsRemote = () => REMOTE_WORDS.some((re) => re.test(bare));
  // Commands inside commands: stay strict, search everywhere.
  if (nestedCommand(bare) && (mentionsRemote() || curlInText(bare))) return true;
  const parts = parse(bare);
  if (parts.open && mentionsRemote()) return true;
  const stateAt = shellStates(parts, bare, { isLocal: true });
  return parts.some((w, k) => partGoesOut(expandWords(w, stateAt(k))));
}
function partGoesOut(w) {
  const k = skipPrefixes(w);
  if (k >= w.length) return false;
  const word = w[k], c = baseName(word);
  if (/[$`]/.test(word)) return true; // command from a variable or a command: cannot see where it goes
  if (DISTANCE.has(c)) return true;
  const args = w.slice(k + 1);
  if (c === 'rsync') return args.some((a) => /^rsync:\/\//.test(a) || /^[^/.~-][^/\s]*:/.test(a));
  if (c === 'curl' || c === 'wget') return curlToElsewhere(c, args);
  return false;
}
// The command without heredoc content that only goes to a file (content to a shell, or unquoted with $( ), stays).
// Also the ones in a $( … ) inside quotes: git commit -m "$(cat <<'EOF' …)".
const NESTED_HEREDOCS_MAX = 4;
function withoutHeredocs(cmd, depth = 0) {
  if (!mayHaveHeredoc(cmd)) return cmd;
  const { bare: outer, docs } = splitHeredocs(cmd);
  let bare = outer;
  if (depth < NESTED_HEREDOCS_MAX) for (const text of parse(outer).flatMap((w) => w.commands ?? [])) if (mayHaveHeredoc(text)) bare = bare.replace(text, () => withoutHeredocs(text, depth + 1));
  const kept = docs.filter((doc) => TO_SHELL.test(doc.line) || (!doc.quoted && /\$\(|`/.test(doc.content))); // nosemgrep: regex_dos — literal words with fixed look-arounds
  return [bare, ...kept.map((doc) => doc.content)].join('\n');
}
