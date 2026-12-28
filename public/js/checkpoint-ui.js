// Rewind window: offer to put the files Claude changed back as they were before the chosen message (#108), and a
// link to the net diff since that message (#109).
import { t, tNumber } from './language.js';
import { api } from './api.js';
import { showNetDiff } from './net-diff.js';

// Adds the file choice to the rewind window of chat `chat` (#705). → { restoreFirst(): Promise } to call before the
// rewind itself; it throws when a ticked file was not put back, so the chat is then not rewound (#710).
export async function addCheckpointChoice(el, bid, chat) {
  const none = { restoreFirst: async () => {} };
  let r;
  try { r = await api('GET', `/api/conversations/${chat}/checkpoints?message=${bid}`); } catch (e) {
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
    li.textContent = `${f.path} — ${f.allowed ? (f.action === 'delete' ? t('will be deleted (Claude created it)') : t('will be restored')) : tNumber(f.reason || 'skipped')}`;
    if (f.allowed && f.changed) li.append(Object.assign(document.createElement('strong'), { textContent: ' ' + t('⚠ changed since Claude last wrote it (by hand or by a command): those changes will be lost') }));
    list.append(li);
  }
  const net = Object.assign(document.createElement('button'), { type: 'button', className: 'change-button', textContent: t('Net diff since here') });
  net.addEventListener('click', () => showNetDiff(bid, null, chat));
  el.append(box, list, net);
  return {
    restoreFirst: async () => {
      if (!input.checked) return;
      const r = await api('POST', `/api/conversations/${chat}/checkpoints/restore`, { message: bid, confirm: true });
      const failed = (r.skipped || []).filter((x) => !x.unchanged && todo.some((f) => f.path === x.path && f.machine === x.machine));
      if (failed.length) throw new Error(t('Not put back: {l}. The chat was not rewound.', { l: failed.map((x) => `${x.path} (${tNumber(x.reason || 'skipped')})`).join('; ') }));
    },
  };
}
