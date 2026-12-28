// Message streaming and the live connection.
import { parkWhenHidden } from './stream-park.js';
import { setDot } from './status-dot.js';
import { api, notLoggedIn, ticketUrl, toLogin } from './api.js';
import { watchSilence } from './stream-watch.js';
import { bellFeed, bellLoad } from './bell.js';
import { $, busy, st } from './chat-core.js';
import { kick } from './chat-follow.js';
import { showSwitches } from './chat-options.js';
import { accessQuestionMay } from './chat-access.js';
import { fullQuestionMay } from './chat-fullq.js';
import { showModel, showModelinfo, showRules } from './chat-model.js';
import { showPermission } from './chat-permission.js';
import { addRequest, closeRequest, dropClosed, knownRequests } from './permission-list.js';
import { placeMessage } from './chat-place.js';
import { settleTools } from './chat-tools.js';
import { settleWork } from './chat-work.js';
import { showTurnStats } from './chat-foot.js';
import { showUsage } from './chat-usage.js';
import { logLine, showLevel, showQueue, showStatus } from './chat-status.js';
import { showSubHead, showWorkplan, watch } from './chat-workplan.js';
import { showTasks } from './chat-tasks.js';
import { changesChanged } from './chat-changes.js';
import { noteAction } from './chat-activity.js';
import { sideQuestionInside } from './chat-side.js';
import { showFixedRules } from './chat-layout.js';
import { loadList, reloadListSoon, statusChanged, tasksChanged } from './chat-list.js';
import { ownStatus } from './sidebar-marks.js';
import { open } from './chat-open.js';
import { applySettings } from './chat-language.js';
import { contextCard } from './chat-context.js';
import { delta, dropLive } from './live-answer.js';

export { delta };
import { inOrder } from './load-queue.js';
import { STREAM_RETRY_MS } from './shared-values.js';

const RECONNECT_CHECK_AFTER = 3; // failed reconnects before asking the server whether the login is still valid

function add(b) {
  logLine(b); // Results are also in the chat, but only visible in the extended view
  if ($('messages').querySelector(`[data-id="${b.id}"]`)) return;
  $('messages').querySelector('.empty:not(.open-failed)')?.remove();
  // Place first: the answer takes the place of the live text, then the live element goes (#196).
  placeMessage($('messages'), b);
  if (b.role === 'assistant' && st.live) dropLive();
  kick(); // only while following: a message from elsewhere leaves a reader where they are (own sends follow in sendText, #842)
  if (b.role === 'action' || b.details?.restored) changesChanged();
  if (b.role === 'action') noteAction(b);
  if (b.details?.fullChoice) fullQuestionMay(b);
  // After WERKPLAN-START go straight to the new work plan chat, where the access popup is waiting.
  if (b.details?.accessQuestion && b.details.chat && !b.details.summary) open(b.details.chat);
  else if (b.details?.accessQuestion) accessQuestionMay(b);
}

// ---------- live stream with automatic reconnect ----------
const json = (fn) => (ev) => fn(JSON.parse(ev.data));
// Events about the open conversation keep their order with its history (load-queue.js).
const ordered = (fn) => (ev) => { const d = JSON.parse(ev.data); inOrder(d.conversation, Number(ev.lastEventId), () => fn(d)); };
// Only for events about the open conversation. A live event of a chat that could not be opened shows that the server
// answers again: fetch the chat instead of putting one message where the history belongs (#701).
const RETRY_OPEN_MS = 5000;
let retried = 0;
const forThis = (fn) => ordered((d) => {
  if (d.conversation !== st.conversation) return;
  if (!$('messages').querySelector('.open-failed')) { fn(d); return; }
  if (Date.now() - retried > RETRY_OPEN_MS) { retried = Date.now(); open(st.conversation); }
});
const reloadAll = () => { loadList(); if (st.conversation) open(st.conversation); dropAnswered(); };
// Events were missed (gap in the stream, restart): questions of any chat that are no longer open go away (#420).
async function dropAnswered() {
  const known = knownRequests();
  if (!known.size) return;
  const { items } = await api('GET', '/api/pending').catch(() => ({ items: null }));
  if (!Array.isArray(items)) return;
  dropClosed(known, items.filter((x) => x.kind === 'permission').map((x) => x.id));
  showPermission();
}

function onStatus(d) {
  if (d.conversation === st.conversation) {
    showStatus(d.status, d.activity, d.activityV, d.turnAge); showQueue(d.queue);
    if (!busy() && st.live) dropLive();
    if (!busy()) { settleTools($('messages')); settleWork($('messages')); } // 'waiting' is still the same turn (#423)
  }
  const row = st.conversations?.find((x) => x.id === d.conversation);
  const dot = $('conversations').querySelector(`[data-id="${d.conversation}"] .dot`);
  // The list row knows what the event does not say: what the chat waits for and its background tasks.
  if (dot) setDot(dot, ownStatus({ status: d.status, needs: d.status === 'waiting' ? row?.needs : null, tasks: row?.tasks }), row?.tasks);
  if (statusChanged(d)) reloadListSoon(); // the summary mark of the main chat follows its sub-chats
}

