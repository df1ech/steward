// @-mentions in the composer (#98): machines (from the site settings), memory notes and local paths. Only names that
// Steward already lists are offered; paths come from the server's allowlist (GET /api/mention/paths, admin only).
// Picking inserts plain text ("machine:/", the note's path, a path), so the permission window names the right machine.
import { api } from './api.js';
import { isAdmin } from './me.js';
import { t } from './language.js';
import { $ } from './chat-core.js';
import { site } from './site.js';
import { field } from './composer-field.js';
import { hideChatRef, updateChatRef } from './composer-chatref.js';
import { applyMention, isPathQuery, mentionAt } from './composer-logic.js';

const MAX = 12;
const NOTES_TTL_MS = 30000;
const PATH_DELAY_MS = 120;
let menu = null, items = [], choice = 0, shownQuery = null, mention = null, notes = { at: 0, map: '', names: [] }, timer = null, seq = 0;

function el() {
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'mention'; menu.className = 'slash mention hidden'; menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', t('Mentions'));
    $('slash').after(menu);
  }
  return menu;
}
export function hideMention() { items = []; mention = null; choice = 0; shownQuery = null; menu?.classList.add('hidden'); }

async function loadNotes() {
  if (Date.now() - notes.at < NOTES_TTL_MS) return;
  notes.at = Date.now();
  try { const r = await api('GET', '/api/memory'); notes = { at: Date.now(), map: r.map, names: r.notes.map((n) => n.name) }; } catch { /* only machines then */ }
}
function render() {
  const m = el(); m.replaceChildren();
  m.classList.toggle('hidden', !items.length);
  if (items.length) hideChatRef(); // one '@' menu at a time: this one opens later and takes over (#265)
  items.forEach((it, i) => {
    const r = document.createElement('button'); r.type = 'button'; r.className = `slash-item${i === choice ? ' chosen' : ''}`; r.setAttribute('role', 'option');
    const n = document.createElement('span'); n.className = 'name'; n.textContent = it.label;
    const u = document.createElement('span'); u.className = 'explanation'; u.textContent = it.kind;
    r.append(n, u);
    r.addEventListener('mousedown', (e) => { e.preventDefault(); pick(i); });
    m.append(r);
  });
}
async function refresh() {
  const input = field();
  mention = mentionAt(input.value, input.selectionStart);
  if (!mention) { hideMention(); return; }
  const q = mention.query, mine = ++seq, paths = await isAdmin();
  let list;
  if (isPathQuery(q)) {
    try { list = !paths ? [] : (await api('GET', `/api/mention/paths?q=${encodeURIComponent(q)}`)).items.map((p) => ({ label: p.path, insert: p.path, kind: p.dir ? t('folder') : t('file') })); } catch { list = []; }
  } else {
    await loadNotes();
    const low = q.toLowerCase();
    list = [
      ...site.targets.filter((n) => n.toLowerCase().includes(low)).map((n) => ({ label: n, insert: `${n}:/`, kind: t('machine') })),
      ...notes.names.filter((n) => n.toLowerCase().includes(low)).map((n) => ({ label: n, insert: `${notes.map}/${n}`, kind: t('memory note') })),
      ...(q === '' && paths ? [{ label: '/', insert: '/', kind: t('local path') }] : []),
    ];
  }
  if (mine !== seq) return; // a newer keystroke is already being answered
  if (q !== shownQuery) { choice = 0; shownQuery = q; } // another search text starts at the top (#434)
  items = list.slice(0, MAX); choice = Math.min(choice, Math.max(0, items.length - 1));
  render();
  if (!items.length) updateChatRef(); // no machine, note or path for it: the chats take '@' over at once (#852)
}
function pick(i) {
  const it = items[i], input = field();
  if (!it || !mention) return;
  const r = applyMention(input.value, input.selectionStart, mention, it.insert);
  hideMention();
  input.value = r.value; input.focus(); input.setSelectionRange(r.caret, r.caret);
  input.dispatchEvent(new Event('input')); // the draft too (#844); for a folder or a machine the menu carries on inside
  if (!it.insert.endsWith('/')) { clearTimeout(timer); seq++; hideMention(); }
}
// To call on every input event of the text field.
export function mentionInput() {
  const input = field();
  if (!mentionAt(input.value, input.selectionStart)) { clearTimeout(timer); seq++; hideMention(); return; }
  clearTimeout(timer); timer = setTimeout(refresh, PATH_DELAY_MS);
}
// Arrow keys, Enter, Tab and Escape in the open menu; true = the key was used.
export function mentionKey(e) {
  if (!items.length || !menu || menu.classList.contains('hidden')) return false;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); choice = (choice + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; render(); return true; }
  if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); pick(choice); return true; }
  if (e.key === 'Escape') { e.preventDefault(); hideMention(); return true; }
  return false;
}
