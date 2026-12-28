// Attachments to chat messages: files and pasted screenshots.
// They are on disk per chat; images and PDFs also go directly to Claude.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { selfPlace } from './target/machines.js';

export const MAP = config.paths.attachments;
export const MAX_COUNT = config.limits.max_attachments;
export const MAX_SIZE = config.limits.max_attachment_mb * 1024 * 1024; // per file, after shrinking in the browser
// Total raw bytes per message (limits.max_message_mb; the request body limit follows from it).
export const MAX_TOTAL = Math.max(1, config.limits.max_message_mb) * 1024 * 1024;
// JSON body limit: base64 is 4/3 of the raw size, plus 1 MB for the text and 4 kB of JSON per attachment.
export const BODY_LIMIT = Math.ceil(MAX_TOTAL * 4 / 3) + 1024 * 1024 + MAX_COUNT * 4096;
// Route options of POST .../message: the wide body limit and a clear message instead of a bare 413.
export const MESSAGE_ROUTE = {
  bodyLimit: BODY_LIMIT,
  errorHandler: (err, _req, reply) => {
    if (err.statusCode === 413) return reply.code(413).send({ error: `The message is too large (more than ${Math.round(BODY_LIMIT / 1024 / 1024)} MB including attachments). Send fewer or smaller attachments.` });
    return reply.send(err);
  },
};
const MAX_IMAGE = 3.7 * 1024 * 1024; // raw bytes; base64 stays under the 5 MB of the API this way
const MAX_PDF = 20 * 1024 * 1024;

// Only these types are shown by the browser itself; the rest goes as a download (no HTML or SVG in our own origin).
const IMAGE = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
// What the first bytes say a file is. The name comes from whoever made the file (for an offered file: the model), so it
// alone never decides that the browser shows it.
const MAGIC = [['image/png', '89504e470d0a1a0a'], ['image/jpeg', 'ffd8ff'], ['image/gif', '47494638'], ['application/pdf', '25504446']].map(([type, hex]) => /** @type {[string, Buffer]} */ ([type, Buffer.from(hex, 'hex')]));
const isWebp = (head) => head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP';
const typeOf = (head) => MAGIC.find(([, m]) => head.subarray(0, m.length).equals(m))?.[0] ?? (isWebp(head) ? 'image/webp' : null);
const KIND = { ...Object.fromEntries(Object.entries(IMAGE).map(([t, e]) => [e, t])), '.jpeg': 'image/jpeg', '.pdf': 'application/pdf' };

const conversationMap = (conversation) => {
  if (!/^[0-9a-f-]{36}$/.test(conversation)) throw new Error('Invalid chat.');
  return path.join(MAP, conversation);
};

export function safeName(name, type) {
  let n = path.basename(String(name || '')).normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/^[._]+/, '').slice(-80);
  if (!n) n = 'attachment';
  if (IMAGE[type] && !/\.\w{2,5}$/.test(n)) n += IMAGE[type]; // pasted screenshot often has no extension
  return n;
}

// Stores the attachments of one message; returns the data that go into the database and the queue.
export function keepAttachments(conversation, list) {
  if (!Array.isArray(list) || !list.length) return [];
  if (list.length > MAX_COUNT) throw new Error(`At most ${MAX_COUNT} attachments per message.`);
  const map = conversationMap(conversation);
  const ready = list.map((b) => {
    const data = Buffer.from(String(b?.data || ''), 'base64');
    if (!data.length) throw new Error(`Attachment '${b?.name || '?'}' is empty.`);
    if (data.length > MAX_SIZE) throw new Error(`Attachment '${b.name}' is larger than ${MAX_SIZE / 1024 / 1024} MB.`);
    const type = String(b.type || 'application/octet-stream').slice(0, 100);
    return { name: String(b.name || 'attachment').slice(0, 200), type, data };
  });
  const total = ready.reduce((n, b) => n + b.data.length, 0);
  if (total > MAX_TOTAL) throw new Error(`The attachments together are larger than ${Math.round(MAX_TOTAL / 1024 / 1024)} MB.`);
  fs.mkdirSync(map, { recursive: true, mode: 0o700 });
  const stamp = Date.now();
  return ready.map((b, i) => {
    const file = `${stamp}-${i + 1}-${safeName(b.name, b.type)}`;
    fs.writeFileSync(path.join(map, file), b.data, { mode: 0o600 });
    return { name: b.name, type: b.type, size: b.data.length, file };
  });
}

