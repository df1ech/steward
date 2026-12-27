// The known machines: config [target.*], supplemented by machines.json, and host → machine lookup.
import { readFileSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { escapeRe } from '../util.js';
import { looksLikeLabel } from './label-words.js';
import { rootOwned } from './declared.js';

export const SELF_CT = config.self.ct_id; // CT number of this instance, shown to the model and the user
export const SELF_NAME = config.self.name;
// How texts name this machine: "CT <id>" in a container, otherwise its host name (ct_id 0 = not a container, where
// "CT 0" would name nothing).
export const selfPlace = (ct = SELF_CT) => (ct ? `CT ${ct}` : hostname());
export const SELF_HOST = 'local'; // what machineOfHost returns for this machine itself (lib/ssh-identity.js compares it)
const TARGETS = Object.values(config.target);

const MACHINES_RECHECK_MS = 30_000;
const MACHINES_FILE_MAX_ENTRIES = 500;
export const ESC = escapeRe;
export const DOMAIN_SUFFIX = config.network.domains.length ? `\\.(?:${config.network.domains.map(ESC).join('|')})` : '(?!)';
export const LOCAL_DOMAIN = new RegExp(`${DOMAIN_SUFFIX}$`, 'i');
// A serial device with a trailing number matches any number (the number can change after a replug).
const serialRe = (dev) => ESC(dev).replace(/\d+$/, '\\d+');
export const SERIAL = TARGETS.flatMap((t) => t.serial_devices.map((d) => [t.name, new RegExp(serialRe(d))]));
// user@host.<domain>[:path] as a separate argument (rsync/scp style) with a local domain suffix.
export const LOCAL_FQDN_ARG = new RegExp(`^(?:[\\w.-]+@)?([a-z][\\w-]*(?:\\.[\\w-]+)*${DOMAIN_SUFFIX})(?::[\\w/.~-]*)?$`, 'i');
export const TMUX = TARGETS.flatMap((t) => t.tmux_sessions.map((s) => [t.name, s]));
export const PORTS = TARGETS.flatMap((t) => t.ports.map((p) => [t.name, new RegExp(`:${p}\\b`)]));
const wordEnd = (s) => (/\w$/.test(s) ? '\\b' : '');

// Mentions of a target anywhere in a text (used where the text cannot be parsed, and for code).
function machineTest(t) {
  const parts = [
    ...t.addresses.map((a) => `${ESC(a)}\\b`),
    ...[...t.commands, ...t.words].map((w) => `\\b${ESC(w)}${wordEnd(w)}`),
    ...t.serial_devices.map(serialRe),
    ...t.ports.map((p) => `(?<!\\d)${p}(?!\\d)`),
    ...t.hostnames.map((h) => `(?<![\\w.-])${ESC(h)}${DOMAIN_SUFFIX}`),
    ...t.fqdns.map((f) => `(?<![\\w.-])${ESC(f)}\\b`),
  ];
  return new RegExp(parts.join('|') || '(?!)');
}
// Host name match per target: a bare hostname, optionally with a network.domains suffix, or an exact fqdn.
function hostRe(t) {
  const parts = [...(t.hostnames.length ? [`^(${t.hostnames.map(ESC).join('|')})(${DOMAIN_SUFFIX})?$`] : []), ...t.fqdns.map((f) => `^${ESC(f)}$`)];
  return parts.length ? new RegExp(parts.join('|')) : /(?!)/;
}

const BASE = {
  machines: TARGETS.map((t) => ({ name: t.name, test: machineTest(t) })),
  hosts: Object.fromEntries(TARGETS.map((t) => [t.name, { ip: [...t.addresses], name: hostRe(t) }])),
  guest: Object.fromEntries(TARGETS.filter((t) => t.guest_id).map((t) => [t.guest_id, t.name])),
  valid: [...TARGETS.map((t) => t.name), SELF_NAME, 'internet'],
};
// Helper scripts with a machine in their name (<target>-wachtrij.sh, backups-naar-<target>.sh, …) go there (script_words).
export const NAME_IN_SCRIPT = TARGETS.filter((t) => t.script_words.length)
  .map((t) => [t.name, new RegExp(`(^|[^a-z])(${t.script_words.map(ESC).join('|')})([^a-z]|$)`)]);
// MCP server name → target name, and the read-only tool pattern per server (config [mcp_server.*]).
export const MCP = Object.fromEntries(Object.entries(config.mcp_server).filter(([, s]) => config.target[s.target]).map(([n, s]) => [n, config.target[s.target].name]));
// Site commands that only read with given leading arguments (target read_only_commands): name → [[arg, ...], ...].
export const READ_ONLY_COMMANDS = new Map();
for (const t of Object.values(config.target)) {
  for (const entry of t.read_only_commands) {
    const [name, ...args] = entry.trim().split(/\s+/);
    if (name) READ_ONLY_COMMANDS.set(name, [...(READ_ONLY_COMMANDS.get(name) || []), args]);
  }
}
/** @type {[string, RegExp][]} */
export const MCP_READONLY = Object.entries(config.mcp_server).filter(([, s]) => s.readonly_tool_pattern).map(([n, s]) => [`mcp__${n}__`, new RegExp(s.readonly_tool_pattern)]);
// The target that runs the Proxmox commands (pct, qm, …): the one with a proxmox-snapshot fallback or the pct command.
export const HYPERVISOR = (TARGETS.find((t) => t.fallback.kind === 'proxmox-snapshot') || TARGETS.find((t) => t.commands.includes('pct')))?.name ?? null;

// machines.json (written at night by deploy/helpers/steward-machines) supplements the fixed list. Same IP, guest number
// or hostname as a fixed machine = that machine (the fixed name stays); the rest is added. A rule on a machine covers
// every address the list gives it, so the list only counts when nobody but root can change it. If the file is missing,
// broken or not root's, only the fixed list applies.
const MACHINES_FILE = config.paths.machines_json;
// The place of the list before it had to be root's. What is there is only a proposal, shown on the status page.
const PROPOSED_FILE = path.join(config.paths.data_dir, 'machines.json');
let isTrusted = rootOwned;
// For the tests, which cannot make a root-owned file.
export function trustMachinesFile(check) { isTrusted = check; machinesFile.key = null; }
const NAME_OK = /^[\p{L}\p{N}][\p{L}\p{N} ()._-]{0,39}$/u;
const HOSTNAME_OK = /^[a-z0-9][a-z0-9-]{0,62}$/;
const IP_OK = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
// Optional "ssh_key" per entry: a file name in the ssh dir or an absolute path (see lib/ssh-identity.js).
const SSH_KEY_OK = (k) => typeof k === 'string' && (/^[\w.@+-]{1,100}$/.test(k) || /^\/[\w.@+/-]{1,200}$/.test(k)) && !k.split('/').includes('..') && k !== '.';

export const SELF_HOSTS = [...config.self.addresses.map(ESC), ...(config.auth.rp_id ? [ESC(config.auth.rp_id)] : [])];
export const LOCAL_HOST = new RegExp(`^(localhost|127\\.\\d+\\.\\d+\\.\\d+|0\\.0\\.0\\.0|::1|\\[::1\\]${SELF_HOSTS.map((h) => `|${h}`).join('')})$`, 'i');
const SELF_NAME_RE = config.self.hostnames.length ? new RegExp(`^(${config.self.hostnames.map(ESC).join('|')})(${DOMAIN_SUFFIX})?$`) : /(?!)/;
const SHORT_SUFFIX = new RegExp(`(${DOMAIN_SUFFIX}|\\.local|\\.lan)$`);
export const SHORT_SUFFIX_RDNS = new RegExp(`(${DOMAIN_SUFFIX}|\\.local|\\.lan|\\.home\\.arpa)$`);

// The current machine table; replaced as a whole by loadMachines() when machines.json changes.
export let table = buildTable([]);
const machinesFile = { key: null, checkedAt: 0, state: 'missing' };

function readList(file) {
  const j = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(j?.machines)) throw new Error('no list of machines');
  return j.machines;
}

