// #112: line comments on a diff, collected and sent to Claude as ONE message. The notes live in sessionStorage (per chat,
// gone when the tab closes) until sent. Nothing is sent by itself: the message is put in the input field for the user.
import { t } from './language.js';
import { $, showError, st } from './chat-core.js';
import { buildNotesMessage } from './diff-notes-text.js';

const STORE = 'steward-diff-notes';
const MAX_NOTES = 100, MAX_TEXT = 2000;

const readNotes = (chat) => { try { const a = JSON.parse(sessionStorage.getItem(`${STORE}:${chat}`) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const writeNotes = (chat, list) => { try { if (list.length) sessionStorage.setItem(`${STORE}:${chat}`, JSON.stringify(list)); else sessionStorage.removeItem(`${STORE}:${chat}`); } catch { /* storage full or blocked: notes just do not persist */ } };

const kindOf = (r) => (r.classList.contains('plus') ? '+' : r.classList.contains('min') ? '-' : r.classList.contains('same') ? ' ' : null);

const announce = () => document.dispatchEvent(new CustomEvent('steward:diff-notes'));
// The notes are per chat, not per diff: every diff in the messages follows a change made in one of them (#262). One
// listener for the page: one per diff kept every diff of every chat that was ever open in memory (#425).
document.addEventListener('steward:diff-notes', () => {
  for (const bar of document.querySelectorAll('.diff-notes-bar')) bar.dispatchEvent(new CustomEvent('steward:notes-refresh'));
});

// Adds a "Comment" switch and a send bar for one diff (pre.diff). In comment mode a click on a line opens a note form below it.
// of = { file, id }: the path that was changed (the head line adds remarks in brackets) and the message the diff is in,
// so that a redrawn chat can mark the same lines again (#842).
export function addDiffNotes(host, pre, of) {
  const bar = document.createElement('div'); bar.className = 'buttons small diff-notes-bar';
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'choice'; toggle.textContent = t('💬 Comment on lines');
  const send = document.createElement('button'); send.type = 'button'; send.className = 'choice hidden';
  bar.append(toggle, send); host.append(bar);
  const rows = () => [...pre.querySelectorAll('.r:not(.note-form, .skipped)')];
  const textOf = (row) => (row.querySelector('.x') || row).textContent.slice(2);
  const refresh = () => {
    const list = readNotes(st.conversation), n = list.length;
    send.classList.toggle('hidden', n === 0);
    send.textContent = t('Send {n} comments to Claude', { n });
    const mine = list.filter((x) => x.at === of.id);
    for (const r of rows()) r.classList.toggle('noted', mine.some((x) => x.line === textOf(r) && x.kind === (kindOf(r) || ' ')));
  };
  bar.addEventListener('steward:notes-refresh', refresh);
  const form = (row) => {
    pre.querySelector('.note-form')?.remove();
    const f = document.createElement('span'); f.className = 'r note-form';
    const input = document.createElement('input'); input.type = 'text'; input.maxLength = MAX_TEXT; input.placeholder = t('Your comment on this line'); input.setAttribute('aria-label', input.placeholder);
    const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'choice'; ok.textContent = t('Add');
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'choice'; cancel.textContent = t('Cancel');
    const add = () => {
      const text = input.value.trim(); if (!text) return;
      const list = readNotes(st.conversation);
      // .x = sign + text; the line numbers sit in their own cells
      if (list.length >= MAX_NOTES) { showError(t('No room for more than {n} comments: send these first.', { n: MAX_NOTES })); return; } // the form stays
      list.push({ file: of.file, at: of.id, kind: kindOf(row) || ' ', line: textOf(row), text: text.slice(0, MAX_TEXT) });
      writeNotes(st.conversation, list); f.remove(); refresh(); announce();
    };
    ok.addEventListener('click', add); cancel.addEventListener('click', () => f.remove());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } else if (e.key === 'Escape') { e.preventDefault(); f.remove(); } });
    f.append(input, ok, cancel); row.after(f); input.focus();
  };
  pre.addEventListener('click', (e) => {
    const row = /** @type {Element} */ (e.target).closest?.('.r');
    if (!row || !pre.classList.contains('commenting') || row.classList.contains('note-form') || row.closest('.note-form') || !kindOf(row)) return;
    form(row);
  });
  toggle.addEventListener('click', () => { const on = pre.classList.toggle('commenting'); toggle.setAttribute('aria-pressed', String(on)); });
  send.addEventListener('click', () => {
    const list = readNotes(st.conversation); if (!list.length) return;
    const box = /** @type {HTMLTextAreaElement} */ ($('text')); box.value = (box.value ? `${box.value}\n\n` : '') + buildNotesMessage(list, t('Comments on the changes I saw ({n}):', { n: list.length }));
    box.dispatchEvent(new Event('input', { bubbles: true })); box.focus();
    writeNotes(st.conversation, []); refresh(); announce();
  });
  refresh();
}
