// Opening a conversation.
import { t } from './language.js';
import { api } from './api.js';
import { $, busy, DEFAULT_LEVEL, PANEL, errorText, showError, st, titleOf, toBelow } from './chat-core.js';
import { followNow, stopFollow } from './chat-follow.js';
import { toast } from './issue.js';
import { delta, dropLive } from './live-answer.js';
import { dropEvents, holdEvents, releaseEvents } from './load-queue.js';
import { keepPlace } from './reading-place.js';
import { showSwitches } from './chat-options.js';
import { accessAfterOpen } from './chat-access.js';
import { forgetFullQuestion, fullQuestionAfterOpen } from './chat-fullq.js';
import { showModel, showRules } from './chat-model.js';
import { showPermission } from './chat-permission.js';
import { addRequest, dropClosed, knownRequests } from './permission-list.js';
import { pairResults, placeMessage } from './chat-place.js';
import { settleTools } from './chat-tools.js';
import { reveal, settleWork } from './chat-work.js';
import { highlightNow } from './chat-output.js';
import { COLLAPSE_KEY } from './collapse-pref.js';
import { showUsage } from './chat-usage.js';
import { logLine, resetLog, showLevel, showQueue, showStatus } from './chat-status.js';
import { showSubHead, showWorkplan } from './chat-workplan.js';
import { showTasks } from './chat-tasks.js';
import { changeOpen, countChanges, loadChanges, showChangeButton } from './chat-changes.js';
import { showSideQuestions } from './chat-side.js';
import { loadList, rename, setTitle } from './chat-list.js';
import { leaveDraft, restoreDraft } from './chat-draft.js';
import { MESSAGE_PAGE } from './shared-values.js';


const FOUND_FLASH_MS = 4000;

// A new chat: everything empty, with the defaults of the settings.
// While a chat loads it does not look like an empty new one (#644). The level follows once it is known.
function showLoading(messages) {
  setTitle(t('Loading...')); showStatus('done', '');
  /** @type {HTMLSelectElement} */ ($('level')).selectedIndex = -1;
  messages.setAttribute('aria-busy', 'true');
  const p = Object.assign(document.createElement('p'), { className: 'empty', textContent: t('Loading...') });
  messages.append(p);
  return p;
}
function showEmptyChat(messages) {
  messages.removeAttribute('aria-busy');
  setTitle(t('New chat')); showSwitches({}); showWorkplan(null); showSubHead(null); showStatus('done', ''); showQueue([]);
  showLevel(st.settings?.default_level || DEFAULT_LEVEL); showRules([]); st.modelinfo = null; showModel(st.settings?.default_model ?? 'auto', '');
  st.tasks = []; st.todos = []; st.contextInfo = null; showTasks(); showSideQuestions(); showPermission();
  showChangeButton(0); $('change-panel').classList.add('hidden');
  resetLog(); st.usage = null; showUsage();
  messages.append(Object.assign(document.createElement('p'), { className: 'empty', textContent: t('How can I help?') }));
  loadList();
}

// The conversation as the server has it: header, panels, messages, status. known = its permission questions this page
// had before it asked the server (permission-list.js).
function showConversation(g, messages, known) {
  setTitle(titleOf(g.conversation.title));
  showLevel(g.conversation.level || DEFAULT_LEVEL); showSwitches(g.conversation.switches); showWorkplan(g.workplan); showSubHead(g.conversation);
  st.modelinfo = { real: g.conversation.model, auto_model: g.conversation.auto_model, auto_effort: g.conversation.auto_effort, auto_reason: g.conversation.auto_reason };
  showModel(g.conversation.model_choice || '', g.conversation.effort || '');
  try { showRules(JSON.parse(g.conversation.rules || '[]')); } catch { showRules([]); }
  st.tasks = g.tasks || []; st.todos = g.todos || []; showTasks(); showSideQuestions();
  if (changeOpen()) loadChanges(); else countChanges();
  try { st.contextInfo = JSON.parse(g.conversation.context_info || 'null'); } catch { st.contextInfo = null; }
  resetLog();
  messages.replaceChildren();
  for (const x of g.messages) { logLine(x); placeMessage(messages, x); }
  st.usage = { tokens: g.conversation.tokens, context: g.conversation.context, cost: g.conversation.cost, threshold: g.conversation.threshold };
  st.lastCall = Math.max(0, ...g.messages.filter((x) => x.role === 'assistant' || x.role === 'action').map((x) => x.time || 0));
  showUsage();
  showStatus(g.status, g.activity, g.activityV, g.turnAge); showQueue(g.queue);
  if (!busy()) { settleTools(messages); settleWork(messages); }
  dropClosed(known, g.permissions.map((a) => a.id));
  for (const a of g.permissions) addRequest(a);
  st.reportDelay = null; // "Report this" was left for another chat: the questions it kept away come back (#331)
  showPermission();
}

