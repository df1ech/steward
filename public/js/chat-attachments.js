// Attachments: reading, scaling, previews, drag and drop.
import { t } from './language.js';
import { download, fetchFile } from './api.js';
import { $, $field, showError, size, st } from './chat-core.js';
import { site } from './site.js';
import { toast } from './issue.js';

// The 📎 button, paste (Ctrl+V) and drag and drop.
// How many and how large: site.limits, from the configuration of the server.
const MB = 1024 * 1024;
const MAX_SIDE = 2000; // scale photos and screenshots down to at most 2000 px
const HEAVY_IMAGE = 1.5 * 1024 * 1024; // a larger image is redrawn
const readData = (blob) => new Promise((ok, error) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result)); r.onerror = () => error(r.error); r.readAsDataURL(blob);
});

// Redraw large or heavy images; small PNGs (screenshots) stay sharp as they are.
async function shrink(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || typeof createImageBitmap !== 'function') return file;
  let image;
  try { image = await createImageBitmap(file); } catch { return file; }
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  if (scale === 1 && file.size <= HEAVY_IMAGE) { image.close?.(); return file; }
  const c = document.createElement('canvas');
  c.width = Math.round(image.width * scale); c.height = Math.round(image.height * scale);
  c.getContext('2d').drawImage(image, 0, 0, c.width, c.height);
  image.close?.();
  const png = file.type === 'image/png' && scale < 1;
  const blob = await new Promise((ok) => c.toBlob(ok, png ? 'image/png' : 'image/jpeg', 0.88));
  if (!blob) return file;
  if (png && blob.size > HEAVY_IMAGE) return shrink(new File([blob], file.name, { type: 'image/jpeg' })); // heavy screenshot: JPEG after all
  const name = png ? file.name : file.name.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg';
  return new File([blob], name, { type: blob.type });
}

// What the previous message carried (base64 per file): the same screenshot arriving again is usually a stale clipboard (#194).
let lastSent = [];
export function rememberSent(list) { lastSent = list.map((b) => b.data); }

