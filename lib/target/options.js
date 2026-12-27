// The options of a command line, read the way getopt does: which words are options or their values, and which are left.
// A word taken for the value of an option when it is none would hide a host or a command, so each program has its own
// table, and an option that is not in the table never takes the next word.

/**
 * @typedef {object} OptionSpec
 * @property {string} [value]      letters that take a value: the rest of the word, or the next word
 * @property {string} [glued]      letters whose value can only be the rest of the word (xargs -i)
 * @property {string} [flags]      letters without a value; when given, any other letter makes the result `unknown`
 * @property {string[]} [long]     long options that take a value: --name=x or the next word
 * @property {string[]} [longFlags] long options without one (or only as --name=x); when given, others are `unknown`
 * @property {boolean} [abbreviated] the beginning of a long name is enough (getopt_long)
 * @property {boolean} [permute]   options also count after the first other word
 */
/**
 * @typedef {{ name: string, value: string | null }} Option value is null for an option without one, '' when it is missing
 * @typedef {{ options: Option[], words: string[], next: number, unknown: boolean }} ParsedOptions
 *   words: what is left over; next: the index of the first word that is no option (without permute)
 */
/** @param {string[]} a @param {OptionSpec} [spec] @returns {ParsedOptions} */
export function readOptions(a, spec = {}) {
  const out = optionsAt(a, 0, spec);
  return { ...out, words: [...out.words, ...a.slice(out.next)] };
}
// The same from word `start` on. words holds only what stood between the options, so that a long line of prefixes (env env
// env …) is not copied for each of them.
/** @param {string[]} a @param {number} start @param {OptionSpec} [spec] @returns {ParsedOptions} */
export function optionsAt(a, start, spec = {}) {
  /** @type {ParsedOptions} */
  const out = { options: [], words: [], next: 0, unknown: false };
  let i = start;
  for (; i < a.length; i++) {
    const x = a[i];
    if (x === '--') { i++; break; }
    if (!x.startsWith('-') || x === '-') {
      if (!spec.permute) break;
      out.words.push(x);
    } else if (x.startsWith('--') ? longOption(x, a[i + 1], spec, out) : shortOptions(x, a[i + 1], spec, out)) i++;
  }
  out.next = Math.min(i, a.length);
  return out;
}
// Both return true when the value was the next word.
/** @param {string} x @param {string | undefined} next @param {OptionSpec} spec @param {ParsedOptions} out */
function longOption(x, next, { long = [], longFlags, abbreviated = false }, out) {
  const [, name, value] = /^--([^=]*)(?:=(.*))?$/s.exec(x); // nosemgrep: regex_dos — anchored, on one shell word
  const names = (list) => (list.includes(name) ? name : abbreviated && name ? list.find((l) => l.startsWith(name)) : undefined);
  const flag = longFlags && names(longFlags), full = flag && !long.includes(name) ? undefined : names(long);
  if (longFlags && !flag && !full) out.unknown = true;
  if (value !== undefined || !full) { out.options.push({ name: full ?? flag ?? name, value: value ?? null }); return false; }
  out.options.push({ name: full, value: next ?? '' });
  return true;
}
/** @param {string} x @param {string | undefined} next @param {OptionSpec} spec @param {ParsedOptions} out */
function shortOptions(x, next, { value = '', glued = '', flags }, out) {
  for (let k = 1; k < x.length; k++) {
    const rest = x.slice(k + 1);
    if (value.includes(x[k])) { out.options.push({ name: x[k], value: rest || (next ?? '') }); return !rest; }
    if (glued.includes(x[k])) { out.options.push({ name: x[k], value: rest || null }); return false; }
    if (flags !== undefined && !flags.includes(x[k])) out.unknown = true;
    out.options.push({ name: x[k], value: null });
  }
  return false;
}
// The values of the options with one of these names.
export const valuesOf = ({ options }, ...names) => options.filter((o) => names.includes(o.name) && o.value !== null).map((o) => o.value);
export const hasOption = ({ options }, ...names) => options.some((o) => names.includes(o.name));

