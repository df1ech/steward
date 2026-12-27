// Commands that only look up or ping a name (dig, ping, getent hosts …): which names and servers do they reach?
// A name outside the network travels to the name server of its own domain, whichever resolver passes it on, so such a
// command can carry text out. Both the read-only check and the target analysis ask here.
import { isIP } from 'node:net';
import { staysInside } from './labels.js';

// Per command the short options that take a value, those whose value is a name to look up, and those after which the
// names cannot be seen (a file, a key file).
const TOOLS = {
  ping: { value: 'ceFiIlmMNpQsStTwW' },
  ping6: { value: 'ceFiIlmMNpQsStTwW' },
  fping: { value: 'bBcCfHiIkOpQrStTxX', hidden: 'f' },
  host: { value: 'cmNpRtW' },
  traceroute: { value: 'fgilmMNOpqstwz', host: 'g', first: true },
  traceroute6: { value: 'fgilmMNOpqstwz', host: 'g', first: true },
  tracepath: { value: 'lmp', first: true },
  mtr: { value: 'aBcfFGiILmMoPQsUXyYZ', hidden: 'F' },
  whois: { value: 'ghipqstTv', host: 'h' },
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
function optionsLookup(a, { value, host = '', hidden = '', first = false }) {
  const found = { hosts: [], hidden: false }, words = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--') { words.push(...a.slice(i + 1)); break; }
    if (!x.startsWith('-') || x === '-') { words.push(x); continue; }
    if (x.startsWith('--')) continue;
    const k = [...x].findIndex((ch, n) => n > 0 && value.includes(ch));
    if (k < 0) continue;
    const v = x.slice(k + 1) || a[++i] || '';
    if (host.includes(x[k])) found.hosts.push(v);
    if (hidden.includes(x[k])) found.hidden = true;
  }
  found.hosts.push(...(first ? words.slice(0, 1) : words)); // first: a packet length can follow the name
  return found;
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
