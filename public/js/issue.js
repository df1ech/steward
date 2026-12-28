// Report bug / Request feature: one dialog for every page. The buttons appear in the menu once the server says issue
// reporting is set up. A bug opens with its context filled in (version, browser, chat, last errors; masked by the
// server) that stays editable; a failed send keeps everything typed.
import { latest } from './util.js';
import { api } from './api.js';
import { t } from './language.js';
import { addIssuesButton } from './issues-list.js'; // feat-12
import { node } from './make-node.js';
import { safeHtml } from './safe-html.js';
import { registerEscape } from './commands.js';
import { SCREENSHOT_MAX_MB } from './shared-values.js';

const ERRORS_KEPT = 5;
const TOAST_MS = 12000;
const errors = [];
let cfg = null;
let dialog = null;
let typed = false; // the user typed in the form and has not sent it: kept over closing and reopening (#606)

export function noteError(text) {
  errors.push(String(text).slice(0, 500));
  if (errors.length > ERRORS_KEPT) errors.shift();
}


// A message at the bottom of the page with an optional link; goes away by itself.
export function toast(text, { href = '', label = '', onClick = null, ms = TOAST_MS } = {}) {
  const box = document.getElementById('toasts') || document.body.appendChild(node('div', { id: 'toasts', className: 'toasts', role: 'status' }));
  for (const old of box.children) if (old.firstChild?.textContent === text) old.remove(); // the same message once (#473)
  const item = node('div', { className: 'toast' }, node('span', { textContent: text }));
  if (href || onClick) {
    const a = node('a', { textContent: label, href: href || '#' });
    if (href) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    if (onClick) a.addEventListener('click', (ev) => { ev.preventDefault(); onClick(); item.remove(); });
    item.append(' ', a);
  }
  const close = node('button', { type: 'button', className: 'toast-close', textContent: '×', title: t('Close') });
  close.addEventListener('click', () => item.remove());
  item.append(close);
  box.append(item);
  if (ms) setTimeout(() => item.remove(), ms);
}

// An error text shown as a toast with a link that starts a bug report about it.
export function errorToast(text) {
  noteError(text);
  toast(text, { label: t('Report bug'), onClick: () => openIssue({ type: 'bug', title: text.slice(0, 80), error: text }), ms: TOAST_MS * 2 });
}

export function settings() {
  // The request is remembered, not its answer: fifty answers drawn at once ask once (#861). A failed one is forgotten.
  cfg ||= api('GET', '/api/issues/config').catch(() => { cfg = null; return { enabled: false, repos: [] }; });
  return cfg;
}

const currentConversation = () => (location.hash.match(/g=([\w-]+)/)?.[1] || null);
const browserInfo = () => ({
  ua: navigator.userAgent, viewport: `${innerWidth}x${innerHeight}`, language: navigator.language, page: location.pathname, online: navigator.onLine,
});

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}

