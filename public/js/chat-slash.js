// Slash menu: commands and skills of Claude Code, plus Steward's own commands.
import { api } from './api.js';
import { t } from './language.js';
import { $, $field, showError, st } from './chat-core.js';
import { setComposer } from './chat-draft.js';
import { changeLevel } from './chat-status.js';
import { branch, handoff } from './chat-actions.js';
import { doExport, print, showSessions } from './chat-head.js';
import { setTaskPanel } from './chat-tasks.js';
import { sideQuestion } from './chat-side.js';
import { showHelp } from './chat-layout.js';
import { open } from './chat-open.js';
import { contextCard } from './chat-context.js';

const MAX_SUGGESTIONS = 12;

// Steward's own commands (the names are what the user types).
const OWN = [
  { name: 'aside', argument: '<question>', explanation: 'Side question: Claude answers separately, not in the chat and without actions', own: true },
  { name: 'plan', explanation: 'Set this chat to Plan first', own: true },
  { name: 'ask', explanation: 'Set this chat to Strict', own: true },
  { name: 'read', explanation: 'Set this chat to Reading free', own: true },
  { name: 'context', explanation: 'Show the context card', own: true },
  { name: 'tasks', explanation: 'Show the tasks panel', own: true },
  { name: 'archive', explanation: 'Move this chat to the archive', own: true },
  { name: 'shortcuts', explanation: 'Keyboard shortcuts overview', own: true },
  { name: 'fork', explanation: 'Fork this chat into a new chat', own: true },
  { name: 'handoff', explanation: 'Hand this chat over to a new chat (handoff)', own: true },
  { name: 'export', explanation: 'Download this chat as Markdown', own: true },
  { name: 'pdf', explanation: 'Print this chat or save it as PDF', own: true },
  { name: 'sessions', explanation: 'Open terminal sessions in Steward', own: true },
];
// Other names that still work but are not offered in the menu: /btw is the short form of /aside, the rest are the
// former names (typed from memory).
const ALIASES = { btw: 'aside', archiveer: 'archive', sneltoetsen: 'shortcuts', vertak: 'fork', sessies: 'sessions' };
const OWN_COMMAND = new RegExp(`^/(${[...OWN.map((c) => c.name), ...Object.keys(ALIASES)].join('|')})(?:\\s+([\\s\\S]*))?$`);
const OWN_ACTIONS = {
  aside: (rest) => { if (rest.trim()) return sideQuestion(rest.trim()); setComposer('/aside ', { before: true }); return false; },
  plan: () => changeLevel('plan'),
  ask: () => changeLevel('ask'),
  read: () => changeLevel('read'),
  context: () => contextCard(),
  tasks: () => setTaskPanel(true),
  archive: () => { if (st.conversation) api('PATCH', `/api/conversations/${st.conversation}`, { archived: true }).then(() => open(null)).catch(showError); },
  shortcuts: () => showHelp(),
  fork: () => branch(null),
  handoff: () => handoff(),
  export: () => doExport(),
  pdf: () => print(),
  sessions: () => showSessions(),
};
let slashChoice = 0, slashList = [], slashQuery = null;
export async function loadCommands() { try { st.commands = await api('GET', '/api/commands'); } catch { /* again later */ } }
export function showSlash() {
  const v = $field('text').value;
  const m = v.match(/^\/([\w:.-]*)$/);
  if (!m) { hideSlash(); return; }
  if (!st.commands.length) loadCommands();
  const q = m[1].toLowerCase();
  // Another search text (or the menu opened again) starts at the top: an old choice must not be what Enter runs (#434).
  if (q !== slashQuery) { slashChoice = 0; slashQuery = q; }
  const all = [...OWN, ...st.commands.filter((c) => !OWN.some((e) => e.name === c.name))];
  slashList = all.filter((c) => c.name.toLowerCase().includes(q)).sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q))).slice(0, MAX_SUGGESTIONS);
  slashChoice = Math.min(slashChoice, Math.max(0, slashList.length - 1));
  const el = $('slash'); el.replaceChildren();
  el.classList.toggle('hidden', !slashList.length);
  slashList.forEach((c, i) => {
    const r = document.createElement('button'); r.type = 'button'; r.className = 'slash-item' + (i === slashChoice ? ' chosen' : ''); r.setAttribute('role', 'option');
    const n = document.createElement('span'); n.className = 'name'; n.textContent = `/${c.name}${c.argument ? ' ' + c.argument : ''}`;
    const u = document.createElement('span'); u.className = 'explanation'; u.textContent = c.own ? `${t(c.explanation)} · Steward` : c.explanation;
    r.append(n, u);
    r.addEventListener('mousedown', (e) => { e.preventDefault(); chooseSlash(i); });
    el.append(r);
  });
}
function chooseSlash(i) {
  const c = slashList[i]; if (!c) return;
  hideSlash();
  if (c.own && !c.argument) { $field('text').value = ''; $('text').dispatchEvent(new Event('input')); ownCommand(c.name); return; }
  $field('text').value = `/${c.name} `; $('text').dispatchEvent(new Event('input')); $('text').focus(); // the draft too (#844)
}
// Arrow keys, Enter and Tab in the open menu; true = the key was used.
export function slashKey(e) {
  if (!slashList.length || $('slash').classList.contains('hidden')) return false;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); slashChoice = (slashChoice + (e.key === 'ArrowDown' ? 1 : -1) + slashList.length) % slashList.length; showSlash(); return true; }
  if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); chooseSlash(slashChoice); return true; }
  return false;
}
export function hideSlash() { $('slash').classList.add('hidden'); slashList = []; slashQuery = null; }
// Own command in the text: [name, rest] with an alias resolved to its command, or null.
export function matchOwnCommand(text) { const m = OWN_COMMAND.exec(text); return m ? [ALIASES[m[1]] ?? m[1], m[2] || ''] : null; }
export function ownCommand(name, rest = '') { return OWN_ACTIONS[name]?.(rest); }