export function loadMachines() {
  const now = Date.now();
  if (machinesFile.key !== null && now - machinesFile.checkedAt < MACHINES_RECHECK_MS) return;
  machinesFile.checkedAt = now;
  let key = '';
  let state = 'missing';
  try {
    const s = statSync(MACHINES_FILE);
    state = isTrusted(MACHINES_FILE) ? 'ok' : 'untrusted';
    key = `${state}:${s.mtimeMs}:${s.size}`;
  } catch { /* no file: fixed list */ }
  if (key === machinesFile.key) return;
  let list = [];
  if (state === 'ok') try { list = readList(MACHINES_FILE); } catch { state = 'broken'; }
  Object.assign(machinesFile, { key, state });
  try { table = buildTable(list); } catch { table = buildTable([]); }
}

function buildTable(list) {
  const t = {
    machines: [...BASE.machines],
    hosts: Object.fromEntries(Object.entries(BASE.hosts).map(([k, v]) => [k, { ...v, ip: [...v.ip], extra: [] }])),
    guest: { ...BASE.guest },
    valid: [...BASE.valid],
    sshKey: {},
  };
  const build = { t, ipOf: new Map(), extraTest: {} };
  for (const [k, v] of Object.entries(t.hosts)) for (const ip of v.ip) build.ipOf.set(ip, k);
  for (const e of list.slice(0, MACHINES_FILE_MAX_ENTRIES)) {
    const entry = fileEntry(e);
    if (!entry || isSelfEntry(entry)) continue;
    const free = {
      ips: entry.ips.filter((x) => !build.ipOf.has(x)),
      hn: entry.hn.filter((x) => x.length >= 3 && machineOfHost(x, t.hosts) === null),
    };
    const base = baseMachineOf(entry, build.ipOf);
    if (base) mergeIntoBase(build, base, entry, free);
    else addMachine(build, entry, free);
  }
  t.machines = t.machines.map((m) => {
    const x = build.extraTest[m.name];
    return x ? { name: m.name, test: new RegExp(`${m.test.source}|${x.join('|')}`) } : m;
  });
  return t;
}
// The usable fields of one machines.json entry, or null if it is not an object.
function fileEntry(e) {
  if (!e || typeof e !== 'object') return null;
  return {
    raw: e,
    ips: (Array.isArray(e.ip) ? e.ip : []).filter((x) => typeof x === 'string' && IP_OK.test(x)),
    hn: (Array.isArray(e.hostnames) ? e.hostnames : []).filter((x) => typeof x === 'string' && HOSTNAME_OK.test(x)),
    guest: Number.isInteger(e.guest) && e.guest > 0 && e.guest < 1e6 ? e.guest : null,
  };
}
const isSelfEntry = ({ ips, hn, guest }) => guest === Number(SELF_CT) || ips.some((x) => LOCAL_HOST.test(x)) || hn.some((x) => machineOfHost(x) === SELF_HOST);
function baseMachineOf({ ips, hn, guest }, ipOf) {
  return ips.map((x) => ipOf.get(x)).find(Boolean) || (guest && BASE.guest[guest])
    || Object.keys(BASE.hosts).find((k) => hn.some((x) => BASE.hosts[k].name.test(x))) || null;
}
const extraPatterns = (ips, hn) => [...ips.map((x) => `(?<![\\d.])${ESC(x)}(?!\\d)`), ...hn.map((x) => `(?<![\\w.-])${ESC(x)}${DOMAIN_SUFFIX}\\b`)];
function mergeIntoBase({ t, ipOf, extraTest }, base, entry, free) {
  if (SSH_KEY_OK(entry.raw.ssh_key) && !t.sshKey[base]) t.sshKey[base] = entry.raw.ssh_key;
  t.hosts[base].ip.push(...free.ips);
  t.hosts[base].extra.push(...free.hn);
  for (const x of free.ips) ipOf.set(x, base);
  if (entry.guest && !t.guest[entry.guest]) t.guest[entry.guest] = base;
  if (!free.ips.length && !free.hn.length) return;
  extraTest[base] ??= [];
  extraTest[base].push(...extraPatterns(free.ips, free.hn));
}
function addMachine({ t, ipOf }, entry, free) {
  const name = typeof entry.raw.name === 'string' ? entry.raw.name.trim() : '';
  if (!NAME_OK.test(name) || looksLikeLabel(name) || t.valid.includes(name) || (!free.ips.length && !free.hn.length)) return;
  const nameRe = free.hn.length ? new RegExp(`^(${free.hn.map(ESC).join('|')})(${DOMAIN_SUFFIX}|\\.local|\\.lan)?$`) : /(?!)/;
  t.hosts[name] = { ip: free.ips, name: nameRe, extra: [] };
  for (const x of free.ips) ipOf.set(x, name);
  t.machines.push({ name, test: new RegExp(extraPatterns(free.ips, free.hn).join('|')) });
  if (entry.guest && !t.guest[entry.guest]) t.guest[entry.guest] = name;
  if (SSH_KEY_OK(entry.raw.ssh_key)) t.sshKey[name] = entry.raw.ssh_key;
  t.valid.push(name);
}

