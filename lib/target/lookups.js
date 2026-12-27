// Commands that only look up or ping a name (dig, ping, getent hosts …): which names and servers do they reach?
// A name outside the network travels to the name server of its own domain, whichever resolver passes it on, so such a
// command can carry text out. Both the read-only check and the target analysis ask here.
import { isIP } from 'node:net';
import { staysInside } from './labels.js';

// Per command the short options that take a value, those whose value is a name to look up, and those after which the
// names cannot be seen (a file, a key file). long: the long options with a value, as the letter they stand for ('' without one); flags: one without a value that is also the beginning of another.
const TRACEROUTE = { first: 'f', gateway: 'g', gateways: 'g', interface: 'i', 'max-hops': 'm', 'max-hop': 'm', 'sim-queries': 'N', port: 'p', tos: 't', flowlabel: 'l', wait: 'w', queries: 'q', tries: 'q', source: 's', sendwait: 'z', module: 'M', type: 'M', options: 'O', sport: '', fwmark: '', protocol: '' };
const TOOLS = {
  ping: { value: 'ceFiIlmMNpQsStTwW' },
  ping6: { value: 'ceFiIlmMNpQsStTwW' },
  fping: {
    value: 'bBcCfHiIkOpQrStTxX', hidden: 'f',
    long: { size: 'b', backoff: 'B', count: 'c', vcount: 'C', file: 'f', ttl: 'H', interval: 'i', iface: 'I', fwmark: 'k', tos: 'O', period: 'p', squiet: 'Q', retry: 'r', src: 'S', timeout: 't', reachable: 'x', 'fast-reachable': 'X', 'seqmap-timeout': '' },
  },
  host: { value: 'cmNpRtW' },
  traceroute: { value: 'fgilmMNOpqstwz', host: 'g', first: true, long: TRACEROUTE },
  traceroute6: { value: 'fgilmMNOpqstwz', host: 'g', first: true, long: TRACEROUTE },
  tracepath: { value: 'lmp', first: true },
  mtr: {
    value: 'aBcfFGiILmMoPQsUXyYZ', hidden: 'F',
    long: { filename: 'F', address: 'a', bitpattern: 'B', 'report-cycles': 'c', 'first-ttl': 'f', gracetime: 'G', interval: 'i', interface: 'I', localport: 'L', 'max-ttl': 'm', mark: 'M', order: 'o', port: 'P', tos: 'Q', psize: 's', 'max-unknown': 'U', cache: 'X', ipinfo: 'y', timeout: 'Z', displaymode: '' }, flags: ['report'],
  },
  whois: { value: 'ghipqstTv', host: 'h', long: { host: 'h', port: 'p' } },
};
const DIG_FLAGS = '46dhimnruv';
const DIG_VALUE = 'bcfkpqtxy';
// nslookup options that change nothing about where the question goes; without a name it reads commands from its input.
const NSLOOKUP_OPTION = /^-(all|class|cl|debug|nodebug|d2|nod2|fail|nofail|po|port|q|query|querytype|recurse|norecurse|ret|retry|search|nosearch|ti|timeout|ty|type|vc|novc|version)(=\w+)?$/i;
const HOST_DATABASE = /^(hosts|ahosts|ahostsv4|ahostsv6|networks)$/;
const GETENT_OPTION = /^(--|-i|--no-idn|-s\w*|--service(=\w+)?)$/;
const FILTER_SEPARATOR = /[\s()=!<>|&]+/;

/** @typedef {{ hosts: string[], hidden: boolean }} Lookup */
/** @type {Record<string, (a: string[]) => Lookup>} */
const LOOKUPS = {
  dig: digLookup,
  drill: digLookup,
  nslookup: nslookupLookup,
  getent: getentLookup,
  ss: ssLookup,
  ...Object.fromEntries(Object.entries(TOOLS).map(([c, spec]) => [c, (a) => optionsLookup(a, spec)])),
};
export const looksUp = (c) => Object.hasOwn(LOOKUPS, c);
// → the names and servers this command asks for that are outside the network, and whether some cannot be seen.
/** @param {string} c @param {string[]} a @returns {Lookup} */
export function outsideLookups(c, a) {
  const { hosts, hidden } = LOOKUPS[c](a);
  return { hosts: hosts.map((h) => h.replace(/\/\d+$/, '')).filter((h) => !staysInside(h)), hidden };
}