// Every file goes into the list of the chat they were given to before the first await (#706): the user may open another
// chat while an image is being scaled; the stash then keeps that list for its own chat.
async function addFilesTo(list, { pasted = false } = {}) {
  const added = [];
  for (const file of list) {
    if (st.attachments.length >= site.limits.attachments) { alert(t('At most {n} attachments per message.', { n: site.limits.attachments })); break; }
    const name = file.name && file.name !== 'image.png' ? file.name
      : `screenshot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    const b = { name, type: file.type || 'application/octet-stream', size: file.size, data: null, example: null };
    st.attachments.push(b); added.push([file, b]);
  }
  showAttachments();
  for (const [file, b] of added) await readAttachment(file, b, pasted);
}
// The list that holds an attachment now; null = the user removed it.
const listOf = (b) => [st.attachments, ...stash.values()].find((l) => l.includes(b)) || null;
async function readAttachment(file, b, pasted) {
  if (!listOf(b)) return;
  try {
    const ready = await shrink(new File([file], b.name, { type: b.type }));
    if (ready.size > site.limits.attachmentMb * MB) throw new Error(t("'{n}' is larger than {m} MB.", { n: b.name, m: site.limits.attachmentMb }));
    const others = (listOf(b) || []).reduce((n, x) => n + (x !== b && x.data ? x.size : 0), 0);
    if (others + ready.size > site.limits.messageMb * MB) throw new Error(t('The attachments together are larger than {n} MB.', { n: site.limits.messageMb }));
    const url = await readData(ready);
    Object.assign(b, { name: ready.name, type: ready.type || b.type, size: ready.size, data: url.slice(url.indexOf(',') + 1), example: /^image\//.test(ready.type) ? url : null });
  } catch (e) {
    drop(b);
    showError(e);
  }
  showAttachments();
  noteAdded(b, pasted);
}

// A short notice once a file is attached: a warning for the same bytes as last time, else a hint for a paste (#194).
// Separate from addFilesTo to keep that loop readable (lint: cognitive complexity).
function noteAdded(b, pasted) {
  if (!b.data) return;
  if (lastSent.includes(b.data)) toast(t("'{n}' is identical to an attachment of your previous message. Remove it if it was not meant.", { n: b.name }));
  else if (pasted) toast(t("Attached from the clipboard: '{n}'.", { n: b.name }));
}

// Attachments belong to the chat they were added in (#442); '' = the chat that does not exist yet.
const stash = new Map();
document.addEventListener('steward:chat-open', (e) => {
  const { id, prev, keep } = /** @type {CustomEvent} */ (e).detail;
  if (keep || (id || '') === (prev || '')) return;
  if (st.attachments.length) stash.set(prev || '', st.attachments);
  st.attachments = stash.get(id || '') || [];
  stash.delete(id || '');
  showAttachments();
});
// The attachments of a send that failed go back to their chat, in front of what was added there since (#430).
export function attachmentsBack(chat, list) {
  if (!list.length) return;
  if ((chat || '') === (st.conversation || '')) { st.attachments = list.concat(st.attachments); showAttachments(); return; }
  stash.set(chat || '', list.concat(stash.get(chat || '') || []));
}
function drop(b) {
  st.attachments = st.attachments.filter((x) => x !== b);
  for (const [chat, list] of stash) stash.set(chat, list.filter((x) => x !== b));
}

export function showAttachments() {
  const el = $('attachments');
  el.replaceChildren();
  el.classList.toggle('hidden', !st.attachments.length);
  for (const b of st.attachments) {
    const r = document.createElement('div'); r.className = 'attachment' + (b.data ? '' : ' busy'); r.title = b.name;
    if (b.example) { const i = document.createElement('img'); i.src = b.example; i.alt = ''; r.append(i); }
    else { const i = document.createElement('span'); i.className = 'icon-file'; i.textContent = b.data ? '📄' : '⏳'; r.append(i); }
    const tk = document.createElement('span'); tk.className = 'text';
    const n = document.createElement('span'); n.className = 'name'; n.textContent = b.name;
    const g = document.createElement('span'); g.className = 'size'; g.textContent = b.data ? size(b.size) : t('preparing...');
    tk.append(n, g);
    const away = document.createElement('button'); away.type = 'button'; away.className = 'remove'; away.textContent = '✕'; away.title = t('Remove attachment');
    away.addEventListener('click', () => { st.attachments = st.attachments.filter((x) => x !== b); showAttachments(); });
    r.append(tk, away); el.append(r);
  }
}

// Attachments in a sent message: images as thumbnails (opened full size on a click), the rest as a download. Both are
// fetched with the window key in the header, so the key never ends up in a URL.
export function shownAttachments(list) {
  const el = document.createElement('div'); el.className = 'attachments-shown';
  for (const b of list) {
    const filePath = `/api/attachments/${st.conversation}/${encodeURIComponent(b.file)}`;
    const a = document.createElement('a'); a.href = '#'; a.title = `${b.name} (${size(b.size)})`;
    if (/^image\/(png|jpeg|gif|webp)$/.test(b.type)) {
      const i = document.createElement('img'); i.alt = b.name; a.append(i);
      a.target = '_blank'; a.rel = 'noopener noreferrer';
      fetchFile(filePath).then((f) => { i.src = f.url; a.href = f.url; }).catch(() => { i.alt = `⚠ ${b.name}`; });
    } else {
      a.className = 'file'; a.textContent = `📄 ${b.name} (${size(b.size)})`;
      a.addEventListener('click', (e) => { e.preventDefault(); download(filePath, b.name).catch(() => {}); });
    }
    el.append(a);
  }
  return el;
}

$('attachment-button').addEventListener('click', () => $('attachment-input').click());
$('attachment-input').addEventListener('change', () => {
  const list = [.../** @type {HTMLInputElement} */ ($('attachment-input')).files];
  $field('attachment-input').value = '';
  addFilesTo(list);
});
// Paste: a screenshot (or copied file) becomes an attachment; ordinary text pastes as always.
document.addEventListener('paste', (e) => {
  const list = [...(e.clipboardData?.files || [])];
  if (!list.length || !$('permission').classList.contains('hidden')) return;
  // Text next to the files (clipboard managers add an image to any copy): paste the text, attach nothing silently (#194).
  if (e.clipboardData.getData('text/plain')) return;
  e.preventDefault();
  addFilesTo(list, { pasted: true });
  $('text').focus();
});
// Drag events also fire for children: count enter/leave to know when the drag really left the page.
let dragDepth = 0;
const dragsFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
$('main').addEventListener('dragenter', (e) => { if (!dragsFiles(e)) return; e.preventDefault(); dragDepth++; $('main').classList.add('drag'); });
$('main').addEventListener('dragover', (e) => { if (dragsFiles(e)) e.preventDefault(); });
$('main').addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('main').classList.remove('drag'); } });
$('main').addEventListener('drop', (e) => {
  if (!dragsFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('main').classList.remove('drag');
  addFilesTo([...e.dataTransfer.files]);
});
