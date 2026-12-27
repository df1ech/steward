// The output well of a tool result: ANSI colours, 20-line cap with "show all", copy, wrap toggle (#135), and the
// numbered, highlighted view of a Read result (#134).
import { t } from './language.js';
import { ansiFragment, stripAnsi } from './ansi.js';
import { copyButton } from './chat-markdown.js';

export const CAP_LINES = 20;
const NUMBERED = /^\s*(\d+)(?:→|\t)(.*)$/;
const PHONE = '(max-width: 800px)';
const hljs = () => window.hljs;

// Read output "   12→text" → { numbers, code }, or null when it is not in that shape (then the plain well is used).
// cut = the server shortened the text: its end can fall in the middle of a line number, that rest is left out (#839).
export function parseNumbered(text, cut = false) {
  const lines = String(text).split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (cut && lines.length > 1 && /^\s*\d*$/.test(lines[lines.length - 1])) lines.pop();
  if (!lines.length) return null;
  const numbers = [], code = [];
  for (const l of lines) { const m = NUMBERED.exec(l); if (!m) return null; numbers.push(m[1]); code.push(m[2]); }
  return { numbers, code: code.join('\n') };
}

const languageOf = (path) => { const m = /\.([A-Za-z0-9]+)$/.exec(path || ''); return m ? m[1].toLowerCase() : ''; };

function toolbar(plain, pre) {
  const bar = document.createElement('div'); bar.className = 'well-bar';
  const copy = copyButton(plain); copy.classList.add('well-button');
  const wrap = document.createElement('button'); wrap.type = 'button'; wrap.className = 'copy well-button wrap-toggle'; wrap.textContent = '↔'; wrap.title = t('Toggle line wrapping');
  const sync = () => wrap.setAttribute('aria-pressed', String(!pre.classList.contains('nowrap')));
  wrap.addEventListener('click', () => { pre.classList.toggle('nowrap'); sync(); });
  sync();
  bar.append(wrap, copy);
  return bar;
}

// Plain or ANSI output. `shortened` = the server cut the output.
export function outputWell(text, { error = false, shortened = false } = {}) {
  const well = document.createElement('div'); well.className = `well${error ? ' error' : ''}`;
  const pre = document.createElement('pre'); pre.className = 'well-pre';
  if (!window.matchMedia(PHONE).matches) pre.classList.add('nowrap'); // phone: wrapped by default
  const lines = String(text).split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const full = lines.join('\n');
  const show = (upto) => { pre.replaceChildren(ansiFragment(upto)); };
  if (lines.length > CAP_LINES) {
    show(lines.slice(0, CAP_LINES).join('\n'));
    const all = document.createElement('button'); all.type = 'button'; all.className = 'show-all';
    all.textContent = t('Show all {n} lines', { n: lines.length });
    all.addEventListener('click', () => { show(full); all.remove(); });
    well.append(toolbar(stripAnsi(full), pre), pre, all);
  } else { show(full); well.append(toolbar(stripAnsi(full), pre), pre); }
  if (shortened) well.append(cutNote());
  return well;
}

// Read result with real line numbers. The highlighting waits until the row is opened (highlightNow): colouring the
// closed rows of a whole page cost a second or more per opened chat (#427). The text itself is there from the start.
export function readView(parsed, path) {
  const box = document.createElement('div'); box.className = 'read-view';
  const gutter = document.createElement('pre'); gutter.className = 'read-gutter'; gutter.textContent = parsed.numbers.join('\n'); gutter.setAttribute('aria-hidden', 'true');
  const pre = document.createElement('pre'); pre.className = 'read-code';
  const code = document.createElement('code'); code.textContent = parsed.code;
  const lang = languageOf(path);
  if (lang && parsed.code.length < 200000 && hljs()?.getLanguage?.(lang)) { code.className = `language-${lang}`; code.dataset.colour = '1'; }
  pre.append(code);
  box.append(gutter, pre);
  return box;
}

// Highlights what still waits inside `el`.
export function highlightNow(el) {
  for (const code of el.querySelectorAll('code[data-colour]')) {
    delete code.dataset.colour;
    try { hljs().highlightElement(code); } catch { /* unknown language: plain */ }
  }
}

// The mark under a result the server cut off.
export const cutNote = () => Object.assign(document.createElement('small'), { className: 'well-cut', textContent: t('… (truncated)') });
