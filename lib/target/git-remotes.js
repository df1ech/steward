// Where git goes when the command does not say it (#746): the remotes in the settings of the repository, with what the settings
// of the user make of their addresses (url.….insteadOf, a proxy, core.sshCommand).
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { STEWARD_HOME } from '../paths.js';
import { gitlinks } from './git-index.js';
import { gitConfigText, gitDirs, gitSettings, gitUserFiles } from './planted.js';
import { hostOf, isUrl } from './outbound.js';

const INCLUDE_DEPTH = 10;
const SUBMODULE_DEPTH = 5;
const COLON_ADDRESS = /^(?:[^\s:/@]+@)?(\[[\da-f:]+\]|[\w.-]+):(?!:).*$/i;

/**
 * @typedef {{ hosts: string[], web: string[], commands: string[], hidden: boolean }} GitTargets
 *   hosts: reached with ssh; web: with another protocol; commands: shell texts git runs; hidden: it goes somewhere that cannot be seen
 */
/** @returns {GitTargets} */
export const noTargets = () => ({ hosts: [], web: [], commands: [], hidden: false });
// An address as git reads it: helper::address, a URL, host:path, otherwise a path on this machine.
/** @param {string} address @param {GitTargets} found */
export function addressTarget(address, found) {
  const helper = /^(\w+)::(.*)$/s.exec(address); // nosemgrep: regex_dos — anchored, on one address
  if (helper) {
    found.hidden = true;
    if (helper[1] === 'ext') found.commands.push(helper[2].replace(/%[ sSgGV]/g, ' '));
  } else if (isUrl(address)) {
    if (/^file:/i.test(address)) return;
    const host = hostOf(address);
    if (!host || /\s/.test(address)) found.hidden = true; else (/^(?:git\+)?ssh(?:\+git)?:/i.test(address) ? found.hosts : found.web).push(host);
  } else {
    const colon = COLON_ADDRESS.exec(address); // nosemgrep: regex_dos — anchored, on one address
    if (colon) found.hosts.push(colon[1]); else if (/[$`]/.test(address)) found.hidden = true;
  }
}

// ---- the settings ----
const settingValue = (text) => (/^(?:"(?:[^"\\]|\\.)*"|[^"#;])*/.exec(text)?.[0] ?? '').trim().replace(/"((?:[^"\\]|\\.)*)"/g, '$1').replace(/\\(["\\])/g, '$1'); // nosemgrep: regex_dos — the alternatives start differently
const nameOf = (key) => { const from = key.indexOf('.'), to = key.lastIndexOf('.'); return key.slice(0, from).toLowerCase() + key.slice(from, to) + key.slice(to).toLowerCase(); }; // only the middle is case sensitive
const MATTERS = /^(?:url|remote|remotes|branch|http|https|submodule|lfs|svn-remote)\.|^core\.(?:sshcommand|gitproxy)$/;
/** @typedef {{ all: [string, string][], hidden: boolean }} Settings */
function readFile(file, into, depth, changed) {
  const text = changed(file) ? null : gitConfigText(file), settings = text === null ? null : gitSettings(text);
  if (settings === null) { into.hidden = true; return; }
  for (const [key, raw] of settings) {
    const name = nameOf(key), value = settingValue(raw);
    if (!/^include(?:if\..*)?\.path$/s.test(name)) { into.all.push([name, value]); continue; } // nosemgrep: regex_dos — on one name
    if (depth >= INCLUDE_DEPTH) { into.hidden = true; continue; }
    const included = path.resolve(path.dirname(file), value.replace(/^~(?=\/)/, STEWARD_HOME));
    if (name === 'include.path') { readFile(included, into, depth + 1, changed); continue; }
    const maybe = { all: /** @type {[string, string][]} */ ([]), hidden: false }; // includeIf: only a problem when it says where to go
    readFile(included, maybe, depth + 1, changed);
    if (maybe.hidden || maybe.all.some(([k]) => MATTERS.test(k))) into.hidden = true; // nosemgrep: regex_dos — anchored literals
  }
}
/** The settings git uses in this folder; repo is null outside a repository. @param {string | null} folder @param {(file: string) => boolean} changed */
function settingsIn(folder, changed) {
  const settings = /** @type {Settings} */ ({ all: [], hidden: false }), repo = folder !== null && existsSync(folder) ? gitDirs(folder) : null;
  for (const file of [...gitUserFiles(), ...(repo ? [path.join(repo.main, 'config'), path.join(repo.dir, 'config.worktree')] : [])]) readFile(file, settings, 0, changed);
  const values = (name) => settings.all.filter(([key]) => key === name).map(([, value]) => value);
  return { repo, settings, values, value: (name) => values(name).at(-1) };
}
// url.<base>.insteadOf = <start>: the longest start that fits is replaced.
function rewritten(address, { settings }, push) {
  const pick = (which) => settings.all.filter(([key, start]) => key.startsWith('url.') && key.endsWith(which) && start && address.startsWith(start)).sort((a, b) => b[1].length - a[1].length)[0];
  const rule = (push && pick('.pushinsteadof')) || pick('.insteadof');
  return rule ? rule[0].slice('url.'.length, rule[0].lastIndexOf('.')) + address.slice(rule[1].length) : address;
}

// ---- the remotes ----
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const remoteNames = ({ settings }) => [...new Set(settings.all.filter(([key]) => /^remote\..+\.\w+$/s.test(key)).map(([key]) => key.slice('remote.'.length, key.lastIndexOf('.'))))]; // nosemgrep: regex_dos — on one name
function currentBranch({ dir }) {
  try { return /^ref: refs\/heads\/(.*?)\s*$/.exec(readFileSync(path.join(dir, 'HEAD'), 'utf8'))?.[1] ?? null; } catch { return null; }
}
function defaultRemote(at, push) {
  const branch = currentBranch(at.repo), names = remoteNames(at);
  return (push && (at.value(`branch.${branch}.pushremote`) || at.value('remote.pushdefault'))) || at.value(`branch.${branch}.remote`) || (names.length === 1 ? names[0] : 'origin');
}
// One word that git takes for a repository: a remote, a group of them, or an address.
function placeTargets(word, at, push, found) {
  const group = at.values(`remotes.${word}`).flatMap((v) => v.split(/\s+/)).filter((x) => x && x !== word);
  if (remoteNames(at).includes(word)) remoteUrls(word, at, push, found);
  else if (group.length) for (const x of group) placeTargets(x, at, push, found);
  else {
    const address = rewritten(word, at, push), one = noTargets();
    addressTarget(address, one);
    addTargets(found, one);
    if (!one.hidden && !one.hosts.length && !one.web.length && !isFolder(address, at)) found.hidden = true; // a name that is no remote (yet)
  }
}
const isFolder = (address, { folder }) => /^(?:\.{0,2}\/|\.{1,2}$|~|file:)/.test(address) || (folder !== null && existsSync(path.join(folder, address))); // nosemgrep: regex_dos — anchored literals
function remoteUrls(name, at, push, found) {
  const own = push ? at.values(`remote.${name}.pushurl`) : [], urls = own.length ? own : at.values(`remote.${name}.url`), proxy = at.value(`remote.${name}.proxy`);
  if (!urls.length || at.value(`remote.${name}.vcs`)) found.hidden = true;
  for (const url of urls) addressTarget(rewritten(url, at, push && !own.length), found);
  if (proxy) found.web.push(hostOf(proxy));
}
/**
 * @typedef {{ places: string[], all?: boolean, push?: boolean, submodules?: boolean, lfs?: boolean }} GitUse
 *   places: the words that name a repository, none for the remote git chooses itself; submodules: the ones of the submodules
 */
/** @param {GitUse} use @param {string | null} folder where git runs, null when that is not known @param {(file: string) => boolean} [changed] is this file changed by the command itself? */
export function remoteTargets(use, folder, changed = () => false, depth = 0) {
  const at = { ...settingsIn(folder, changed), folder }, found = { ...noTargets(), hidden: at.settings.hidden }, { places, all = false, push = false } = use;
  const wanted = places.length ? places : at.repo === null ? null : all ? remoteNames(at) : [defaultRemote(at, push)];
  if (wanted === null || (at.repo && writtenTheOldWay(at.repo, places))) found.hidden = true;
  if (at.repo && use.submodules) submoduleTargets(at, found, changed);
  else {
    for (const x of wanted ?? []) placeTargets(x, at, push, found);
    if (at.repo && (use.lfs || !push)) alsoFetched(use, at, found, changed, depth);
  }
  return finished(at, found);
}
// lfs has an address of its own; fetch and pull also look in the submodules.
/** @param {GitUse} use @param {any} at @param {GitTargets} found @param {(file: string) => boolean} changed @param {number} depth */
function alsoFetched({ lfs = false }, at, found, changed, depth) {
  if (lfs) lfsTargets(at, found);
  else if (depth < SUBMODULE_DEPTH) for (const x of checkedOut(at.repo)) addTargets(found, remoteTargets({ places: [] }, x, changed, depth + 1));
}
// A remote in a file of its own, in .git/remotes or .git/branches.
const writtenTheOldWay = ({ main }, places) => ['remotes', 'branches'].some((x) => places.some((p) => /^[\w.-]+$/.test(p) && isFile(path.join(main, x, p)))); // nosemgrep: regex_dos — one character class
function lfsTargets(at, found) {
  for (const url of [...at.values('lfs.url'), ...at.values('lfs.pushurl')]) addressTarget(url, found);
  if (existsSync(path.join(at.repo.top ?? '/', '.lfsconfig'))) found.hidden = true;
}
const addTargets = (into, from) => { into.hosts.push(...from.hosts); into.web.push(...from.web); into.commands.push(...from.commands); into.hidden ||= from.hidden; };
const checkedOut = ({ dir, top }) => (top === null ? [] : (gitlinks(path.join(dir, 'index')) ?? []).map((x) => path.join(top, x)).filter((x) => existsSync(path.join(x, '.git'))));
// submodule update: the addresses in .gitmodules and in the settings; one that starts with ./ or ../ goes on from the remote.
function submoduleTargets(at, found, changed) {
  const file = path.join(at.repo.top ?? at.repo.dir, '.gitmodules'), text = changed(file) ? null : gitConfigText(file), listed = text === null ? null : gitSettings(text);
  if (listed === null) { found.hidden = true; return; }
  const urls = [...listed.map(([k, v]) => [nameOf(k), settingValue(v)]), ...at.settings.all].filter(([k, v]) => /^submodule\..*\.url$/s.test(k) && v).map(([, v]) => v); // nosemgrep: regex_dos — on one name
  for (const url of urls) if (/^\.{1,2}\//.test(url)) placeTargets(defaultRemote(at, false), at, false, found); else addressTarget(rewritten(url, at, false), found);
  for (const x of checkedOut(at.repo)) addTargets(found, remoteTargets({ places: [] }, x, changed, 1));
}
// What the settings do to every connection.
function finished(at, found) {
  if (found.hosts.length && at.value('core.sshcommand')) found.commands.push(at.value('core.sshcommand'));
  if (at.value('core.gitproxy') || at.settings.all.some(([k, v]) => /^https?\..*curloptresolve$/s.test(k) && v)) found.hidden = true; // nosemgrep: regex_dos — on one name
  if (found.web.length) for (const [k, v] of at.settings.all) if (/^https?\.(?:.*\.)?proxy$/s.test(k) && v) found.web.push(hostOf(v)); // nosemgrep: regex_dos — on one name
  return { ...found, hosts: [...new Set(found.hosts)], web: [...new Set(found.web.filter(Boolean))], commands: [...new Set(found.commands)] };
}
