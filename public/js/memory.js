// Memory page: view and edit Claude's notes.
import { api, notification, notLoggedIn } from './api.js';
import { t, translatePage, applySiteLanguage } from './language.js';
import { linkNavigation } from './back.js';
import { linkMenu } from './menu.js';
import { $, $field, dateTime, fillList, latest, listEntry, safeDecode } from './util.js';
import { guardEdits } from './edit-guard.js';

const st = { notes: [], current: null, changed: null, fresh: false, dirty: false };
const turn = latest(); // the note that is open now
let guard = null;
const size = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} kB` : `${n} B`);

async function loadNotes() {
  try { st.notes = (await api('GET', '/api/memory')).notes; } catch (e) {
    if (notLoggedIn(e)) { location.href = '/login'; return; }
    notification($('notification'), 'error', e.message); return;
  }
  showList();
}

function showList() {
  fillList(st.notes, (n) => {
    const detail = [n.index ? t('index: Claude reads this in every chat') : n.title, n.kind, size(n.size), dateTime(n.changed)].filter(Boolean).join(' · ');
    return listEntry([n.index ? `★ ${n.name}` : n.name], detail, n.name);
  });
}

function showBox(edit) {
  $('list-box').classList.toggle('hidden', edit);
  $('edit-box').classList.toggle('hidden', !edit);
}

async function openNote(name, { keepNotice = false } = {}) {
  const current = turn();
  if (!name) { st.current = null; showBox(false); loadNotes(); return; }
  st.fresh = name === '+';
  st.dirty = false;
  showBox(true);
  $('new-name').classList.toggle('hidden', !st.fresh);
  $('remove').classList.toggle('hidden', st.fresh || name === 'MEMORY.md');
  $('reload').classList.toggle('hidden', st.fresh);
  if (!keepNotice) notification($('notification'), '', '');
  if (st.fresh) {
    st.current = null; st.changed = null;
    $('name').textContent = t('New note');
    $('info').textContent = t('Afterwards, don\'t forget to add a line to MEMORY.md, otherwise Claude won\'t find the note.');
    $field('new-name').value = '';
    $field('text').value = `---\nname: \ndescription: \nmetadata:\n  type: project\n---\n\n`;
    /** @type {HTMLTextAreaElement} */ ($('text')).readOnly = false; $field('save').disabled = false;
    $('new-name').focus();
    return;
  }
  // Nothing of the previous note stays behind while this one is fetched, and nothing can be saved until it is here.
  st.current = name; st.changed = null;
  $('name').textContent = name; $('info').textContent = t('Loading...'); $field('text').value = ''; $field('save').disabled = true;
  /** @type {HTMLTextAreaElement} */ ($('text')).readOnly = true;
  let r;
  try { r = await api('GET', `/api/memory/${encodeURIComponent(name)}`); } catch (e) { if (current()) $('info').textContent = e.message; return; }
  if (!current()) return;
  st.current = r.name; st.changed = r.changed;
  $field('text').value = r.text;
  /** @type {HTMLTextAreaElement} */ ($('text')).readOnly = r.masked; $field('save').disabled = r.masked;
  $('info').textContent = r.masked
    ? t('This contains something that looks like a secret: it is masked (***) and the note is read-only here.')
    : t('Last changed {t}.', { t: dateTime(r.changed) });
}

async function saveNote() {
  if ($field('save').disabled) return; // also for Ctrl+S: a note that is not loaded must not be saved (#446)
  const name = st.fresh ? $field('new-name').value.trim().replace(/(\.md)?$/, '.md') : st.current;
  if (!name || name === '.md') { notification($('notification'), 'error', t('Give the note a name.')); return; }
  $field('save').disabled = true;
  const current = turn.peek(), sent = $field('text').value;
  try {
    const r = await api('PUT', `/api/memory/${encodeURIComponent(name)}`, { text: sent, changed: st.fresh ? null : st.changed });
    notification($('notification'), 'ok', t('Saved: {n}. Claude uses it from the next message.', { n: r.name }));
    if (!current()) return; // another note was opened meanwhile: its state is not ours to touch
    st.changed = r.changed; st.dirty = $field('text').value !== sent;
    if (st.fresh && !st.dirty) { history.replaceState(null, '', `#${encodeURIComponent(r.name)}`); guard.sync(); openNote(r.name, { keepNotice: true }); return; }
    if (st.fresh) { st.fresh = false; st.current = r.name; history.replaceState(null, '', `#${encodeURIComponent(r.name)}`); guard.sync(); }
    $('info').textContent = t('Last changed {t}.', { t: dateTime(r.changed) });
  } catch (e) { notification($('notification'), 'error', e.message); if (!current()) return; }
  $field('save').disabled = false;
}

$('save').addEventListener('click', saveNote);
$('reload').addEventListener('click', () => { if (!st.dirty || confirm(t('Your changes will be lost. Reload?'))) openNote(st.current); });
$('remove').addEventListener('click', async () => {
  if (!st.current || !confirm(t("Delete note '{n}'? Steward keeps a copy; also remove its line from MEMORY.md.", { n: st.current }))) return;
  try { await api('DELETE', `/api/memory/${encodeURIComponent(st.current)}`); st.dirty = false; location.hash = ''; notification($('notification'), 'ok', t('Deleted.')); }
  catch (e) { notification($('notification'), 'error', e.message); }
});
$('to-list').addEventListener('click', () => { if (!st.dirty || confirm(t('Your changes will be lost. Go back anyway?'))) { st.dirty = false; location.hash = ''; } });
$('new').addEventListener('click', () => { location.hash = '+'; });
$('filter').addEventListener('input', showList);
$('text').addEventListener('input', () => { st.dirty = true; });
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !$('edit-box').classList.contains('hidden')) { e.preventDefault(); saveNote(); }
});
addEventListener('beforeunload', (e) => { if (st.dirty) e.preventDefault(); });
guard = guardEdits(() => st.dirty, () => { st.dirty = false; });
addEventListener('hashchange', () => openNote(safeDecode(location.hash.slice(1))));

translatePage();
linkNavigation();
linkMenu();
api('GET', '/api/settings').then((i) => applySiteLanguage(i)).catch(() => {})
  .finally(() => openNote(safeDecode(location.hash.slice(1))));
