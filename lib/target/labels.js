// Labels for what goes out without a machine from the list, with reverse DNS for LAN addresses.
import { promises as dnsP } from 'node:dns';
import { isIP } from 'node:net';
import { config } from '../config.js';
import { origin } from '../network.js';
import { SELF_HOST, LOCAL_DOMAIN, SHORT_SUFFIX_RDNS, machineOfHost } from './machines.js';
import { firstVariable } from './variables.js';
import { L, F } from './label-words.js';

const RDNS_TIMEOUT_MS = 1000;
const RDNS_PENDING_MS = 5000;
const RDNS_HIT_MS = 3_600_000;
const RDNS_MISS_MS = 600_000;
const RDNS_CACHE_MAX = 500;
const LITERAL_HOSTS_MAX = 20;
const LABEL_MAX = 48;
const HOST_NAME_MAX = 253;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are stripped from labels on purpose
const withoutControls = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
// Without a "+" that stands alone, also at an end or where the text is cut off: what is put around it would make " + " of that,
// which separates the parts of a label (#916).
const noLonePlus = (s) => s.replace(/(^| )\++(?: \++)*(?= |$)/g, '$1').replace(/ {2,}/g, ' ').trim(); // nosemgrep: regex_dos — on one short line
export const clean = (s, n = LABEL_MAX) => noLonePlus(noLonePlus(withoutControls(s)).slice(0, n));
const PRIVATE_IP = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{0,2}:|fe80:)/i;
const IS_IP4 = /^\d{1,3}(\.\d{1,3}){3}$/;
// Host outside the list: LAN (private address, name without a dot, .lan/.local/.home/.internal) or internet.
function kindHost(h) {
  if (IS_IP4.test(h) || h.includes(':')) return PRIVATE_IP.test(h) ? 'lan' : 'internet';
  return !h.includes('.') || /\.(lan|local|home|internal|intranet|localdomain|home\.arpa)$/i.test(h) || LOCAL_DOMAIN.test(h) ? 'lan' : 'internet';
}
// Does a lookup of h, or a packet to it, stay inside? Only for a plain host name or address: a machine from the list, a
// private address, one of the own networks, or a name that no public name server answers for. ping also takes
// 3221226219, 0xc00002eb or 192.0.747 as an address, so a name that ends in a number is refused.
const HOST_NAME = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*$/;
const ENDS_IN_NUMBER = /(?:^|\.)(?:\d+|0x[0-9a-f]*)$/;
export function staysInside(h) {
  h = String(h ?? '').toLowerCase();
  if (h === '.') return true; // the root zone itself
  if (h.length > HOST_NAME_MAX) return false;
  h = h.replace(/^\[(.*)\]$/, '$1').replace(/\.$/, ''); // nosemgrep: regex_dos — at most HOST_NAME_MAX characters
  if (isIP(h)) return machineOfHost(h) !== null || origin(h) !== null || PRIVATE_IP.test(h); // nosemgrep: regex_dos — anchored literals
  return HOST_NAME.test(h) && !ENDS_IN_NUMBER.test(h) && (machineOfHost(h) !== null || kindHost(h) === 'lan'); // nosemgrep: regex_dos — at most HOST_NAME_MAX characters
}
// What the analysis of one command collects. m: the machines from the list; unknown, o: the uncertain targets as [kind,
// value]; hits: how often a target was found, so that a caller can see whether a part went anywhere; local: something also
// happens on this machine; remote: how deep we are in a command that runs on another machine; environment: what runs now finds a
// setting in its environment that is not known here (lib/target/environment.js).
/** @typedef {{ m: Set<string>, unknown: boolean, o: [string, string][], hits: number, local: boolean, remote: number, environment: boolean }} Findings */
/** @returns {Findings} */
export const newFindings = () => ({ m: new Set(), unknown: false, o: [], hits: 0, local: false, remote: 0, environment: false });
export function addMachine(acc, name) { acc.m.add(name); acc.hits++; }
export function unsure(acc, kind, value) {
  acc.unknown = true;
  acc.hits++;
  acc.o.push([kind, clean(value)]);
}