function build() {
  const type = node('select', { id: 'issue-type', ariaLabel: t('Type') }, node('option', { value: 'bug', textContent: t('Bug') }), node('option', { value: 'feature', textContent: t('Feature') }));
  const repo = node('select', { id: 'issue-repo', ariaLabel: t('Repository') });
  const title = node('input', { id: 'issue-title', type: 'text', maxLength: 200, placeholder: t('Title (required)'), ariaLabel: t('Title') });
  const body = node('textarea', { id: 'issue-body', rows: 12, placeholder: t('Description (Markdown)'), ariaLabel: t('Description') });
  const preview = node('div', { id: 'issue-preview', className: 'issue-preview hidden' });
  const previewButton = node('button', { type: 'button', id: 'issue-preview-button', textContent: t('Preview') });
  const file = node('input', { id: 'issue-file', type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp' });
  const investigate = node('input', { id: 'issue-investigate', type: 'checkbox' });
  const status = node('p', { id: 'issue-status', className: 'issue-status', role: 'alert' });
  const send = node('button', { type: 'button', id: 'issue-send', className: 'primary', textContent: t('Create issue') });
  const cancel = node('button', { type: 'button', id: 'issue-cancel', textContent: t('Cancel') });
  const box = node('div', { id: 'issue-dialog', className: 'issue-dialog', role: 'dialog', ariaModal: 'true', ariaLabelledby: 'issue-heading' },
    node('div', { className: 'issue-card' },
      node('h2', { id: 'issue-heading', textContent: t('Report an issue') }),
      node('div', { className: 'issue-row' }, type, repo),
      title, body, preview,
      node('div', { className: 'issue-row' }, previewButton, node('label', {}, t('Screenshot'), ' ', file)),
      node('label', { className: 'issue-check' }, investigate, ' ', t('Let Claude investigate')),
      status,
      node('div', { className: 'issue-row' }, send, cancel)));
  document.body.append(box);
  return { box, type, repo, title, body, preview, previewButton, file, investigate, status, send, cancel };
}

function renderPreview(d) {
  const showing = !d.preview.classList.contains('hidden');
  d.preview.classList.toggle('hidden', showing);
  d.body.classList.toggle('hidden', !showing);
  d.previewButton.textContent = showing ? t('Preview') : t('Edit');
  if (showing) return;
  safeHtml(d.preview, d.body.value);
}

function close(d) { d.box.classList.add('hidden'); }

async function investigateChat(answer) {
  const { id } = await api('POST', '/api/conversations', { level: 'read', model: 'auto', effort: '' });
  await api('PATCH', `/api/conversations/${id}`, { title: `${answer.repo}#${answer.number}` });
  await api('POST', `/api/conversations/${id}/message`, { text: answer.prompt, attachments: [] });
  return id;
}

async function send(d) {
  if (d.send.disabled) return;
  d.status.textContent = '';
  const title = d.title.value.trim();
  if (!title) { d.status.textContent = t('A title is required.'); d.title.focus(); return; }
  const payload = { type: d.type.value, repo: d.repo.value, title, body: d.body.value, investigate: d.investigate.checked };
  const f = d.file.files[0];
  if (f && f.size > SCREENSHOT_MAX_MB * 1024 * 1024) { d.status.textContent = t('The screenshot is larger than {n} MB.', { n: SCREENSHOT_MAX_MB }); return; }
  d.send.disabled = true; // before the first await: a double click must not make two issues
  try {
    if (f) payload.screenshot = { name: f.name, type: f.type, data: toBase64(await f.arrayBuffer()) };
    const answer = await api('POST', '/api/issues', payload);
    // Emptied only if it still holds what was sent: text typed meanwhile stays.
    if (d.title.value.trim() === title && d.body.value === payload.body) { close(d); typed = false; d.title.value = ''; d.body.value = ''; d.file.value = ''; }
    toast(t('Issue #{n} created.', { n: answer.number }), { href: answer.url, label: t('Open in Forgejo') });
    if (answer.attachment === false) toast(t('The screenshot could not be attached: {e}', { e: answer.attachmentError || '' }));
    if (answer.prompt) {
      try { const id = await investigateChat(answer); toast(t('Claude is investigating.'), { href: `/#g=${id}`, label: t('Open chat'), ms: TOAST_MS * 2 }); }
      catch (e) { toast(t('The issue was created, but the investigation chat could not be started: {e}', { e: e.message })); }
    }
  } catch (e) {
    d.status.textContent = t(e.message || 'Could not create the issue.'); // everything typed stays in the form
  } finally { d.send.disabled = false; }
}

// The repository the user chose stays with the text that is kept (#711).
function fillRepos(d, c, chosen) {
  d.repo.replaceChildren(...c.repos.map((r) => node('option', { value: r, textContent: r, selected: r === c.defaultRepo })));
  d.repo.value = c.repos.includes(chosen) ? chosen : c.defaultRepo;
}
const opening = latest(); // the context of an earlier opening must not land in a later report

// The buttons and fields of the dialog, once.
function wire(d) {
  d.send.addEventListener('click', () => send(d));
  d.cancel.addEventListener('click', () => close(d));
  d.previewButton.addEventListener('click', () => renderPreview(d));
  // Every choice of the user counts as typed, not only the text (#711).
  for (const field of [d.title, d.body]) field.addEventListener('input', () => { typed = true; });
  for (const field of [d.type, d.repo, d.file, d.investigate]) field.addEventListener('change', () => { typed = true; });
  registerEscape('dialogs', () => !d.box.classList.contains('hidden'), () => close(d));
  return d;
}

// { type, title, body, conversation, error }: what the page already knows.
export async function openIssue({ type = 'bug', title = '', body = '', conversation = currentConversation(), error = '' } = {}) {
  const c = await settings();
  if (!c.enabled) return;
  dialog ??= wire(build());
  const d = dialog, current = opening(), chosen = d.repo.value;
  const prefilled = Boolean(title || body), written = Boolean(d.title.value || d.body.value || d.file.value);
  const keep = typed && (!prefilled || (written && !confirm(t('Replace the text you typed?'))));
  fillRepos(d, c, keep ? chosen : '');
  if (!keep) {
    typed = false;
    d.type.value = type; d.title.value = title; d.body.value = body; d.file.value = ''; d.investigate.checked = false;
  }
  d.status.textContent = '';
  d.preview.classList.add('hidden'); d.body.classList.remove('hidden'); d.previewButton.textContent = t('Preview');
  d.box.classList.remove('hidden');
  d.title.focus();
  if (!keep && type === 'bug') await addContext(d, conversation, error, current);
}

async function addContext(d, conversation, error, current) {
  try {
    const r = await api('POST', '/api/issues/context', { conversation, errors: error ? [...errors, error] : errors, browser: browserInfo(), journal: true });
    if (!current()) return;
    if (!d.body.value.includes('## Context')) d.body.value = `${d.body.value ? `${d.body.value}\n\n` : ''}${r.text}`;
    // It goes along with the issue, so a preview that is already open shows it too (#861).
    if (!d.preview.classList.contains('hidden')) safeHtml(d.preview, d.body.value);
  } catch { /* the form works without the context */ }
}

// Where items are added to the menu: before the language choice (chat page) or Log out (every page), never after it.
export const MENU_END = '.menu-language, #menu-sign-out';

// The two menu buttons, only when the server has issue reporting set up.
export async function addMenuButtons(menu) {
  const c = await settings();
  if (!c.enabled || !menu || menu.querySelector('.menu-issue')) return;
  const anchor = menu.querySelector(MENU_END);
  for (const [type, label] of [['bug', t('🐞 Report bug')], ['feature', t('💡 Request feature')]]) {
    const b = node('button', { type: 'button', className: 'menu-issue', textContent: label });
    b.addEventListener('click', () => { menu.classList.add('hidden'); openIssue({ type }); });
    menu.insertBefore(b, anchor);
  }
  addIssuesButton(menu, anchor, c); // feat-12
}

// "Report bug about this" in the bar of an answer: hidden until the server has issue reporting set up.
export function messageButton(message, conversation) {
  const b = node('button', { type: 'button', textContent: t('🐞 Report bug'), title: t('Report a bug about this answer'), className: 'hidden' });
  b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const quote = String(message.text || '').slice(0, 600).split('\n').map((l) => `> ${l}`).join('\n');
    openIssue({ type: 'bug', conversation, body: `${t('About this answer:')}\n\n${quote}` });
  });
  settings().then((c) => { if (c.enabled) b.classList.remove('hidden'); });
  return b;
}
