// #113: read-only git view of the repo folders the admin configured (repo_view.dirs): working tree, staged, or two
// revisions. Builds its own window and ⋯ menu entry; nothing is shown when no folder is configured or for a non-admin.
import { t } from './language.js';
import { api } from './api.js';
import { isAdmin } from './me.js';
import { registerEscape } from './commands.js';
import { $, errorText } from './chat-core.js';
import { setActions } from './chat-head.js';
import { latest } from './util.js';

const LINE_CLASS = { '+': 'plus', '-': 'min', '@': 'skipped', ' ': 'same' };
const mk = (tag, className, text) => Object.assign(document.createElement(tag), { className: className || '', textContent: text ?? '' });

// A unified diff of one file, as colored lines (plain text nodes only).
function fileDiff(f) {
  const det = mk('details'); det.open = true;
  // Only the header before the first @@ is left out: inside a hunk "--- x" is a removed line "-- x".
  // A file without a hunk (binary, only renamed or mode changed) shows its header lines instead.
  const lines = f.text.replace(/\n$/, '').split('\n');
  const hunks = lines.some((l) => l.startsWith('@@'));
  const pre = mk('pre', 'diff');
  let inHunk = false, plus = 0, min = 0;
  for (const line of lines) {
    if (line.startsWith('@@')) inHunk = true;
    else if (line.startsWith('diff --git ')) inHunk = false;
    if (hunks ? !inHunk : /^(diff --git|index )/.test(line)) continue;
    if (inHunk && line[0] === '+') plus++;
    else if (inHunk && line[0] === '-') min++;
    pre.append(mk('span', `r ${inHunk ? LINE_CLASS[line[0]] || 'same' : 'same'}`, line));
  }
  det.append(mk('summary', '', `${f.path}  +${plus} −${min}`), pre);
  return det;
}

function build() {
  const w = mk('div', 'window plain hidden'); w.id = 'repo-view'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'repo-view-title');
  const card = mk('div', 'window-card wide');
  const head = mk('div', 'panel-head'); const h = mk('h2', '', t('Git changes (read-only)')); h.id = 'repo-view-title';
  const close = mk('button', 'icon close', '✕'); close.type = 'button'; close.setAttribute('aria-label', t('Close'));
  head.append(h, close);
  const controls = mk('div', 'buttons small');
  const dir = mk('select'); dir.setAttribute('aria-label', t('Folder'));
  const mode = mk('select'); mode.setAttribute('aria-label', t('Show'));
  for (const [v, label] of [['working', t('Working tree')], ['staged', t('Staged')], ['range', t('Between two revisions')]]) mode.append(Object.assign(mk('option', '', label), { value: v }));
  const a = mk('input'); a.placeholder = t('From (revision)'); const b = mk('input'); b.placeholder = t('To (revision)'); a.hidden = b.hidden = true;
  const go = mk('button', 'choice', t('Show')); go.type = 'button';
  controls.append(dir, mode, a, b, go);
  const info = mk('p', 'sub'); const body = mk('div');
  card.append(head, controls, info, body); w.append(card); document.body.append(w);
  const closeView = () => w.classList.add('hidden');
  close.addEventListener('click', closeView);
  w.addEventListener('click', (e) => { if (e.target === w) closeView(); });
  registerEscape('dialogs', () => !w.classList.contains('hidden'), closeView);
  mode.addEventListener('change', () => { a.hidden = b.hidden = mode.value !== 'range'; });
  const turn = latest();
  const load = async () => {
    const current = turn();
    info.textContent = t('Loading...'); body.replaceChildren();
    const q = new URLSearchParams({ dir: dir.value, mode: mode.value }); if (mode.value === 'range') { q.set('a', a.value.trim()); q.set('b', b.value.trim()); }
    let r;
    try { r = await api('GET', `/api/git/changes?${q}`); } catch (e) { if (current()) info.textContent = errorText(e); return; }
    if (!current()) return;
    body.replaceChildren();
    info.textContent = [t('{n} files', { n: r.files.length }), r.hidden ? t('{n} hidden (secret files)', { n: r.hidden }) : '', r.truncated ? t('output shortened') : '', t('read-only')].filter(Boolean).join(' · ');
    if (r.status.length) { const ul = mk('ul', 'folder-list'); for (const s of r.status) ul.append(mk('li', '', `${s.xy}  ${s.path}`)); body.append(ul); }
    for (const f of r.files) body.append(fileDiff(f));
  };
  go.addEventListener('click', load);
  return { w, dir, load };
}

// The menu entry appears only if the server lists at least one configured folder (admins only).
async function init() {
  if (!(await isAdmin())) return;
  let dirs;
  try { dirs = (await api('GET', '/api/git/repos')).dirs; } catch { return; }
  if (!dirs?.length) return;
  const list = $('actions-list'); if (!list) return;
  const view = build();
  for (const d of dirs) view.dir.append(Object.assign(mk('option', '', d), { value: d }));
  const item = mk('button', '', t('🔀 Git changes')); item.type = 'button'; item.id = 'action-repo-view';
  item.addEventListener('click', () => { setActions(false); view.w.classList.remove('hidden'); view.load(); });
  list.append(item);
}
init();
