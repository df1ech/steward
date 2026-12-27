// Grep/Glob results grouped per file (#136). Unparsable output returns null: the caller keeps the plain well.
import { t } from './language.js';
import { openFile } from './chat-viewer.js';
import { isSearchTool, parseHits, searchPattern } from './hits-parse.js';

export { isSearchTool };
const MAX_ROWS = 200; // beyond this the rest sits behind one button
const LITERAL = /^[\w .\-/@#=]+$/; // marks are only drawn for a pattern without regex syntax

// Text with the literal pattern wrapped in <mark>; built from nodes, never markup.
function marked(text, pattern, ignoreCase) {
  const frag = document.createDocumentFragment();
  if (!pattern || !LITERAL.test(pattern)) { frag.append(text); return frag; }
  const hay = ignoreCase ? text.toLowerCase() : text, needle = ignoreCase ? pattern.toLowerCase() : pattern;
  let at = 0;
  for (let i = hay.indexOf(needle); i !== -1 && needle; i = hay.indexOf(needle, at)) {
    if (i > at) frag.append(text.slice(at, i));
    const m = document.createElement('mark'); m.textContent = text.slice(i, i + needle.length); frag.append(m);
    at = i + needle.length;
  }
  frag.append(text.slice(at));
  return frag;
}

// → element, or null when the output is not a search result.
export function hitsView(text, tool, input) {
  const groups = parseHits(text);
  if (!groups) return null;
  const sp = searchPattern(tool, input) || { pattern: '', ignoreCase: false };
  const root = document.createElement('div'); root.className = 'hits';
  for (const g of groups) {
    const box = document.createElement('div'); box.className = 'hit-file';
    const head = document.createElement(g.path.startsWith('/') ? 'button' : 'span');
    head.className = 'hit-path'; if (head instanceof HTMLButtonElement) { head.type = 'button'; head.title = t('Open in the file viewer'); head.addEventListener('click', () => openFile(g.path)); }
    const name = document.createElement('span'); name.className = 'hit-name'; name.textContent = g.path;
    head.append(name);
    if (g.rows.length) { const n = document.createElement('span'); n.className = 'hit-count'; n.textContent = String(g.rows.length); head.append(n); }
    box.append(head);
    for (const r of g.rows) {
      const row = document.createElement('div'); row.className = 'hit-row';
      const no = document.createElement('span'); no.className = 'hit-line'; no.textContent = String(r.line);
      const tx = document.createElement('span'); tx.className = 'hit-text'; tx.append(marked(r.text, sp.pattern, sp.ignoreCase));
      row.append(no, tx); box.append(row);
    }
    root.append(box);
  }
  const rows = /** @type {HTMLElement[]} */ ([...root.querySelectorAll('.hit-file')]);
  let count = 0, hide = false;
  const rest = [];
  for (const box of rows) {
    if (hide) { box.hidden = true; rest.push(box); continue; }
    count += Math.max(1, box.querySelectorAll('.hit-row').length);
    if (count >= MAX_ROWS) hide = true;
  }
  if (rest.length) {
    const more = document.createElement('button'); more.type = 'button'; more.className = 'show-all';
    more.textContent = t('Show {n} more files', { n: rest.length });
    more.addEventListener('click', () => { for (const b of rest) b.removeAttribute('hidden'); more.remove(); });
    root.append(more);
  }
  return root;
}
