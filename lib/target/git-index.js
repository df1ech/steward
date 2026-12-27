// The submodules in the index of a git repository: the entries whose mode says "a commit" (gitlink). Reads the file itself, because
// asking git would already run what the settings in there start.
import { readFileSync, statSync } from 'node:fs';

const INDEX_MAX = 64 * 1024 * 1024;
const GITLINK = 0o160000;
const GITLINK_BYTES = Buffer.from([0, 0, 0xe0, 0]);
const SPLIT = 'link'; // the part of an index that leaves most entries to another file; it stands first behind the entries
const HEADER = 12, STAT = 40, FLAGS = 2, EXTENDED = 0x4000;
/** @type {Map<string, { stamp: string, links: string[] | null }>} */
const read = new Map();
const KEPT_MAX = 50;

/** The paths of the submodules, null when the index cannot be followed. @param {string} file @returns {string[] | null} */
export function gitlinks(file) {
  let s;
  try { s = statSync(file); } catch (e) { return e.code === 'ENOENT' ? [] : null; }
  const stamp = `${s.ino} ${s.size} ${s.mtimeMs} ${s.ctimeMs}`, old = read.get(file);
  if (old?.stamp === stamp) return old.links;
  const links = s.size > INDEX_MAX ? null : linksIn(readFileSync(file));
  if (read.size >= KEPT_MAX) read.clear();
  read.set(file, { stamp, links });
  return links;
}
/** @param {Buffer} index @returns {string[] | null} */
function linksIn(index) {
  if (index.length < HEADER || index.toString('latin1', 0, 4) !== 'DIRC') return null;
  if (!index.includes(GITLINK_BYTES) && !index.includes(SPLIT)) return [];
  for (const hash of [20, 32]) { const found = entries(index, hash); if (found) return found; } // SHA-1, SHA-256
  return null;
}
// A name up to its NUL; an entry is filled up to a multiple of eight.
function fullName(index, at, start) {
  const end = index.indexOf(0, at);
  return end < 0 ? null : { name: index.subarray(at, end), next: start + ((end - start + 8) & ~7) };
}
// Version 4: how much to take off the end of the name before it, and what follows then.
function shortName(index, at, before) {
  let strip = index[at] & 127;
  while (index[at++] & 128) strip = ((strip + 1) << 7) | (index[at] & 127);
  const end = index.indexOf(0, at);
  return end < 0 || strip > before.length ? null : { name: Buffer.concat([before.subarray(0, before.length - strip), index.subarray(at, end)]), next: end + 1 };
}
const KINDS = [0o100000, 0o120000, GITLINK, 0o040000]; // a file, a link, a commit, a folder
/** @param {Buffer} index @param {number} hash @returns {string[] | null} */
function entries(index, hash) {
  const version = index.readUInt32BE(4), count = index.readUInt32BE(8), links = [];
  if (version < 2 || version > 4) return null;
  let at = HEADER, name = Buffer.alloc(0);
  for (let n = 0; n < count; n++) {
    const flagsAt = at + STAT + hash;
    if (flagsAt + FLAGS > index.length) return null;
    const mode = index.readUInt32BE(at + 24), extended = version > 2 && (index.readUInt16BE(flagsAt) & EXTENDED) !== 0;
    if (!KINDS.includes(mode & 0o170000)) return null; // not an entry: the other kind of hash
    const nameAt = flagsAt + FLAGS + (extended ? 2 : 0), found = version === 4 ? shortName(index, nameAt, name) : fullName(index, nameAt, at);
    if (found === null) return null;
    ({ name, next: at } = found);
    if (mode === GITLINK) links.push(name.toString('utf8'));
  }
  if (at === index.length - hash) return links;
  const next = index.toString('latin1', at, at + 4); // the name of the part behind the entries
  return /^[A-Za-z]{4}$/.test(next) && next !== SPLIT ? links : null;
}
