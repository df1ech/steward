// #111: the file edits that a Bash command made (details.bashEditDiff, shape-checked by the server) as diffs under the
// command's output. Renders with the shared fillDiff; touches nothing in chat-diff.js.
import { t } from './language.js';
import { fillDiff, countEl } from './chat-diff.js';

// entries: [{ file_path, old_string, new_string }] → <details> element, or null when there is nothing valid to show.
// The count in the summary is the sum over the files shown; `more` = files the server left out, which is then said (#842).
export function bashEditDiffView(entries, more = 0) {
  if (!Array.isArray(entries)) return null;
  const det = document.createElement('details'); det.className = 'bash-edit-diff';
  const s = document.createElement('summary'); s.textContent = t('✎ Files changed by this command');
  det.append(s);
  let shown = 0;
  const sum = { plus: 0, min: 0 };
  for (const e of entries.slice(0, 10)) {
    if (!e || typeof e.file_path !== 'string') continue;
    const pre = document.createElement('pre'); pre.className = 'diff';
    const count = fillDiff(pre, 'Edit', { file_path: e.file_path, old_string: String(e.old_string ?? ''), new_string: String(e.new_string ?? '') });
    if (!count) continue;
    shown++; sum.plus += count.plus; sum.min += count.min;
    det.append(pre);
  }
  if (!shown) return null;
  s.append(' ', countEl(sum));
  const left = (Number(more) || 0) + Math.max(0, entries.length - 10);
  if (left > 0) det.append(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('More changed files, not shown here: {n}', { n: left }) }));
  return det;
}
