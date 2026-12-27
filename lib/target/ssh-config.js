// What the ssh settings of the user (~/.ssh/config, and what it includes) make of a host name (#743): another address, a jump
// host, a program that runs here. That file belongs to the user Steward runs as, so a name that is known here means what the file
// makes of it at this moment. The system-wide settings belong to root and are not looked at.
import { globSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { STEWARD_HOME } from '../paths.js';
import { perTurn } from '../util.js';
import { sshOptions } from './shell.js';

const FOLDER = path.join(STEWARD_HOME, '.ssh');
const MAIN = path.join(FOLDER, 'config');
const SIZE_MAX = 256 * 1024, FILES_MAX = 50, DEPTH_MAX = 8;
const LINE = /^\s*"?([a-z]\w*)"?(?:\s*=\s*|\s+)(\S.*?)\s*$/i;
const OFF = /^"?(?:no|none|false)"?$/i;
// Harmless in the file of the user, unlike on a command line: they change which key is expected, not where it goes.
const NOT_STEERING = new Set(['hostkeyalias']);

/** @typedef {{ key: string, value: string, files?: string[] }} Line files: what an Include stands for */
const kept = perTurn(() => ({ files: /** @type {Map<string, Line[]>} */ (new Map()), hosts: /** @type {Map<string, SshHost>} */ (new Map()), includes: /** @type {string[]} */ ([]) }));
const words = (value) => (value.match(/"[^"]*"|\S+/g) ?? []).map((x) => x.replace(/^"(.*)"$/, '$1'));
/** @returns {Line[]} */
function linesOf(file) {
  const { files } = kept();
  let found = files.get(file);
  if (!found) {
    found = [];
    files.set(file, found);
    for (const text of readText(file).split('\n')) {
      const m = text.length > 4000 ? null : LINE.exec(text); // nosemgrep: regex_dos — on one line of at most 4000 characters
      if (m) found.push(lineOf(m[1].toLowerCase(), m[2]));
    }
  }
  return found;
}
function readText(file) {
  try { return statSync(file).size > SIZE_MAX ? '' : readFileSync(file, 'utf8'); } catch { return ''; /* not there, or not ours to read: ssh does not get further either */ }
}
/** @returns {Line} */
function lineOf(key, value) {
  if (key !== 'include') return { key, value };
  const patterns = words(value).map((x) => path.resolve(FOLDER, x.replace(/^~(?=\/)/, STEWARD_HOME)));
  kept().includes.push(...patterns);
  let files = [];
  try { files = patterns.flatMap((x) => globSync(x).sort()).slice(0, FILES_MAX); } catch { /* no such folder */ }
  return { key, value, files };
}
// The files that ~/.ssh/config takes in, as patterns.
export function sshIncludes() {
  const seen = new Set(), look = (file, depth) => {
    if (seen.has(file) || depth > DEPTH_MAX || seen.size > FILES_MAX) return;
    seen.add(file);
    for (const { files } of linesOf(file)) for (const f of files ?? []) look(f, depth + 1);
  };
  look(MAIN, 0);
  return kept().includes;
}

// Host and Match lines: does the block count for this name? 'maybe' when that depends on more than the name.
const namePattern = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`, 'i');
function listed(patterns, name) {
  if (patterns.some((p) => p.startsWith('!') && namePattern(p.slice(1)).test(name))) return false; // nosemgrep: regex_dos — a pattern of the user on one host name
  return patterns.some((p) => !p.startsWith('!') && namePattern(p).test(name)); // nosemgrep: regex_dos — as above
}
/** @returns {boolean | 'maybe' | 'runs'} */
function matchBlock(value, name) {
  const [kind = '', list = '', ...more] = words(value);
  if (/^!?exec$/i.test(kind) || more.some((x) => /^!?exec$/i.test(x))) return 'runs'; // nosemgrep: regex_dos — anchored literals
  if (/^all$/i.test(kind) && !list) return true;
  return /^(?:original)?host$/i.test(kind) && !more.length ? listed(list.split(','), name) : 'maybe'; // nosemgrep: regex_dos — anchored literals
}
// The settings ssh takes for this name: of each one the first value counts.
function settingsFor(name) {
  const found = { first: new Map(), keys: /** @type {string[]} */ ([]), maybe: new Map(), runs: false };
  readSettings(MAIN, { name, found, counts: true, depth: 0 });
  return found;
}
/** @param {string} file @param {{ name: string, found: ReturnType<typeof settingsFor>, counts: boolean | 'maybe', depth: number }} context counts: does the block this file is included in count? */
function readSettings(file, { name, found, counts: outer, depth }) {
  let counts = outer;
  for (const line of linesOf(file)) {
    if (line.key === 'host' || line.key === 'match') counts = blockCounts(line, outer, name, found);
    else if (counts && line.key === 'include') { if (depth < DEPTH_MAX) for (const f of line.files ?? []) readSettings(f, { name, found, counts, depth: depth + 1 }); }
    else if (counts) takeSetting(line, counts === 'maybe' ? found.maybe : found.first, found);
  }
}
/** @returns {boolean | 'maybe'} */
function blockCounts({ key, value }, outer, name, found) {
  if (!outer) return false;
  if (key === 'host') return listed(words(value), name) && outer;
  const counts = matchBlock(value, name);
  if (counts === 'runs') found.runs = true;
  return counts === 'runs' ? 'maybe' : counts && (outer === 'maybe' ? outer : counts);
}
function takeSetting({ key, value }, into, found) {
  if (key === 'identityfile') found.keys.push(words(value)[0] ?? '');
  if (!into.has(key)) into.set(key, value.replace(/^"(.*)"$/, '$1'));
}
const steering = (settings) => [...settings].filter(([key, value]) => !NOT_STEERING.has(key) && !OFF.test(value) && !(key === 'localcommand' || (key === 'permitlocalcommand' && !settings.has('localcommand'))))
  .map(([key, value]) => ({ name: 'o', value: `${key}=${value}` }));

/** @typedef {{ host: string, jumps: string[], hidden: boolean, port: string | null, keys: string[] }} SshHost */
/**
 * Where `ssh name` goes with these settings. hidden: a program runs, or it cannot be seen.
 * @param {string} name @returns {SshHost}
 */
export function sshHost(name) {
  const { hosts } = kept();
  let found = hosts.get(name);
  if (!found) {
    const { first, maybe, keys, runs } = settingsFor(name), hostName = first.get('hostname');
    first.delete('hostname');
    const { jumps, hidden } = sshOptions(steering(first)), other = sshOptions(steering(maybe));
    const host = (hostName ?? name).replace(/%(.)/g, (all, x) => (x === 'h' ? name : x === '%' ? '%' : all));
    found = {
      host, jumps, hidden: hidden || runs || other.hidden || other.jumps.length > 0 || /[%$]/.test(host), port: /^\d+$/.test(first.get('port') ?? '') ? first.get('port') : null,
      keys: keys.map((x) => x.replace(/^(?:~|%d|\$\{HOME\})(?=\/)/, STEWARD_HOME)).filter((x) => path.isAbsolute(x) && !/[%$]/.test(x)),
    };
    hosts.set(name, found);
  }
  return found;
}
// The bare name in what stands on a command line: user@host, [address], ssh://user@host:port/.
export const sshName = (word) => {
  const x = word.replace(/^(?:ssh|scp|sftp):\/\//, '').replace(/^[^/]*@/, '');
  return x.startsWith('[') ? x.slice(1, x.indexOf(']') < 0 ? undefined : x.indexOf(']')) : x.replace(/[:/].*$/s, '');
};
