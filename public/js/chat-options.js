// Switch bar: when-full choice, options menu and MCP menu.
import { t } from './language.js';
import { api } from './api.js';
import { registerEscape } from './commands.js';
import { $, showError, st } from './chat-core.js';
import { newConversationIfNeeded } from './chat-send.js';

export function showSwitches(s) {
  try { st.switches = typeof s === 'string' ? JSON.parse(s || '{}') : (s || {}); } catch { st.switches = {}; }
  for (const k of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-sw]'))) { const on = !!st.switches[k.dataset.sw]; k.classList.toggle('on', on); k.setAttribute('aria-pressed', String(on)); }
  const bv = atFull(); const kn = $('at-full-button');
  if (kn) { kn.textContent = `${t('🤝 When full:')} ${t(AT_FULL[bv])}`; kn.classList.toggle('on', bv !== 'question'); }
  optionsDot();
  showMcp();
}
// Changes a switch of the open chat (made now if there is none yet). The answer is only shown while that chat is
// still open (#595).
export async function setSwitch(change) {
  const id = await newConversationIfNeeded();
  const r = await api('PATCH', `/api/conversations/${id}/switches`, change);
  if (id === st.conversation) showSwitches(r.switches);
}
// What happens when the context is full (handoff, compact, nothing or ask first).
const AT_FULL = { handoff: 'handoff', compact: 'compact', nothing: 'nothing', question: 'ask me' };
// Without a stored choice 'question' applies (as on the server); the old 'handoff' switch still counts for conversations that have it.
const atFull = () => (AT_FULL[st.switches.atFull] ? st.switches.atFull : (st.switches.handoff ? 'handoff' : 'question'));
const AT_FULL_EXPLANATION = { handoff: 'Notice with a button: a handoff to a fresh chat', compact: 'Summarise automatically and continue', nothing: 'Do nothing, just continue', question: 'Notice with buttons: you choose at that moment (default)' };
function atFullMenu() {
  const m = $('at-full-menu'); const kn = $('at-full-button');
  if (!m.classList.contains('hidden')) { m.classList.add('hidden'); kn.setAttribute('aria-expanded', 'false'); return; }
  m.replaceChildren();
  for (const [k, name] of Object.entries(AT_FULL)) {
    const b = document.createElement('button'); b.type = 'button'; b.className = k === atFull() ? 'chosen' : '';
    const a = document.createElement('b'); a.textContent = t(name); const u = document.createElement('small'); u.textContent = t(AT_FULL_EXPLANATION[k]); b.append(a, u);
    b.addEventListener('click', async (e) => {
      e.stopPropagation(); m.classList.add('hidden'); kn.setAttribute('aria-expanded', 'false');
      try { await setSwitch({ atFull: k }); } catch (x) { showError(x); }
    });
    m.append(b);
  }
  m.classList.remove('hidden'); kn.setAttribute('aria-expanded', 'true');
}
$('at-full-button')?.addEventListener('click', (e) => { e.stopPropagation(); atFullMenu(); });
registerEscape('popup', () => !!$('at-full-menu') && !$('at-full-menu').classList.contains('hidden'), () => { $('at-full-menu').classList.add('hidden'); $('at-full-button').setAttribute('aria-expanded', 'false'); $('at-full-button').focus(); });
document.addEventListener('click', () => { $('at-full-menu')?.classList.add('hidden'); $('at-full-button')?.setAttribute('aria-expanded', 'false'); });
// Phone: #choices and the switch bar behind ⚙ next to the input. Closed with a second tap, a tap next to it or Escape;
// a click in the panel (also in the When-full menu) keeps it open. Dot = a choice is not on its default.
function setOptions(open) { $('choices').classList.toggle('open', open); $('options-button').setAttribute('aria-expanded', String(open)); }
export function optionsDot() { $('options-button')?.classList.toggle('dot', atFull() !== 'question' || !!st.switches.workplan || !!st.workplan); }
$('options-button').addEventListener('click', (e) => { e.stopPropagation(); setOptions(!$('choices').classList.contains('open')); });
document.addEventListener('click', (e) => { if ($('choices').classList.contains('open') && !/** @type {Element} */ (e.target).closest?.('#choices')) setOptions(false); });
// Escape layers (commands.js), so the key does nothing else. The When-full menu (registered above) goes first, then the panel around it.
const optionsOpen = () => $('choices').classList.contains('open');
registerEscape('popup', optionsOpen, () => { setOptions(false); $('options-button').focus(); });
// MCP menu per chat next to the send button: a slider per active server (settings). Stored as switch
// mcpOff (what is OFF), so without a choice and for new servers: on. Applies from the next message.
let mcpNames = [];
const mcpOff = () => (Array.isArray(st.switches?.mcpOff) ? st.switches.mcpOff : []);
async function loadMcp() {
  try { const l = await api('GET', '/api/mcp'); mcpNames = (Array.isArray(l) ? l : []).filter((s) => s.on).map((s) => s.name); } catch { /* button stays as it was */ }
  showMcp();
}
function showMcp() {
  const kn = $('mcp-button'); if (!kn) return;
  const on = mcpNames.filter((n) => !mcpOff().includes(n)).length;
  kn.classList.toggle('hidden', !mcpNames.length);
  // The word MCP in its own span, so it can go away on narrow screens (only "🔌 2/3").
  const word = Object.assign(document.createElement('span'), { className: 'mcp-word', textContent: 'MCP ' });
  kn.replaceChildren('🔌 ', word, `${on}/${mcpNames.length}`);
  kn.classList.toggle('off', on === 0); kn.classList.toggle('partly', on > 0 && on < mcpNames.length);
  if ($('mcp-menu').classList.contains('hidden')) return;
  const ss = /** @type {NodeListOf<HTMLInputElement>} */ ($('mcp-menu').querySelectorAll('input.slide')); // update instead of rebuilding: the focus stays
  if (ss.length === mcpNames.length && [...ss].every((s, i) => s.getAttribute('aria-label') === mcpNames[i])) ss.forEach((s, i) => { s.checked = !mcpOff().includes(mcpNames[i]); });
  else fillMcpMenu();
}
function fillMcpMenu() {
  const m = $('mcp-menu'); m.replaceChildren();
  for (const name of mcpNames) {
    const r = document.createElement('label'); r.className = 'mcp-rule';
    const n = document.createElement('span'); n.textContent = name;
    const s = document.createElement('input'); s.type = 'checkbox'; s.className = 'slide'; s.setAttribute('role', 'switch');
    s.checked = !mcpOff().includes(name); s.setAttribute('aria-label', name);
    s.addEventListener('change', async () => {
      // Only this server's change goes to the server, so two quick switches do not undo each other.
      try { await setSwitch({ mcp: { name, on: s.checked } }); } catch (x) { s.checked = !s.checked; showError(x); }
    });
    r.append(n, s); m.append(r);
  }
  const u = document.createElement('small'); u.textContent = t('Applies from the next message'); m.append(u);
}
function setMcpMenu(open) {
  if (open) fillMcpMenu();
  $('mcp-menu').classList.toggle('hidden', !open); $('mcp-button').setAttribute('aria-expanded', String(open));
  if (open) { $('mcp-menu').querySelector('input')?.focus(); loadMcp(); }
}
$('mcp-button').addEventListener('click', (e) => { e.stopPropagation(); setMcpMenu($('mcp-menu').classList.contains('hidden')); });
$('mcp-menu').addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', () => { if (!$('mcp-menu').classList.contains('hidden')) setMcpMenu(false); });
registerEscape('popup', () => !$('mcp-menu').classList.contains('hidden'), () => { setMcpMenu(false); $('mcp-button').focus(); });
loadMcp();
