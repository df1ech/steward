// Download card of a file Claude offered with the Steward MCP tool offer_file (#225, lib/offered-files.js), and the
// same download for Markdown links to /api/attachments/... The file is fetched in this window with the session cookie and
// the window key (fetch + Blob + <a download>, public/js/api.js): a plain link or a link opening a new tab would open a new
// context without the window key (401 "window locked" on the computer) or outside the installed app on the phone.
import { t } from './language.js';
import { download } from './api.js';
import { showError, size, st } from './chat-core.js';

const ATTACHMENT_PATH = /^\/api\/attachments\/([0-9a-f-]{36})\/([\w.-]+)$/;
const fileUrl = (conversation, file) => `/api/attachments/${conversation}/${encodeURIComponent(file)}`;

async function fetchInPlace(button, url, name) {
  if (button.disabled) return;
  button.disabled = true;
  try { await download(url, name); } catch (e) { showError(e); } finally { button.disabled = false; }
}

/** @param {{ name: string, file: string, size: number, sha256?: string, conversation?: string, checked?: boolean, source?: string }} f
 *  @param {(text: string, inline?: boolean) => HTMLElement} copyButton passed in (chat-markdown.js imports this module) */
export function offeredFileCard(f, copyButton) {
  const card = document.createElement('div'); card.className = 'offered-file';
  const head = document.createElement('div'); head.className = 'offered-file-head';
  const name = document.createElement('strong'); name.textContent = `📦 ${f.name}`;
  const amount = document.createElement('span'); amount.className = 'offered-file-size'; amount.textContent = size(f.size);
  head.append(name, amount);
  card.append(head);
  // The name is chosen by the model: the real one beside it when they differ, and whether the content could be checked.
  const line = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; card.append(d); };
  if (f.source) line('offered-file-note', t('Name on the server: {name}', { name: f.source }));
  if (f.checked === false) line('offered-file-note offered-file-unchecked', t('⚠️ Content not checked for passwords and keys (archive or binary file)'));
  if (f.sha256) {
    const sum = document.createElement('div'); sum.className = 'offered-file-sum';
    const code = document.createElement('code'); code.textContent = f.sha256; code.title = t('SHA-256 checksum of the file');
    sum.append('SHA-256 ', code, copyButton(f.sha256, true));
    card.append(sum);
  }
  const b = document.createElement('button'); b.type = 'button'; b.className = 'offered-file-download';
  b.textContent = t('⬇ Download'); b.title = t('Download {name}', { name: f.name });
  b.addEventListener('click', () => fetchInPlace(b, fileUrl(f.conversation || st.conversation, f.file), f.name));
  card.append(b);
  return card;
}

// A rendered Markdown link to an attachment of a chat (same origin): no new tab, but the same in-window download.
// The server still decides whether this user may have it (404 for someone else's chat).
export function attachmentLink(a) {
  let u;
  try { u = new URL(a.getAttribute('href') || '', location.href); } catch { return false; }
  const m = u.origin === location.origin ? ATTACHMENT_PATH.exec(u.pathname) : null;
  if (!m) return false;
  a.removeAttribute('target'); a.removeAttribute('rel');
  a.classList.add('attachment-link'); a.title = t('Download in this window');
  a.addEventListener('click', (e) => {
    e.preventDefault();
    if (a.dataset.busy) return;
    a.dataset.busy = '1';
    download(u.pathname, decodeURIComponent(m[2]).replace(/^\d+-\d+-/, '')).catch(showError).finally(() => { delete a.dataset.busy; });
  });
  return true;
}
