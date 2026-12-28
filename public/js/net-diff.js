// Net diff between two points of a chat (#109): per file the state before the first point against the state at the
// second (or now), plus the cost in between. The line diff itself is the shared fillDiff of chat-diff.js (only called).
import { t } from './language.js';
import { api } from './api.js';
import { registerEscape } from './commands.js';
import { $, errorText, paragraph, st } from './chat-core.js';
import { fillDiff } from './chat-diff.js';
import { site } from './site.js';
import { latest } from './util.js';

const WINDOW = 'net-diff';
const turn = latest(); // the newest comparison asked for: a later answer to an older one is dropped (#837)
$(WINDOW).querySelector('.close').addEventListener('click', () => $(WINDOW).classList.add('hidden'));
$(WINDOW).addEventListener('click', (e) => { if (e.target === $(WINDOW)) $(WINDOW).classList.add('hidden'); });
registerEscape('dialogs', () => !$(WINDOW).classList.contains('hidden'), () => $(WINDOW).classList.add('hidden'));
document.addEventListener('steward:chat-open', (e) => {
  const { id, prev } = /** @type {CustomEvent} */ (e).detail;
  if (id !== prev) { turn(); $(WINDOW).classList.add('hidden'); }
});

// Why a file has no line diff, or null when it has one.
function noDiff(f) {
  if (f.masked) return t('Not shown: this file may hold a secret.');
  if (f.expired) return t('The copy from this point was cleaned up after {n} days.', { n: site.limits.checkpointDays });
  if (!f.beforeKnown || !f.afterKnown) return t('The state at one of the points is unknown.');
  return f.after === null ? t('The file does not exist at the end point.') : null;
}

export async function showNetDiff(from, to = null, chat = st.conversation) {
  const current = turn();
  const el = $('net-diff-content'); el.replaceChildren(paragraph(t('Loading...')));
  $(WINDOW).classList.remove('hidden');
  let r;
  try { r = await api('GET', `/api/conversations/${chat}/changes/net?from=${from}${to ? `&to=${to}` : ''}`); } catch (e) { if (current()) el.replaceChildren(paragraph(errorText(e))); return; }
  if (!current()) return;
  el.replaceChildren(paragraph(t('{n} file(s) changed by this chat, {m} messages, cost {c} USD', { n: r.files.length, m: r.messages, c: r.cost.toFixed(2) })));
  if (r.incomplete) el.append(paragraph(t('Incomplete: the copies of some files from this point were cleaned up after {n} days.', { n: site.limits.checkpointDays })));
  if (!r.files.length) el.append(paragraph(t('No file changes between these points.')));
  for (const f of r.files) {
    const det = document.createElement('details');
    det.append(Object.assign(document.createElement('summary'), { textContent: f.path + (f.same ? t(' (no net change)') : '') }));
    const pre = document.createElement('pre'); pre.className = 'diff';
    const why = noDiff(f);
    if (why) pre.textContent = why;
    else fillDiff(pre, 'Write', { file_path: f.path, content: f.after }, f.before ?? '');
    det.append(pre); el.append(det);
  }
  if (r.truncated) el.append(paragraph(t('Only the first files are shown.')));
}
