// Interface language and settings applied to the page.
import { setSite } from './site.js';
import { applySiteLanguage, chooseLanguage } from './language.js';
import { api } from './api.js';
import { $, $field, showError, st } from './chat-core.js';
import { showModel, showModelinfo } from './chat-model.js';
import { showUsage } from './chat-usage.js';
import { setLog, showLevel, showStatus } from './chat-status.js';
import { showFixedRules } from './chat-layout.js';
import { loadList } from './chat-list.js';
import { MIN_QUERY, search } from './chat-search.js';
import { open } from './chat-open.js';

export function applySettings(i) {
  setSite(i.site);
  const previous = st.settings;
  i.role ??= previous?.role; // the event that announces a change goes to everyone and carries no role
  st.settings = i;
  document.body.classList.toggle('no-free', i.everything_free === false); // hides the buttons for Everything free (style.css)
  st.cfg = { ...(st.cfg || {}), compact_threshold: i.compact_threshold };
  if (!st.conversation && previous?.default_level !== i.default_level) showLevel(i.default_level);
  if (!st.conversation && previous?.default_model !== i.default_model) showModel(i.default_model ?? 'auto', st.effort || '');
  showFixedRules(i.fixed_rules);
  if (applySiteLanguage(i)) redrawLanguage(); else showUsage();
}
function redrawLanguage() {
  showUsage(); showStatus(st.status, st.activity, st.activityV); showModelinfo();
  setLog(!$('log').classList.contains('collapsed'));
  loadList(); if (st.searchTerm.length >= MIN_QUERY) search();
  open(st.conversation).catch(() => {}); // rebuild messages with the buttons in the new language
}
$('language-choice').addEventListener('change', async () => {
  const fresh = $field('language-choice').value;
  if (chooseLanguage(fresh)) redrawLanguage();
  if (document.body.dataset.role === 'user') return; // a user has no settings: the language stays local (the server refuses the PATCH)
  await api('PATCH', '/api/settings', { language: fresh }).catch(showError);
});
