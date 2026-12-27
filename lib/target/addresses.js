// Machines and hosts among the arguments of a command that is not known here.
import path from 'node:path';
import { config } from '../config.js';
import { HYPERVISOR, LOCAL_FQDN_ARG, PORTS, SELF_CT, SELF_HOST, SERIAL, machineOfHost, table } from './machines.js';
import { hostOf, isUrl } from './outbound.js';
import { addMachine, hostTarget, unsure } from './labels.js';
import { F } from './label-words.js';

// Commands for which an address as argument is only a mention (pattern, text, firewall rule, ping …).
export const TEXT = new Set(['grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack', 'sed', 'awk', 'gawk', 'mawk', 'echo', 'printf',
  'jq', 'yq', 'sort', 'uniq', 'cut', 'tr', 'wc', 'head', 'tail', 'column', 'test', '[', '[[', '((', 'true', 'false', ':', 'cat', 'ls',
  'stat', 'diff', 'comm', 'base64', 'md5sum', 'sha256sum', 'xxd', 'od', 'ssh-keygen', 'logger',
  'ping', 'ping6', 'fping', 'arping', 'traceroute', 'traceroute6', 'tracepath', 'mtr', 'dig', 'nslookup', 'host', 'drill', 'whois',
  'ufw', 'ip', 'iptables', 'ip6tables', 'nft', 'route', 'arp', 'tcpdump', 'ss', 'netstat', 'conntrack', 'ipcalc', 'sipcalc', 'getent',
  'for', 'select', 'case', 'export', 'local', 'declare', 'typeset', 'readonly', 'read', 'set', 'unset', 'alias', 'trap', 'exit', 'return',
  // The change-log commands and the fallback helper take free text and paths, never a target.
  ...config.change_log.commands, path.basename(config.paths.helpers.fallback)]);
// Options and words after which an address is a setting, not a target (--gw, nameserver, via …).
const SETTING = /^(--?(gw|gateway|nameserver|dns|dns-?servers?|searchdomain|ip6?|address|netmask|via|src|source|from|allow|deny|server)|nameserver|gw|via|server)$/i;
// Options whose value is the host a program connects to, and the programs where -h is that option.
const HOST_OPTION = /^--?(?:connect|host|hostname|endpoint|remote|peer|broker|url|uri|registry|repository|repo|index-url|extra-index-url|proxy|https?-proxy)$/i;
const SHORT_HOST = /^(?:mysql\w*|mariadb\w*|psql|pg_\w+|redis-cli|valkey-cli|mongosh?|mongodump|mosquitto_(?:pub|sub)|influx|ldap\w+|snmp\w+|smbclient)$/;
// Separate arguments that are themselves an address: URL, //host/share, IP, user@host, host:path.
const ADDRESS_FORMS = [
  /^[a-z][\w+.-]*:\/\/(?:[^@/?#\s]*@)?(\[[^\]]+\]|[^:/\s?#]+)/i,
  /^\/\/([^/\s]+)\//,
  /^(?:[\w.-]+@)?(\d{1,3}(?:\.\d{1,3}){3})(?::[\w/.~-]*)?$/,
  LOCAL_FQDN_ARG,
  /^[\w.-]+@([a-z][\w.-]*)(?::.*)?$/i,
];
// A known machine counts; unknown and local addresses do not count here.
function looseAddress(x) {
  for (const re of ADDRESS_FORMS) { const m = re.exec(x); if (m) return m[1]; }
  const m = /^([a-z][\w-]*):[\w/~.-]/i.exec(x);
  const known = m && machineOfHost(m[1]);
  return known && known !== SELF_HOST ? m[1] : '';
}
// The forms that are an address whatever the host is: a URL, and user@host:path. → the host or ''.
const NO_NETWORK_SCHEME = /^(?:file|data|unix|jar|blob|about|chrome|res|urn|sqlite|npipe|fd|memory|container|docker-archive|docker-daemon|oci|dir):/i;
function certainAddress(x) {
  if (/\s/.test(x) || NO_NETWORK_SCHEME.test(x)) return '';
  return isUrl(x) ? hostOf(x) : /^[\w.-]+@(\[[\da-f:]+\]|[a-z\d][\w.-]*):(?!\d+$)./i.exec(x)?.[1] ?? ''; // nosemgrep: regex_dos — anchored, on one shell word
}
// #236: `ct:<id>` / `vm:<id>` (the guest targets of run-on, brief, host-health) go through the hypervisor to that guest.
export function guestWord(x, acc) {
  const g = /^(?:ct|vm):(\d+)$/.exec(x);
  if (!g) return false;
  if (HYPERVISOR) addMachine(acc, HYPERVISOR);
  if (table.guest[g[1]]) addMachine(acc, table.guest[g[1]]);
  else if (Number(g[1]) !== SELF_CT) unsure(acc, 'text', F.notInList(x)); // this instance itself: as pct exec <own id>
  return true;
}
export function looseArguments(c, a, acc) {
  if (TEXT.has(c)) return;
  for (let i = 0; i < a.length; i++) {
    const [, option, value] = /^(--?[\w-]+)=([\s\S]*)$/.exec(a[i]) ?? [null, a[i - 1] ?? '', a[i]]; // nosemgrep: regex_dos — anchored, on one shell word
    if (SETTING.test(option)) continue;
    if (HOST_OPTION.test(option) || (option === '-h' && SHORT_HOST.test(c))) { connectsTo(value, acc); continue; }
    if (!guestWord(value, acc)) looseWord(value, acc);
  }
}
function looseWord(x, acc) {
  const h = looseAddress(x), m = h && machineOfHost(h);
  if (m && m !== SELF_HOST) addMachine(acc, m);
  else if (!m) { const foreign = certainAddress(x); if (foreign) hostTarget(foreign, acc, 'connection'); }
  if (/^\S+$/.test(x)) for (const [n, re] of PORTS) if (re.test(x)) addMachine(acc, n);
}
// The value of an option such as --host: a name, address or URL. A path or a word without a dot that is no machine is not one.
function connectsTo(x, acc) {
  const h = /^[\w.-]+(?::\d+)?$|:\/\/|^\[/.test(x) ? hostOf(x) : ''; // nosemgrep: regex_dos — anchored, on one shell word
  if (h && (machineOfHost(h) !== null || /[\w-]\.[a-z]{2,}$|^[\d.]+$|^\[/i.test(h))) hostTarget(h, acc, 'connection'); // nosemgrep: regex_dos — on one host name
}
export const addSerial = (words, acc) => { for (const [n, re] of SERIAL) if (words.some((x) => re.test(x))) addMachine(acc, n); };
