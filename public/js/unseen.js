// Unseen markers in the chat list (#88): a chat with news you have not seen gets a bold title and a dot, a work plan
// chat the number of its unseen sub-chats. The chat on screen is marked seen (when the page is visible), which also
// closes its "done" notification on your devices (#86). The list is redrawn by chat-list.js; this only decorates it.
import { api } from './api.js';
import { $, st } from './chat-core.js';
import { setBadgeCount } from './app-badge.js';
import { closeShownNotifications } from './presence.js';

const REFRESH_DELAY_MS = 300;
const MARK_AGAIN_MS = 5000;
let timer = null;
/** @type {{ unseen: string[], subs: Record<string, number> }} */
let last = { unseen: [], subs: {} };
let marked = { id: null, at: 0 };
let known = false; // no marks to put back (or a badge to clear) before the first answer

function decorate() {
  const nav = $('conversations');
  if (!nav) return;
  const unseen = new Set(last.unseen.filter((id) => id !== st.conversation));
  for (const row of /** @type {NodeListOf<HTMLElement>} */ (nav.querySelectorAll('.conversation[data-id]'))) {
    const id = row.dataset.id;
    row.classList.toggle('unseen', unseen.has(id));
    const subs = last.subs[id] || 0;
    // attr() in .name::after reads the .name element itself, so the count goes through a custom property the child inherits
    if (subs) { row.dataset.unseenSubs = String(subs); row.style.setProperty('--unseen-subs', `"${subs}"`); } else { delete row.dataset.unseenSubs; row.style.removeProperty('--unseen-subs'); }
  }
  setBadgeCount('unseen', unseen.size);
}

async function markShown(force = false) {
  const id = st.conversation;
  if (!id || document.hidden) return;
  if (!force && marked.id === id && Date.now() - marked.at < MARK_AGAIN_MS) return;
  marked = { id, at: Date.now() };
  closeShownNotifications(id);
  await api('POST', `/api/conversations/${encodeURIComponent(id)}/seen`, {}).catch(() => {});
}

async function refresh() {
  timer = null;
  const shownBefore = marked.id;
  if (st.conversation && (st.conversation !== shownBefore || last.unseen.includes(st.conversation))) await markShown(st.conversation !== shownBefore);
  // A reply without the lists (a proxy error page, a stub) must not break the page: keep the shape.
  try { const r = await api('GET', '/api/chat-seen'); last = { unseen: Array.isArray(r?.unseen) ? r.unseen : [], subs: r?.subs && typeof r.subs === 'object' ? r.subs : {} }; known = true; } catch { return; }
  if (st.conversation && last.unseen.includes(st.conversation) && !document.hidden) await markShown(true);
  decorate();
}
const later = () => { if (!timer) timer = setTimeout(refresh, REFRESH_DELAY_MS); };

const nav = $('conversations');
// A redrawn list has no marks yet: put the known ones back before the browser paints, then ask for the current state.
if (nav) new MutationObserver(() => { if (known) decorate(); later(); }).observe(nav, { childList: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { marked.at = 0; later(); } });
later();
