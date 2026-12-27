// Files Claude offers to the user for download (#225). The Steward MCP tool offer_file (bin/permission-mcp.mjs) lands
// here: the file is copied into the chat's attachment folder and a system message with a download card (name, size,
// SHA-256) is added to the running answer. The copy is downloaded through GET /api/attachments/:id/:file like any
// other attachment, so it is only reachable for the owner of the chat, and it disappears with the chat (clearConversation).
// Only regular files below offer_file.roots (default: the working folder), never a symlink, never larger than
// offer_file.max_mb, and never a file that looks secret (the file viewer's rules in lib/file.js and the name rules of
// lib/local-paths.js; text of any size also on its content, block by block; an archive or other binary file cannot be
// checked, and both the card and the answer say so). The name on the card is the model's, so it is shown without characters
// that draw nothing and next to the real name of the file when that is another one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { WORKDIR, STEWARD_HOME, isInside } from './paths.js';
import { secret, containsSecret } from './file.js';
import { isSecret } from './local-paths.js';
import { MAP, safeName, pathOf } from './attachments.js';
import { registerInfoOp } from './agent/approvals.js';
import { reportInConversation } from './agent/messages.js';
import { event } from './db.js';
import { visibleText, withoutHidden } from './shown-text.js';

const MB = 1024 * 1024;
const CHUNK = MB / 4; // also the block that is judged to be text or not
const OVERLAP = 4096; // of the previous chunk, so a secret on the border of two chunks is seen as well
const OFFERS_PER_CHAT = 50; // a confused model must not fill the disk with copies
// The local model's name rules refuse every archive (its content cannot be checked); offering an archive is the main use
// here, so archive suffixes are stripped before those rules look at the name (id_rsa.tar.gz is still refused).
const ARCHIVE_SUFFIX = /(\.(tar|tgz|gz|zip|7z|xz|bz2|zst))+$/i;
const looksSecret = (p) => secret(p) || isSecret(p.replace(ARCHIVE_SUFFIX, '') || p);
const realOrSelf = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export const maxBytes = () => Math.max(1, config.offer_file.max_mb) * MB;
export const roots = () => (config.offer_file.roots.length ? config.offer_file.roots : [WORKDIR]).map(realOrSelf);
const size = (n) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);

// Checks the source path. → { real, st } or throws with a reason Claude can act on.
function source(input) {
  const given = String(input?.path ?? '').trim().replace(/^~(?=\/|$)/, STEWARD_HOME);
  if (!given) throw new Error('path is required.');
  if (given.includes('\0')) throw new Error('Invalid path.');
  const abs = path.resolve(WORKDIR, given);
  const st = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!st) throw new Error(`${abs} does not exist.`);
  if (st.isSymbolicLink()) throw new Error(`${abs} is a symlink; offer the file itself.`);
  if (!st.isFile()) throw new Error(`${abs} is not a regular file.`);
  // realpath: a symlinked folder on the way (or '..') must not lead outside the allowed folders either.
  const real = fs.realpathSync(abs);
  if (!roots().some((r) => isInside(real, r))) throw new Error(`${real} is outside the folders files may be offered from (${roots().join(', ')}).`);
  if (isInside(real, realOrSelf(config.paths.data_dir)) || isInside(real, realOrSelf(MAP))) throw new Error('Files in Steward\'s data folder cannot be offered.');
  if (looksSecret(real) || looksSecret(abs)) throw new Error(`${real} looks like a secret file and is not offered.`);
  if (st.size > maxBytes()) throw new Error(`${real} is ${size(st.size)}; the limit is ${size(maxBytes())}.`);
  return { real, st };
}

// Archives and other files whose bytes are packed: a search for words in them says nothing (and a program holds words like
// BEGIN PRIVATE KEY of its own). Only when the first block looks packed as well, or four bytes in front of a text would
// switch the check off. [offset, first bytes]
const PACKED = [[0, '1f8b'], [0, '504b0304'], [0, 'fd377a585a00'], [0, '425a68'], [0, '28b52ffd'], [0, '377abcaf271c'], [257, '7573746172'],
  [0, '25504446'], [0, '89504e47'], [0, 'ffd8ff'], [0, '7f454c46']].map(([at, hex]) => /** @type {[number, Buffer]} */ ([at, Buffer.from(String(hex), 'hex')]));