// Messages come in pages: the newest MESSAGE_PAGE first, older ones with the button at the top.
const OLDER_PAGES_FOR_JUMP = 20;
function showOlderButton(id, older, firstId) {
  $('messages').querySelector('.older-messages')?.remove();
  st.older = older ? { id, before: firstId } : null;
  if (!older) return;
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'older-messages', textContent: t('Load older messages') });
  b.addEventListener('click', () => { loadOlder(id).catch(showError); });
  $('messages').prepend(b);
}
// One request per page: a second click, or a jump meanwhile, waits for the one that runs (#424).
function loadOlder(id) {
  const o = st.older;
  if (!o || o.id !== id) return Promise.resolve();
  o.loading ??= fetchOlder(id, o).finally(() => { o.loading = null; });
  return o.loading;
}
async function fetchOlder(id, o) {
  const g = await api('GET', `/api/conversations/${id}?limit=${MESSAGE_PAGE}&before=${o.before}`);
  if (id !== st.conversation || st.older !== o) return; // the chat was drawn again in the meantime
  const box = $('messages');
  const from = box.scrollHeight - box.scrollTop; // keep the view where it was while content is added above it
  const part = document.createDocumentFragment();
  for (const x of g.messages) placeMessage(part, x);
  settleTools(part); settleWork(part); // an older page is over, also when it ends halfway a turn
  box.querySelector('.older-messages')?.after(part);
  pairResults(box); // a result of the newer page may belong to a call of this one
  showOlderButton(id, g.older, g.messages[0]?.id ?? o.before);
  box.scrollTop = box.scrollHeight - from;
}

// The chat could not be fetched: say so in the list, with a button to try again (#582).
function showFailed(id, to, messages, e) {
  const p = Object.assign(document.createElement('p'), { className: 'empty open-failed', textContent: `${t('The chat could not be opened.')} ${errorText(e)} ` });
  const again = Object.assign(document.createElement('button'), { type: 'button', className: 'choice', textContent: t('Try again') });
  again.addEventListener('click', () => { open(id, to).catch(showError); });
  p.append(again);
  messages.replaceChildren(p);
  messages.removeAttribute('aria-busy');
  setTitle(titleOf(st.conversations.find((g) => g.id === id)?.title || ''));
  restoreDraft(id);
}

