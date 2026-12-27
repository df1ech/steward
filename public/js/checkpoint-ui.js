// Rewind window: offer to put the files Claude changed back as they were before the chosen message (#108), and a
// link to the net diff since that message (#109).
import { t } from './language.js';
import { api } from './api.js';
import { st } from './chat-core.js';
import { showNetDiff } from './net-diff.js';

// Adds the file choice to the rewind window. → { restoreFirst(): Promise } to call before the rewind itself.
export async function addCheckpointChoice(el, bid) {
  const none = { restoreFirst: async () => {} };
  let r;
  try { r = await api('GET', `/api/conversations/${st.conversation}/checkpoints?message=${bid}`); } catch (e) {
    el.append(Object.assign(document.createElement('p'), { className: 'explanation', textContent: t('The files to put back could not be loaded: {f}', { f: e.message }) }));
    return none;
  }
  const files = r.files || [];
  if (!files.length) return none;
  const todo = files.filter((f) => f.allowed);
  const box = document.createElement('label'); box.className = 'checkpoint-choice';
  const input = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'checkpoint-restore', disabled: !todo.length });
  box.append(input, document.createTextNode(' ' + t('Also put {n} file(s) back as they were before this message', { n: todo.length })));
  const list = document.createElement('ul'); list.className = 'checkpoint-files';
  for (const f of files) {
    const li = document.createElement('li');
    li.textContent = `${f.path} — ${f.allowed ? (f.action === 'delete' ? t('will be deleted (Claude created it)') : t('will be restored')) : t(f.reason || 'skipped')}`;
    list.append(li);
  }
  const net = Object.assign(document.createElement('button'), { type: 'button', className: 'change-button', textContent: t('Net diff since here') });
  net.addEventListener('click', () => showNetDiff(bid));
  el.append(box, list, net);
  return {
    restoreFirst: async () => {
      if (!input.checked) return;
      await api('POST', `/api/conversations/${st.conversation}/checkpoints/restore`, { message: bid, confirm: true });
    },
  };
}
