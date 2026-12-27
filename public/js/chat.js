// Chat page of steward: entry point. Wires the modules and starts the page.
import { translatePage } from './language.js';
import { remember } from './back.js';
import { linkMenu } from './menu.js';
import { bindChatBell } from './bell.js';
import { api } from './api.js';
import { $, PANEL, act, st } from './chat-core.js';
import { handoffText } from './chat-actions.js';
import { showUsage } from './chat-usage.js';
import { open } from './chat-open.js';
import { applySettings } from './chat-language.js';
import { connect } from './chat-stream.js';
import { loadCommands } from './chat-slash.js';
import { notificationChat } from './chat-alert.js';
import './chat-send.js';
import './chat-composer.js';
import './chat-draft.js';
import './chat-later.js';
import './chat-viewer.js';
import './repo-view.js';
import './chat-markdown.js';
import './chat-diff.js';
import './chat-attachments.js';
import './gestures.js';
import './lightbox.js';
import './chat-options.js';
import './chat-access.js';
import { aimHelpMark } from './help-links.js';
import './chat-fullq.js';
import './chat-model.js';
import './chat-permission.js';
import './chat-head.js';
import './chat-messages.js';
import './chat-status.js';
import './chat-workplan.js';
import './chat-tasks.js';
import './chat-changes.js';
import './chat-side.js';
import './chat-layout.js';
import './chat-list.js';
import './chat-search.js';
import './chat-find.js';
import './chat-keys.js';
import './unseen.js'; // #88 unseen markers in the list
import './chat-outline.js';
import './chat-tags.js';
import './chat-jump.js';
import './chat-resend.js';
import './chat-wake.js';
import './chat-profiles.js'; // #125 chat profiles

// Late-bound actions: lower modules call these through act, so imports stay one-directional.
act.open = open;


translatePage();
for (const mark of document.querySelectorAll('.help-mark')) aimHelpMark(mark);
if (PANEL) {
  // In a panel: links in the menu open in the whole window, not in the panel; the active panel gets an accent line.
  document.body.classList.add('in-panel', `panel-${PANEL}`);
  for (const a of /** @type {NodeListOf<HTMLAnchorElement>} */ (document.querySelectorAll('#menu-list a:not([target])'))) a.target = '_top';
  addEventListener('focus', () => document.body.classList.add('panel-active'));
  addEventListener('blur', () => document.body.classList.remove('panel-active'));
} else remember();
linkMenu({ stream: false }); // This page has its own event stream; the bell gets 'pending' from it
if (!PANEL) bindChatBell($('chat-bell-host'), () => st.conversation);
api('GET', '/api/usage').then((u) => { st.cfg = { ...u, ...(st.cfg || {}) }; st.limits = u.limits; st.monthlyCost = u.monthlyCost; showUsage(); }).catch(() => {});
const start = location.hash.match(/g=([\w-]+)/)?.[1] || null;
api('GET', '/api/settings').then(applySettings).catch(() => {})
  .finally(() => open(start).catch(() => open(null)).then(notificationChat).then(() => handoffText()).catch(() => {}));
connect();
loadCommands();
// Tapping a notification opens /#g=<gesprek> in a window that was already open: then only switch the conversation.
addEventListener('hashchange', () => { const g = location.hash.match(/g=([\w-]+)/)?.[1]; if (g && g !== st.conversation) open(g).then(() => handoffText()); });