let openSeq = 0; // newest open(); an older call stops after its fetch
// keep = the chat was just made for what is in the composer: text and attachments stay.
export async function open(id, to = null, { keep = false } = {}) {
  const seq = ++openSeq;
  const prev = st.conversation;
  const same = !!id && id === prev; // drawn again: the old messages stay until the new ones are there
  if (id !== prev && !keep) leaveDraft(prev);
  st.conversation = id;
  // The live element of the same chat stays until its messages are replaced: a failed reload must not orphan it (#700).
  if (!same) dropLive();
  forgetFullQuestion(id);
  // Parts that belong to the chat that was open (find bar, running hold, paste notice) close on this one event.
  document.dispatchEvent(new CustomEvent('steward:chat-open', { detail: { id, prev, keep } }));
  history.replaceState(history.state, '', `/${location.search}${id ? `#g=${id}` : ''}`);
  if (PANEL) parent.postMessage({ kind: 'steward-panel', panel: PANEL, conversation: id }, location.origin);
  const messages = $('messages');
  const drawn = same && !!messages.querySelector('.message');
  if (!drawn) messages.replaceChildren();
  if (!id) { dropEvents(); showEmptyChat(messages); restoreDraft(null); return; }
  const known = knownRequests(id);
  const loading = drawn ? null : showLoading(messages);
  holdEvents(id);
  let g;
  try { g = await api('GET', `/api/conversations/${id}?limit=${MESSAGE_PAGE}`); } catch (e) {
    if (id !== st.conversation || seq !== openSeq) return;
    if (drawn) releaseEvents(); else dropEvents();
    if (e.status === 404) {
      toast(t('This chat no longer exists.')); // #644: instead of a silent new chat
      st.conversation = null;
      return open(null);
    }
    if (drawn) showError(e); else showFailed(id, to, messages, e);
    return;
  }
  if (id !== st.conversation || seq !== openSeq) return; // another conversation, or a newer open() of the same one, in the meantime
  loading?.remove(); // only the placeholder
  messages.removeAttribute('aria-busy');
  // Read just before the list is replaced: the reader may have scrolled while the request ran.
  const place = drawn && !to ? keepPlace(messages) : null;
  // The held events are released whatever happens: a panel that cannot be drawn must not stop the chat for good (#841).
  try {
    dropLive(); // the new list brings its own
    showConversation(g, messages, known);
    showOlderButton(id, g.older, g.messages[0]?.id);
    if (g.live) delta(g.live);
  } catch (e) { showError(e); } finally { releaseEvents(g.seq); }
  // A search hit in an older part, or the place the reader was: load older pages until it is there (bounded).
  const wanted = to || place?.id;
  for (let i = 0; wanted && !messages.querySelector(`[data-id="${wanted}"], [data-result-id="${wanted}"]`) && st.older && i < OLDER_PAGES_FOR_JUMP; i++) {
    try { await loadOlder(id); } catch (e) { showError(e); break; } // one failed request, not one per remaining page (#838)
  }
  if (id !== st.conversation || seq !== openSeq) return;
  if (place?.restore()) stopFollow();
  else if (!to || !jumpTo(to)) { toBelow(); followNow(); }
  loadList();
  fullQuestionAfterOpen(g.messages);
  restoreDraft(id);
  accessAfterOpen(g.messages);
}

// After a search result: bring the message into view and let it light up briefly.
export function jumpTo(bid, highlight = true) {
  const el = $('messages').querySelector(`[data-id="${bid}"], [data-result-id="${bid}"]`);
  if (!el) return false;
  stopFollow();
  reveal(el); // a folded turn or long message around it opens
  el.querySelector('details')?.setAttribute('open', '');
  highlightNow(el); // before the marks: highlighting later would wipe them
  if (highlight && st.searchTerm) markSearch(el);
  el.scrollIntoView({ block: 'center' });
  el.classList.add('found');
  setTimeout(() => el.classList.remove('found'), FOUND_FLASH_MS);
  return true;
}
// A search hit can sit in a part that is folded away inside the message: a long user message, the rows of a long diff,
// the lines of a long output (#833). The first two only need unfolding; output is put in full only if asked (showAll).
export function unfoldInside(el) {
  for (const c of el.querySelectorAll('[data-collapsible]')) c.dispatchEvent(new CustomEvent('steward:expand'));
  for (const more of el.querySelectorAll('.diff > .r.more')) more.click();
}
export function showAll(el) {
  const buttons = el.querySelectorAll('.well > .show-all');
  for (const b of buttons) b.click();
  return buttons.length > 0;
}
function markSearch(el) {
  unfoldInside(el); // first: unfolding sets the text again, which would drop marks made before
  mark(el, st.searchTerm);
  if (!el.querySelector('mark') && showAll(el)) mark(el, st.searchTerm);
  for (const m of el.querySelectorAll('mark')) for (let p = m.parentElement; p && p !== el; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
}

// Find in this chat: load older pages until the message is there (no reload of the chat), then jump to it without the
// sidebar-search highlight (the find bar marks its own hits).
const FIND_OLDER_PAGES_MAX = 400;
// wanted() turns false once a newer step overtook this one: then no more pages and no jump (#835).
export async function revealMessage(bid, wanted = () => true) {
  const id = st.conversation;
  for (let i = 0; i < FIND_OLDER_PAGES_MAX && wanted() && id === st.conversation && !$('messages').querySelector(`[data-id="${bid}"], [data-result-id="${bid}"]`) && st.older?.id === id; i++) await loadOlder(id);
  return id === st.conversation && wanted() && jumpTo(bid, false);
}
// Highlight the search words in the found message (only in text nodes; never build HTML from text).
function mark(el, term) {
  const words = String(term || '').normalize('NFKC').match(/[\p{L}\p{N}_./:-]{2,}/gu);
  if (!words) return;
  const r = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})`, 'giu');
  const runner = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('button, mark') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  /** @type {Text[]} */
  const nodes = []; while (runner.nextNode()) nodes.push(/** @type {Text} */ (runner.currentNode));
  for (const n of nodes) {
    const share = n.textContent.split(r);
    if (share.length < 2) continue;
    const frag = document.createDocumentFragment();
    share.forEach((x, i) => { if (!x) return; if (i % 2) { const m = document.createElement('mark'); m.textContent = x; frag.append(m); } else frag.append(document.createTextNode(x)); });
    n.replaceWith(frag);
  }
}

$('new').addEventListener('click', () => { open(null); $('sidebar').classList.remove('open'); $('text').focus(); });
$('title').addEventListener('click', () => st.conversation && rename(st.conversation, st.conversations.find((g) => g.id === st.conversation)?.title || $('title').textContent).catch(showError));

// "Collapse turns" changed in the settings (another document): draw the chat again in the new form.
addEventListener('storage', (e) => { if (e.key === COLLAPSE_KEY && st.conversation) open(st.conversation); });