// A few NUL bytes or other control characters do not make a text binary (that would be a way around the check); more
// than 1 in 50 control characters, NUL not counted because of UTF-16, does.
const isPacked = (head) => PACKED.some(([at, magic]) => head.subarray(at, at + magic.length).equals(magic));
function isBinary(block) {
  let odd = 0, rest = 0;
  for (const b of block) { if (b === 0) continue; rest++; if (b < 32 ? !(b >= 7 && b <= 13) && b !== 27 : b === 127) odd++; }
  return odd > 4 && odd * 50 > rest; // a handful in a short text is not enough
}
const secretIn = (buf) => containsSecret(buf.toString('utf8').replaceAll('\0', ''));

// Looks at a file block by block, in order: block() throws on something that looks like a secret, all() says whether every
// block could be read as text.
function contentCheck(real) {
  let first = true, packed = false, all = true, tail = Buffer.alloc(0);
  return {
    all: () => all,
    block(part) {
      if (first && isPacked(part)) { all = false; packed = isBinary(part); }
      first = false;
      if (packed || isBinary(part)) { all = false; tail = Buffer.alloc(0); return; }
      const seen = Buffer.concat([tail, part]);
      if (secretIn(seen)) throw new Error(`${real} contains something that looks like a secret (key, password or token) and is not offered.`);
      tail = Buffer.from(seen.subarray(-OVERLAP)); // a copy: the buffer of the caller is reused
    },
  };
}

// Copies through one descriptor opened with O_NOFOLLOW (the file cannot be swapped for a symlink between the check and
// the copy) and hashes on the way; every block that looks like text is checked. → { bytes, sha256, checked = all of it was }
async function copy(real, target) {
  const src = await fs.promises.open(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let out = null;
  try {
    const st = await src.stat();
    if (!st.isFile()) throw new Error(`${real} is not a regular file.`);
    if (st.size > maxBytes()) throw new Error(`${real} is larger than the limit of ${size(maxBytes())}.`);
    out = await fs.promises.open(target, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    const buf = Buffer.alloc(CHUNK);
    const check = contentCheck(real);
    let bytes = 0;
    for (;;) {
      const { bytesRead } = await src.read(buf, 0, CHUNK, null);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > maxBytes()) throw new Error(`${real} grew past the limit of ${size(maxBytes())} while copying.`);
      const part = buf.subarray(0, bytesRead);
      check.block(part);
      hash.update(part);
      await out.write(part);
    }
    return { bytes, sha256: hash.digest('hex'), checked: check.all() };
  } catch (e) {
    if (out) { await out.close().catch(() => {}); out = null; fs.rmSync(target, { force: true }); }
    throw e;
  } finally {
    await src.close().catch(() => {});
    if (out) await out.close();
  }
}

const offersIn = (folder) => { try { return fs.readdirSync(folder).filter((f) => /^\d+-0-/.test(f)).length; } catch { return 0; } };

// The MCP call. → text for Claude.
export async function offerFile(conversation, input = {}) {
  try {
    const { real } = source(input);
    const base = path.basename(real);
    const cleanName = (n) => withoutHidden(n).replace(/[\p{Cc}/\\]/gu, '').trim().slice(0, 200);
    const name = cleanName(input.name) || cleanName(base) || 'file';
    const folder = path.dirname(pathOf(conversation, 'x'));
    if (offersIn(folder) >= OFFERS_PER_CHAT) throw new Error(`this chat already has ${OFFERS_PER_CHAT} offered files.`);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = `${Date.now()}-0-${safeName(name)}`;
    const { bytes, sha256, checked } = await copy(real, path.join(folder, file));
    // The user decides on what the card says, so it also says what the model would have to be believed for.
    const onDisk = name === base ? undefined : visibleText(base);
    const offered = { name, file, size: bytes, sha256, conversation, checked, ...(onDisk ? { source: onDisk } : {}) };
    reportInConversation(conversation, `Offered file: ${name} (${size(bytes)}, SHA-256 ${sha256}${onDisk ? `, on disk: ${onDisk}` : ''}${checked ? '' : ', content not checked for secrets'})`, { offeredFile: offered });
    event('chat', `Chat ${conversation}: file offered for download: ${real} (${bytes} bytes)`, { conversation, path: real, size: bytes });
    return `The user now sees a download card for ${name} (${size(bytes)}, SHA-256 ${sha256}) in this chat. Do not also link to the file or copy it elsewhere.${checked ? '' : ' Its content was NOT checked for secrets (an archive or binary file): if a password, key or token may be in it, tell the user.'}`;
  } catch (e) {
    return `Not offered: ${e.message}`;
  }
}
registerInfoOp('offer_file', offerFile);
