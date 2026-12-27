// The Help page: the chapter is already in the page (lib/help.js); this adds the search through the whole manual, the
// contents button of a phone and the usual menu, language and Back. The figures open in the lightbox.
import { api, notLoggedIn } from './api.js';
import { language, t, translatePage, applySiteLanguage } from './language.js';
import { linkNavigation } from './back.js';
import { registerEscape } from './commands.js';
import { rankSections, snippetParts } from './help-search.js';
import { linkMenu } from './menu.js';
import './lightbox.js';
import { $, $field, latest, makeEl } from './util.js';

const HITS_SHOWN = 30;
const turn = latest();
/** @type {Promise<any> | null} */
let index = null; // fetched on the first use of the search field

function loadIndex() {
  index ??= api('GET', '/help/search.json').catch((e) => { index = null; throw e; }); // a failed one is tried again
  return index;
}
function marked(parts) {
  const line = makeEl('span', 'explanation');
  for (const p of parts) line.append(p.hit ? makeEl('mark', '', p.text) : p.text);
  return line;
}
function hitItem(hit, words) {
  const { chapter } = hit, a = makeEl('a');
  a.href = `/help/${chapter.slug}${hit.id ? `#${hit.id}` : ''}`;
  a.append(makeEl('span', 'name', hit.above ? `${hit.above} › ${hit.title}` : hit.title), makeEl('span', 'explanation', `${chapter.n}. ${chapter.title}`), marked(snippetParts(hit.text, words)));
  const li = makeEl('li'); li.append(a);
  return li;
}
const showResults = (on) => $('help-results').classList.toggle('hidden', !on);
const resultsOpen = () => !$('help-results').classList.contains('hidden');

async function search() {
  const current = turn(), query = $field('help-query').value.trim();
  if (!query) { showResults(false); return; }
  let data;
  try { data = await loadIndex(); } catch (e) {
    if (notLoggedIn(e)) { location.href = '/login'; return; }
    if (current()) { $('help-hits').replaceChildren(); $('help-count').textContent = e.message; showResults(true); }
    return;
  }
  if (!current()) return;
  const { words, hits } = rankSections(data, query);
  $('help-hits').replaceChildren(...hits.slice(0, HITS_SHOWN).map((h) => hitItem(h, words)));
  $('help-count').textContent = !hits.length ? t('Nothing found.') : hits.length > HITS_SHOWN ? t('{n} sections, the best {m} are shown', { n: hits.length, m: HITS_SHOWN }) : t('{n} sections', { n: hits.length });
  showResults(true);
}

const showContents = (on) => { $('help-contents').classList.toggle('open', on); $('help-contents-button').setAttribute('aria-expanded', String(on)); };
const contentsOpen = () => $('help-contents').classList.contains('open');
const translate = () => $('help-english').classList.toggle('hidden', language() !== 'nl');

$('help-query').addEventListener('input', search);
$('help-query').addEventListener('focus', () => { loadIndex().catch(() => { /* the search itself reports it */ }); if ($field('help-query').value.trim()) search(); });
$('help-search').addEventListener('submit', async (e) => {
  e.preventDefault();
  await search();
  /** @type {HTMLElement | null} */ ($('help-hits').querySelector('a'))?.click();
});
$('help-contents-button').addEventListener('click', () => { showResults(false); showContents(!contentsOpen()); });
document.addEventListener('click', (e) => {
  const target = /** @type {Element} */ (e.target);
  if (target.closest('#help-hits a') || !target.closest('#help-search')) showResults(false);
  if (target.closest('#help-contents a')) showContents(false); // a section of this chapter: the page stays
});
registerEscape('popup', () => resultsOpen() || contentsOpen(), () => { if (resultsOpen()) showResults(false); else showContents(false); });

translatePage();
translate();
linkNavigation();
linkMenu();
const here = $('help-contents').querySelector('[aria-current]');
if (here) $('help-contents').scrollTop = /** @type {HTMLElement} */ (here).offsetTop - $('help-contents').offsetTop - 60;
api('GET', '/api/settings').then((i) => { applySiteLanguage(i); translate(); }).catch(() => { /* the language of this browser stays */ });