const openTasks = forThis((d) => { st.tasks = d.tasks || []; st.todos = d.todos || []; showTasks(); });
// The list follows the tasks of every chat, the panel only those of the open one.
const onTasks = (ev) => { tasksChanged(JSON.parse(ev.data)); openTasks(ev); };

// Event name → handler of the event.
const STREAM_EVENTS = {
  pending: (ev) => { try { bellFeed(JSON.parse(ev.data).items); } catch { /* ignore */ } },
  'logged-out': toLogin,
  reload: reloadAll,
  conversations: () => loadList(),
  level: forThis((d) => showLevel(d.level)),
  model: forThis((d) => showModel(d.model, d.effort)),
  'model-info': forThis((d) => { st.modelinfo = d; showModelinfo(); }),
  rules: forThis((d) => showRules(d.rules)),
  'conversation-reload': forThis(() => open(st.conversation)), // After rewinding
  switches: forThis((d) => {
    showSwitches(d.switches);
    if (d.switches?.fork && st.subHeadConversation?.id === d.conversation) showSubHead({ ...st.subHeadConversation, switches: d.switches });
  }),
  workplan: ordered((d) => { if (d.conversation === st.conversation) showWorkplan(d.state); reloadListSoon(); }),
  'workplan-item': forThis((d) => { if (st.switches.watch) watch(d.sub); }),
  usage: forThis((d) => { st.usage = d; st.lastCall = Date.now(); showUsage(); }),
  limits: json((d) => { st.limits = d; showUsage(); }),
  'month-cost': json((d) => { st.monthlyCost = d; showUsage(); }),
  message: forThis((d) => add(d.message)),
  'turn-stats': forThis(showTurnStats), // new in the turn footer (#139); an older page just ignores the event
  delta: forThis((d) => delta(d.text)),
  status: ordered(onStatus),
  permission: json((a) => { addRequest(a); showPermission(); reloadListSoon(); }),
  settings: json(applySettings),
  'fixed-rules': json((d) => { if (st.settings) st.settings.fixed_rules = d.rules; showFixedRules(d.rules); }),
  context: forThis((d) => { st.contextInfo = d.info; if (!$('context-card').classList.contains('hidden')) contextCard(); }),
  tasks: onTasks,
  'side-question': json(sideQuestionInside),
  'permission-gone': json((d) => { closeRequest(d.id); showPermission(); reloadListSoon(); }),
};

// Every (re)connect gets a fresh one-time ticket, so the browser's own reconnect (same URL) cannot be used: on an
// error the stream is closed and opened again here, with ?since= for the events missed in between.
let errors = 0;
let lastId = 0;
async function failed() {
  errors += 1;
  $('connection').classList.remove('hidden');
  if (errors >= RECONNECT_CHECK_AFTER) {
    try { await api('GET', '/api/me'); } catch (e) { if (notLoggedIn(e)) { toLogin(); return; } }
  }
  setTimeout(connect, STREAM_RETRY_MS);
}
// One stream per page; a tab that stays hidden gives it up (lib stream-park.js) and catches up with ?since=.
let stream = null, park = null, opening = false;
export async function connect() {
  park ??= parkWhenHidden({ close: () => { stream?.close(); stream = null; }, resume: connect, poll: () => { bellLoad(); reloadListSoon(); } });
  if (stream || opening || park.parked()) return;
  opening = true;
  try { await openStream(); } finally { opening = false; }
}
async function openStream() {
  let url;
  try { url = await ticketUrl('/api/stream'); } catch (e) {
    if (notLoggedIn(e)) { toLogin(); return; }
    failed();
    return;
  }
  if (park.parked()) return; // hidden while the ticket was fetched
  // With ?since= the server sends what was missed (or 'reload' when it no longer has it): the chat stays as it is.
  const resumed = !!lastId;
  const es = new EventSource(resumed ? `${url}&since=${lastId}` : url);
  stream = es;
  es.addEventListener('hello', (ev) => {
    if (!lastId) lastId = Number(ev.lastEventId) || 0;
    bellLoad();
    if (errors) { $('connection').classList.add('hidden'); if (resumed) { loadList(); dropAnswered(); } else reloadAll(); }
    errors = 0;
  });
  const lost = () => { es.close(); stream = null; failed(); };
  es.onerror = lost;
  watchSilence(es, Object.keys(STREAM_EVENTS), lost);
  for (const [name, handler] of Object.entries(STREAM_EVENTS)) {
    es.addEventListener(name, (ev) => { lastId = Number(ev.lastEventId) || lastId; handler(ev); });
  }
}
