// Line diff views for file changes (Edit/Write).
import { t } from './language.js';
import { wordMarks } from './diff-words.js';
// @ts-expect-error -- a URL that server.js maps onto lib/shown-text.js; tsc cannot resolve it (see globals.d.ts)
import { visibleText } from '/static/shared/shown-text.js';

const MAX_CELLS = 2e6;
// Not push(...list): a list of 100,000 lines overflows the call stack (#426).
const pushAll = (to, list) => { for (const x of list) to.push(x); };
// Line-by-line difference (LCS) after removing equal leading and trailing lines; too large = everything removed/added.
function lineDiff(a, b) {
  const x = a === '' ? [] : a.split('\n'), y = b === '' ? [] : b.split('\n');
  let p = 0; while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0; while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  const xm = x.slice(p, x.length - s), ym = y.slice(p, y.length - s);
  const out = x.slice(0, p).map((r) => ['=', r]);
  if (xm.length * ym.length > MAX_CELLS) { pushAll(out, xm.map((r) => ['-', r])); pushAll(out, ym.map((r) => ['+', r])); }
  else {
    const n = xm.length, m = ym.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = xm[i] === ym[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (xm[i] === ym[j]) { out.push(['=', xm[i]]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) out.push(['-', xm[i++]]); else out.push(['+', ym[j++]]);
    }
    while (i < n) out.push(['-', xm[i++]]); while (j < m) out.push(['+', ym[j++]]);
  }
  pushAll(out, x.slice(x.length - s).map((r) => ['=', r]));
  return out;
}
const SHOW_ROWS = 200; // more rows than this wait behind "show more"
const CONTEXT = 3;
// One diff row: old/new line-number gutter (hidden on a phone by CSS) and the text, with optional word marks.
function diffRow(className, sign, text, oldNo, newNo, pieces) {
  const r = document.createElement('span'); r.className = `r ${className}`;
  const num = (n) => Object.assign(document.createElement('span'), { className: 'n', textContent: n ?? '' });
  const body = document.createElement('span'); body.className = 'x';
  body.append(sign);
  if (pieces) for (const [piece, changed] of pieces) {
    if (!changed) body.append(piece);
    else { const w = document.createElement('mark'); w.className = 'w'; w.textContent = piece; body.append(w); }
  } else body.append(text);
  r.append(num(oldNo), num(newNo), body);
  return r;
}
// Pairs the removed and added lines of one change block (by position) and marks the words that differ.
function marksFor(lines, from, to) {
  const minus = [], plus = [];
  for (let k = from; k < to; k++) (lines[k][0] === '-' ? minus : plus).push(k);
  const out = new Map();
  for (let k = 0; k < Math.min(minus.length, plus.length); k++) {
    const m = wordMarks(lines[minus[k]][1], lines[plus[k]][1]);
    if (m) { out.set(minus[k], m.a); out.set(plus[k], m.b); }
  }
  return out;
}
function appendDiff(target, lines, startNo = 1) {
  let plus = 0, min = 0, oldNo = startNo, newNo = startNo;
  const rows = [];
  const emit = (el) => { rows.push(el); target.append(el); };
  const same = (k) => emit(diffRow('same', '  ', lines[k][1], oldNo++, newNo++));
  for (let i = 0; i < lines.length; i++) {
    if (lines[i][0] === '=') {
      let j = i; while (j < lines.length && lines[j][0] === '=') j++;
      const run = j - i, begin = i === 0, end = j === lines.length;
      const before = begin ? 0 : CONTEXT, after = end ? 0 : CONTEXT;
      if (run > before + after + 1) {
        for (let k = i; k < i + before; k++) same(k);
        const hidden = run - before - after, first = [oldNo, newNo];
        const fold = document.createElement('button'); fold.type = 'button'; fold.className = 'r skipped';
        fold.textContent = t('  … {n} unchanged lines …', { n: hidden }); fold.title = t('Show the unchanged lines');
        const from = i + before;
        fold.addEventListener('click', () => {
          const frag = document.createDocumentFragment();
          for (let k = 0; k < hidden; k++) frag.append(diffRow('same', '  ', lines[from + k][1], first[0] + k, first[1] + k));
          fold.replaceWith(frag);
        });
        emit(fold); oldNo += hidden; newNo += hidden;
        for (let k = j - after; k < j; k++) same(k);
      } else for (let k = i; k < j; k++) same(k);
      i = j - 1;
    } else {
      let j = i; while (j < lines.length && lines[j][0] !== '=') j++;
      const marks = marksFor(lines, i, j);
      // Removed lines of the block first, then the added ones (the line diff already orders them like that).
      for (let k = i; k < j; k++) {
        if (lines[k][0] === '-') { min++; emit(diffRow('min', '- ', lines[k][1], oldNo++, null, marks.get(k))); }
      }
      for (let k = i; k < j; k++) {
        if (lines[k][0] === '+') { plus++; emit(diffRow('plus', '+ ', lines[k][1], null, newNo++, marks.get(k))); }
      }
      i = j - 1;
    }
  }
  return { plus, min, rows };
}
// Rows beyond the cap stay hidden behind one button.
function capRows(target, rows) {
  if (rows.length <= SHOW_ROWS) return;
  const rest = rows.slice(SHOW_ROWS);
  for (const r of rest) r.hidden = true;
  const more = document.createElement('button'); more.type = 'button'; more.className = 'r skipped more';
  more.textContent = t('Show {n} more lines', { n: rest.length });
  more.addEventListener('click', () => { for (const r of rest) r.hidden = false; more.remove(); });
  target.append(more);
}
// Fills target with the diff of a file change; returns { plus, min }, or null if there is nothing to show.
// `context` = what the server recorded around an edit: { start, before, after } (one per edit for MultiEdit). Without it
// (old chats, a file that was gone) the numbering starts at 1 and there is no surrounding text, as before.
export function fillDiff(target, tool, input, formerly, context) {
  if (!input || typeof input.file_path !== 'string') return null;
  const pieces = tool === 'Edit' ? [[input.old_string ?? '', input.new_string ?? '']]
    : tool === 'MultiEdit' && Array.isArray(input.edits) ? input.edits.map((e) => [e.old_string ?? '', e.new_string ?? ''])
    : tool === 'Write' ? [[typeof formerly === 'string' ? formerly : '', String(input.content ?? '')]] : null;
  if (!pieces) return null;
  // Hidden characters are written out (#313), in the path and in every line. A file with only CRLF line ends would get
  // a mark on each line: those are said once in the head instead. With mixed line ends every CR stays visible.
  const sides = pieces.flat().map(String);
  const crlf = sides.some((s) => s.includes('\r\n')) && !sides.some((s) => /(^|[^\r])\n/.test(s));
  const plain = (s) => visibleText(crlf ? String(s).replace(/\r\n/g, '\n') : s);
  const line = (s) => visibleText(crlf ? String(s).replace(/\r$/, '') : s);
  target.replaceChildren();
  const head = document.createElement('span'); head.className = 'head';
  head.textContent = visibleText(input.file_path) + (crlf ? ' (CRLF)' : '') + (tool === 'Write' ? (formerly === '' ? t(' (new file)') : formerly === undefined || formerly === null ? t(' (current content unknown: everything shown as new)') : t(' (whole file replaced)')) : input.replace_all ? t(' (all occurrences)') : '');
  target.append(head);
  const total = { plus: 0, min: 0 }, all = [];
  const contexts = tool === 'Edit' ? [context] : Array.isArray(context) ? context : [];
  pieces.forEach(([a, b], n) => {
    if (n) { const s = document.createElement('span'); s.className = 'r skipped'; s.textContent = '  ⋯'; target.append(s); all.push(s); }
    const c = contexts[n];
    let lines = lineDiff(plain(a), plain(b));
    const ok = c && Number.isInteger(c.start) && c.start >= 1 && Array.isArray(c.before) && Array.isArray(c.after);
    // Unchanged lines around the change; the fold logic then collapses everything beyond three lines of context.
    const around = (list) => list.map((l) => ['=', line(l)]);
    if (ok) { lines = around(c.before).concat(lines, around(c.after)); }
    const r = appendDiff(target, lines, ok ? c.start - c.before.length : 1); total.plus += r.plus; total.min += r.min; pushAll(all, r.rows);
  });
  capRows(target, all);
  return total;
}
export function countEl({ plus, min }) {
  const s = document.createElement('span'); s.className = 'count';
  const p = document.createElement('span'); p.className = 'p'; p.textContent = `+${plus}`;
  const m = document.createElement('span'); m.className = 'm'; m.textContent = ` −${min}`;
  s.append(p, m); return s;
}