// Reverse DNS for LAN addresses outside the list. targetMachine() stays synchronous: only what is already in the
// cache counts, the query itself runs in the background; the permission dialog never waits for it. The name is only
// shown, next to the address: a device on the LAN can choose its own name, so it never decides which machine is meant.
const rdns = { cache: new Map(), resolver: null };
const shortHost = (n) => {
  n = String(n || '').toLowerCase().replace(/\.$/, '');
  return /^[a-z0-9][a-z0-9.-]{0,120}$/.test(n) ? n.replace(SHORT_SUFFIX_RDNS, '') : null;
};
function rdnsName(ip) {
  const r = rdns.cache.get(ip), now = Date.now();
  if ((r && r.until > now) || !config.network.reverse_dns) return r?.name ?? null;
  if (rdns.cache.size >= RDNS_CACHE_MAX) rdns.cache.delete(rdns.cache.keys().next().value);
  rdns.cache.set(ip, { name: r?.name ?? null, until: now + RDNS_PENDING_MS }); // do not ask twice while the answer is on its way
  try {
    rdns.resolver ??= new dnsP.Resolver({ timeout: RDNS_TIMEOUT_MS, tries: 1 });
    rdns.resolver.reverse(ip).then((n) => { const name = shortHost(n?.[0]); rdns.cache.set(ip, { name, until: Date.now() + (name ? RDNS_HIT_MS : RDNS_MISS_MS) }); },
      () => rdns.cache.set(ip, { name: null, until: Date.now() + RDNS_MISS_MS }));
  } catch { /* no resolver: then the IP */ }
  return r?.name ?? null;
}
// A host outside the list: an uncertain label.
export function foreignHost(h, acc) {
  h = String(h).toLowerCase();
  unsure(acc, kindHost(h), h);
}
// The host of ssh, curl … (user@host, host:port, [address]): a machine from the list, or an uncertain label.
export function hostTarget(word, acc, via) {
  let h = String(word ?? '').trim();
  h = h.slice(h.lastIndexOf('@') + 1); // like ssh: a user name may hold an @, a host name not
  if (!h) { unsure(acc, 'text', F.noTarget(via)); return; }
  if (/[$*?{}`()]/.test(h)) { unsure(acc, 'text', F.to(via, firstVariable(h) ?? (/\$\(|`/.test(h) ? '$(…)' : h))); return; } // nosemgrep: regex_dos — one character class
  h = h.startsWith('[') ? h.slice(1, h.indexOf(']')) : h.replace(/[:/].*$/, '');
  const m = machineOfHost(h);
  if (m === null) foreignHost(h, acc); else if (m !== SELF_HOST) addMachine(acc, m);
}
// URLs and LAN addresses that appear literally in code or text (a public IP only in a URL: bare numbers like
// 1.2.3.4 are often versions). A backslash ends the host there like a slash does (#745).
export function literalHosts(s) {
  const found = new Set();
  for (const r of s.matchAll(/\b(?:https?|wss?|ftps?|sftp|ssh|rsync|mqtts?|redis|postgres(?:ql)?|mysql):\/\/(?:[^@/\\\s'"`]*@)?(\[[0-9a-f:]+\]|[a-z0-9][\w.-]*)/gi)) found.add(r[1].replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase());
  for (const r of s.matchAll(/(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?![\w.]*\d|\/\d)/g)) if (PRIVATE_IP.test(r[1]) && !/\.(0|255)$/.test(r[1])) found.add(r[1]);
  return [...found].slice(0, LITERAL_HOSTS_MAX);
}
// Safety net for text that goes out but cannot be parsed: hosts outside the list with their own label, otherwise the generic one.
export function safetyNet(cmd, acc, label) {
  let n = 0;
  for (const h of literalHosts(cmd)) if (machineOfHost(h) === null) { unsure(acc, kindHost(h), h); n++; }
  if (!n) unsure(acc, 'text', label);
}
export function labels(acc) {
  const inet = [], lan = [], rest = [];
  for (const [s, v] of acc.o) {
    const list = s === 'internet' ? inet : s === 'lan' ? lan : rest;
    const name = s === 'lan' && IS_IP4.test(v) ? rdnsName(v) : null; // nosemgrep: regex_dos — anchored, bounded {1,3}
    const w = name ? `${v} ${name}` : v;
    if (w && !list.includes(w)) list.push(w);
  }
  const two = (a) => a.slice(0, 2).join(', ') + (a.length > 2 ? ` +${a.length - 2}` : '');
  const out = [];
  if (inet.length) out.push(F.internet(two(inet)));
  if (lan.length) out.push(F.notInList(two(lan)));
  out.push(...rest.slice(0, 3));
  if (rest.length > 3) out.push(F.more(rest.length - 3));
  if (!out.length) out.push(L.nothing);
  return out;
}
