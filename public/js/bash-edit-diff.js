// #111: the file edits that a Bash command made (details.bashEditDiff, shape-checked by the server) as diffs under the
// command's output. Renders with the shared fillDiff; touches nothing in chat-diff.js.
import { t } from './language.js';
import { fillDiff, countEl } from './chat-diff.js';

// entries: [{ file_path, old_string, new_string }] → <details> element, or null when there is nothing valid to show.
export function bashEditDiffView(entries) {
  if (!Array.isArray(entries)) return null;
  const det = document.createElement('details'); det.className = 'bash-edit-diff';
  const s = document.createElement('summary'); s.textContent = t('✎ Files changed by this command');
  det.append(s);
  let shown = 0;
  for (const e of entries.slice(0, 10)) {
    if (!e || typeof e.file_path !== 'string') continue;
    const pre = document.createElement('pre'); pre.className = 'diff';
    const count = fillDiff(pre, 'Edit', { file_path: e.file_path, old_string: String(e.old_string ?? ''), new_string: String(e.new_string ?? '') });
    if (!count) continue;
    shown++; if (shown === 1) s.append(' ', countEl(count));
    det.append(pre);
  }
  return shown ? det : null;
}