/** @type {Record<string, OptionSpec>} */
export const SPEC = {
  ssh: { value: 'BbcDEeFIiJLlmOoPpQRSWw' },
  autossh: { value: 'BbcDEeFIiJLlMmOoPpQRSWw' }, // -M is the monitoring port here
  scp: { value: 'cDFiJloPSX' },
  sftp: { value: 'BbcDFiJloPRSsX' },
  'ssh-copy-id': { value: 'Fopt', glued: 'i' },
  mosh: { value: 'p', long: ['client', 'server', 'predict', 'family', 'port', 'bind-server', 'ssh', 'experimental-remote-ip'], abbreviated: true },
  sshfs: { value: 'opF', permute: true },
  rsync: {
    value: 'BTefM@', permute: true,
    long: ['address', 'backup-dir', 'block-size', 'bwlimit', 'checksum-choice', 'checksum-seed', 'chmod', 'chown', 'compare-dest', 'compress-choice', 'compress-level', 'config',
      'contimeout', 'copy-as', 'copy-dest', 'debug', 'dparam', 'early-input', 'exclude', 'exclude-from', 'files-from', 'filter', 'groupmap', 'iconv', 'include', 'include-from', 'info', 'link-dest',
      'log-file', 'log-file-format', 'log-format', 'max-alloc', 'max-delete', 'max-size', 'min-size', 'modify-window', 'only-write-batch', 'out-format', 'outbuf', 'partial-dir', 'password-file',
      'port', 'protocol', 'read-batch', 'remote-option', 'rsh', 'rsync-path', 'skip-compress', 'sockopts', 'stop-after', 'stop-at', 'suffix', 'temp-dir', 'timeout', 'usermap', 'write-batch'],
  },
  curl: {
    value: 'ACDEFHKPQTUXYbcdehmortuwxyz', permute: true,
    long: ['abstract-unix-socket', 'alt-svc', 'aws-sigv4', 'cacert', 'capath', 'cert', 'cert-type', 'ciphers', 'config', 'connect-timeout', 'connect-to', 'continue-at', 'cookie', 'cookie-jar',
      'create-file-mode', 'crlfile', 'curves', 'data', 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode', 'delegation', 'dns-interface', 'dns-ipv4-addr', 'dns-ipv6-addr', 'dns-servers',
      'doh-url', 'dump-header', 'ech', 'egd-file', 'engine', 'etag-compare', 'etag-save', 'expect100-timeout', 'form', 'form-string', 'ftp-account', 'ftp-alternative-to-user', 'ftp-method',
      'ftp-port', 'ftp-ssl-ccc-mode', 'happy-eyeballs-timeout-ms', 'haproxy-clientip', 'header', 'help', 'hostpubmd5', 'hostpubsha256', 'hsts', 'interface', 'ip-tos', 'ipfs-gateway', 'json',
      'keepalive-cnt', 'keepalive-time', 'key', 'key-type', 'krb', 'libcurl', 'limit-rate', 'local-port', 'login-options', 'mail-auth', 'mail-from', 'mail-rcpt', 'max-filesize', 'max-redirs',
      'max-time', 'netrc-file', 'noproxy', 'oauth2-bearer', 'output', 'output-dir', 'parallel-max', 'pass', 'pinnedpubkey', 'preproxy', 'proto', 'proto-default', 'proto-redir', 'proxy',
      'proxy-cacert', 'proxy-capath', 'proxy-cert', 'proxy-cert-type', 'proxy-ciphers', 'proxy-crlfile', 'proxy-header', 'proxy-key', 'proxy-key-type', 'proxy-pass', 'proxy-pinnedpubkey',
      'proxy-service-name', 'proxy-tls13-ciphers', 'proxy-tlsauthtype', 'proxy-tlspassword', 'proxy-tlsuser', 'proxy-user', 'proxy1.0', 'pubkey', 'quote', 'random-file', 'range', 'rate',
      'referer', 'request', 'request-target', 'resolve', 'retry', 'retry-delay', 'retry-max-time', 'sasl-authzid', 'service-name', 'sigalgs', 'socks4', 'socks4a', 'socks5',
      'socks5-gssapi-service', 'socks5-hostname', 'speed-limit', 'speed-time', 'ssl-sessions', 'stderr', 'telnet-option', 'tftp-blksize', 'time-cond', 'tls-max', 'tls13-ciphers', 'tlsauthtype',
      'tlspassword', 'tlsuser', 'trace', 'trace-ascii', 'trace-config', 'unix-socket', 'upload-file', 'upload-flags', 'url', 'url-query', 'user', 'user-agent', 'variable', 'vlan-priority', 'write-out'],
  },
  wget: {
    value: 'aABDeIilOoPQRtTUwX', permute: true, abbreviated: true,
    long: ['accept', 'accept-regex', 'append-output', 'backups', 'base', 'bind-address', 'body-data', 'body-file', 'ca-certificate', 'ca-directory', 'certificate', 'certificate-type', 'ciphers',
      'compression', 'config', 'connect-timeout', 'crl-file', 'cut-dirs', 'default-page', 'directory-prefix', 'dns-timeout', 'domains', 'egd-file', 'exclude-directories', 'exclude-domains',
      'execute', 'follow-tags', 'ftp-password', 'ftp-user', 'header', 'http-password', 'http-user', 'ignore-tags', 'include-directories', 'input-file', 'level', 'limit-rate', 'load-cookies',
      'local-encoding', 'method', 'output-document', 'output-file', 'password', 'pinnedpubkey', 'post-data', 'post-file', 'prefer-family', 'private-key', 'private-key-type', 'progress',
      'proxy-password', 'proxy-user', 'quota', 'random-file', 'read-timeout', 'referer', 'regex-type', 'reject', 'reject-regex', 'rejected-log', 'remote-encoding', 'report-speed',
      'restrict-file-names', 'retry-on-http-error', 'save-cookies', 'secure-protocol', 'start-pos', 'timeout', 'tries', 'use-askpass', 'user', 'user-agent', 'wait', 'waitretry', 'warc-dedup',
      'warc-file', 'warc-header', 'warc-max-size', 'warc-tempdir'],
  },
};