// getopt style: bundled flags, and the first letter that takes a value uses the rest of the word or the next word.
function optionsLookup(a, { value, host = '', hidden = '', first = false, long = {}, flags = [] }) {
  const found = { hosts: [], hidden: false }, words = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--') { words.push(...a.slice(i + 1)); break; }
    if (!x.startsWith('-') || x === '-') { words.push(x); continue; }
    if (x.startsWith('--')) { if (longLookup(x, a[i + 1], { host, hidden, long, flags }, found)) i++; continue; }
    const k = [...x].findIndex((ch, n) => n > 0 && value.includes(ch));
    if (k < 0) continue;
    const v = x.slice(k + 1) || a[++i] || '';
    if (host.includes(x[k])) found.hosts.push(v);
    if (hidden.includes(x[k])) found.hidden = true;
  }
  found.hosts.push(...(first ? words.slice(0, 1) : words)); // first: a packet length can follow the name
  return found;
}
// --name=value, --name value, and the beginning of a name, as getopt_long takes them (#913). → true when the value was the next
// word. An option that is not known here with a value can hold anything.
function longLookup(x, next, { host, hidden, long, flags }, found) {
  const [, name, value] = /^--([^=]*)(?:=(.*))?$/s.exec(x); // nosemgrep: regex_dos — anchored, on one shell word
  const names = Object.keys(long), full = names.includes(name) ? [name] : names.filter((n) => name && n.startsWith(name));
  if (flags.includes(name)) return false;
  if (!full.length) { found.hidden ||= value !== undefined; return false; }
  for (const letter of new Set(full.map((n) => long[n]))) {
    if (letter && host.includes(letter)) found.hosts.push(value ?? next ?? '');
    if (letter && hidden.includes(letter)) found.hidden = true;
  }
  return value === undefined && full.length === 1;
}
function digLookup(a) {
  const found = { hosts: [], hidden: false };
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x.startsWith('@')) found.hosts.push(x.slice(1));
    else if (x.startsWith('+')) found.hidden ||= /=(?!\d+$)/.test(x); // +domain=x is a search domain
    else if (!x.startsWith('-')) found.hosts.push(x);
    else if (digOption(x, a[i + 1] ?? '', found)) i++;
  }
  return found;
}
// One word with dig options: flags, then at most one letter with a value. → true when that value is the next word.
function digOption(x, next, found) {
  let k = 1;
  while (DIG_FLAGS.includes(x[k] ?? '-')) k++;
  if (k === x.length && k > 1) return false; // only flags
  if (!DIG_VALUE.includes(x[k] ?? '-')) { found.hidden = true; return false; }
  const glued = x.slice(k + 1);
  if ('qx'.includes(x[k])) found.hosts.push(glued || next);
  if ('fky'.includes(x[k])) found.hidden = true;
  return !glued;
}
function nslookupLookup(a) {
  const hosts = a.filter((x) => !x.startsWith('-'));
  return { hosts, hidden: !hosts.length || a.some((x) => x.startsWith('-') && !NSLOOKUP_OPTION.test(x)) }; // nosemgrep: regex_dos — anchored literals
}
function getentLookup(a) {
  const at = a.findIndex((x) => HOST_DATABASE.test(x)); // nosemgrep: regex_dos — anchored literals
  return { hosts: at < 0 ? [] : a.slice(at + 1).filter((x) => !GETENT_OPTION.test(x)), hidden: false }; // nosemgrep: regex_dos — anchored literals
}
// A socket filter may hold host names, which ss looks up (dst example.com:443); addresses are only compared.
function ssLookup(a) {
  const names = a.flatMap((x) => x.split(FILTER_SEPARATOR)).filter((x) => x.includes('.')); // nosemgrep: regex_dos — one character class
  const hosts = names.map((x) => x.replace(/^inet6?:/, '').replace(/:[\w*-]*$/, '')); // nosemgrep: regex_dos — on one word without blanks
  return { hosts: hosts.filter((h) => !isIP(h.replace(/\/\d+$/, ''))), hidden: false }; // nosemgrep: regex_dos — on one word without blanks
}