export const pathOf = (conversation, file) => path.join(conversationMap(conversation), path.basename(file));

const attachmentSize = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);

// Content of the user message for the SDK: text + images/PDFs as blocks, the rest as a path on disk.
export function messageBlocks(conversation, text, attachments, { withoutImage = false } = {}) { // withoutImage: the model has no vision
  const blocks = [];
  const rules = [];
  for (const b of attachments) {
    const filePath = pathOf(conversation, b.file);
    let data;
    try { data = fs.readFileSync(filePath); } catch { rules.push(`- ${b.name}: no longer found at ${filePath}`); continue; }
    let along = '';
    if (IMAGE[b.type] && withoutImage) {
      along = ', not sent along: this model does not read images';
    } else if (IMAGE[b.type] && data.length <= MAX_IMAGE) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: b.type, data: data.toString('base64') } });
      along = ', image sent along below';
    } else if (b.type === 'application/pdf' && data.length <= MAX_PDF) {
      blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') } });
      along = ', pdf sent along below';
    }
    rules.push(`- ${b.name} (${b.type}, ${attachmentSize(b.size)}${along}): ${filePath}`);
  }
  const head = `[Attachments from the user, stored on ${selfPlace()}:
${rules.join('\n')}]`;
  return [{ type: 'text', text: text ? `${text}\n\n${head}` : head }, ...blocks];
}

export function clearConversation(conversation) {
  try { fs.rmSync(conversationMap(conversation), { recursive: true, force: true }); } catch { /* nothing to delete */ }
}

// For the route that sends an attachment back to the browser. Only a regular file that really lies in the chat's own
// folder: a symlink (or a folder that resolves elsewhere) is not followed, whatever it points to. The file is streamed
// (offered files may be large) from the descriptor that was checked.
export function open(conversation, file) {
  if (!/^[\w.-]+$/.test(file) || /^\.+$/.test(file)) return null;
  let fd, size, etag;
  const head = Buffer.alloc(16);
  try {
    const p = pathOf(conversation, file);
    const own = path.join(fs.realpathSync(MAP), conversation);
    if (fs.realpathSync(conversationMap(conversation)) !== own) return null;
    fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || path.dirname(fs.realpathSync(p)) !== own) { fs.closeSync(fd); return null; }
    size = st.size;
    etag = `"${st.ino.toString(36)}-${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
    fs.readSync(fd, head, 0, head.length, 0);
  } catch { if (fd !== undefined) fs.closeSync(fd); return null; }
  const ext = path.extname(file).toLowerCase();
  const named = KIND[ext], real = typeOf(head);
  // An image under the extension of another image is still one; a script named report.pdf is a download.
  const type = named && real && (named === real || (IMAGE[named] && IMAGE[real])) ? real : 'application/octet-stream';
  return { stream: fs.createReadStream('', { fd, start: 0, autoClose: true }), size, etag, type, image: !!IMAGE[type], inline: !!IMAGE[type] || type === 'application/pdf' };
}

// Content-Disposition with a name that cannot break the header (RFC 6266 + RFC 5987): an ASCII fallback without quotes,
// backslashes, control characters or separators, and the full name percent-encoded as UTF-8 in filename*.
export function contentDisposition(kind, name) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this strips from a file name
  const pure = String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) || 'attachment';
  const ascii = pure.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/["\\;,%]/g, '_').trim() || 'attachment';
  const star = encodeURIComponent(pure).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind === 'inline' ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${star}`;
}