// For the status page: → { file, state ('ok', 'missing', 'untrusted' or 'broken'), known (number of machines), proposed
// (names in the old list in the data folder with an address or host name that no machine has) }.
export function machinesState() {
  machinesFile.checkedAt = 0;
  loadMachines();
  let list = [];
  if (PROPOSED_FILE !== MACHINES_FILE) try { list = readList(PROPOSED_FILE); } catch { /* none */ }
  // A host name of under 3 characters is never taken over (buildTable), so it says nothing about a machine being new (#357).
  const isNew = (e) => e && !isSelfEntry(e) && [...e.ips, ...e.hn.filter((x) => x.length >= 3)].some((x) => machineOfHost(x) === null);
  const proposed = list.slice(0, MACHINES_FILE_MAX_ENTRIES).filter((e) => isNew(fileEntry(e))).map((e) => String(e.name ?? '')).filter((n) => NAME_OK.test(n));
  return { file: MACHINES_FILE, state: machinesFile.state, known: table.machines.length, proposed };
}

// Host (user@host, IP, hostname) → machine name, SELF_HOST or null (not in the list).
export function machineOfHost(h, hosts = table.hosts) {
  h = String(h || '').trim().toLowerCase().replace(/^[^@]*@/, '').replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return null;
  if (LOCAL_HOST.test(h) || SELF_NAME_RE.test(h)) return SELF_HOST; // nosemgrep: regex_dos — anchored alternation of escaped names
  const short = h.replace(SHORT_SUFFIX, '');
  for (const [m, d] of Object.entries(hosts)) if (d.ip.includes(h) || d.name.test(h) || d.extra?.includes(short)) return m; // nosemgrep: regex_dos — anchored alternation of escaped names
  return null;
}

// Valid machine names for the Machines line in work plans and for rules.
export const machineValid = (n) => { loadMachines(); return table.valid.includes(n) || /^MCP-server \S+$/.test(n); };
// No fixed machine (a label, a script, a variable, …): such a target stays orange and never gets a rule.
export function isUncertain(machine) {
  if (!machine) return true;
  return String(machine).split(' + ').some((m) => !machineValid(m));
}
// The Proxmox guest number of a machine name, or null.
export function guestNumber(name) {
  loadMachines();
  for (const [k, v] of Object.entries(table.guest)) if (v === name) return Number(k);
  return null;
}
export function sshKeyOf(machine) { loadMachines(); return machine && Object.hasOwn(table.sshKey, machine) ? table.sshKey[machine] : null; }
// IP addresses of a machine (fixed list + machines.json), for bin/ssh-keys-per-target.sh.
export function machineIps(machine) { loadMachines(); return [...(table.hosts[machine]?.ip || [])]; }
export function hostMachine(h) { loadMachines(); return machineOfHost(h); }
