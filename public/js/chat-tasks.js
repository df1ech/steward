// Task panel and views.
import { t } from './language.js';
import { $, $field, duration, k, realClick, showError, st } from './chat-core.js';
import { api } from './api.js';
import { renderAllTeams } from './chat-team.js';
import { ring } from './util.js';

// View: compact (conversation only), normal, extended (also thinking and output). The values are stored in localStorage.
const VIEWS = ['concise', 'normal', 'extended'];
const OLD_VIEW = { beknopt: 'concise', normaal: 'normal', uitgebreid: 'extended' }; // preference saved before the rename
const REFRESH_MS = 1000;
function setView(w) {
  if (!VIEWS.includes(w)) w = 'normal';
  st.view = w; $field('view').value = w;
  const b = $('messages'); for (const x of VIEWS) b.classList.toggle(`view-${x}`, x === w);
  try { localStorage.setItem('steward-view', w); } catch { /* no storage */ }
}
$('view').addEventListener('change', () => setView($field('view').value));
try { setView(localStorage.getItem('steward-view') || OLD_VIEW[localStorage.getItem('steward-weergave')] || 'normal'); } catch { setView('normal'); }
export const nextView = () => setView(VIEWS[(VIEWS.indexOf(st.view) + 1) % VIEWS.length]);
const taskIcon = (status) => (status === 'busy' ? '⏳' : status === 'done' ? '✓' : '■');
function appendTodos(el) {
  el.append(Object.assign(document.createElement('h3'), { textContent: t('Claude\'s to-do list') }));
  const ul = document.createElement('ul'); ul.className = 'todos';
  for (const x of st.todos) {
    const li = document.createElement('li'); li.className = x.status;
    li.textContent = `${x.status === 'completed' ? '☑' : x.status === 'in_progress' ? '◐' : '☐'} ${x.status === 'in_progress' && x.activeForm ? x.activeForm : x.content}`;
    ul.append(li);
  }
  el.append(ul);
}
function taskInfo(x) {
  return [t(x.status), duration((x.end || Date.now()) - x.start), x.tokens ? t('{n} tokens', { n: k(x.tokens) }) : '', x.actions ? t('{n} actions', { n: x.actions }) : '', x.lastTool || ''].filter(Boolean).join(' · ');
}
function appendTask(el, x) {
  const r = document.createElement('div'); r.setAttribute('data-task', x.id); r.className = `task ${x.status === 'busy' ? 'busy' : x.status === 'done' ? 'done' : 'other'}`;
  const head = document.createElement('div'); head.className = 'task-head';
  const kind = x.kind === 'local_bash' ? t('command') : x.agent || (x.kind === 'local_agent' ? t('subagent') : x.kind || t('task'));
  head.textContent = `${taskIcon(x.status)} ${x.caption || x.id} · ${kind}`;
  const info = document.createElement('div'); info.className = 'sub';
  info.textContent = taskInfo(x);
  r.append(head, info);
  if (x.status === 'busy') { // stops this one task via the CLI's control protocol; the turn carries on
    const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'copy task-stop'; stop.textContent = '✕'; stop.title = t('Stop this task'); stop.setAttribute('aria-label', t('Stop this task'));
    stop.addEventListener('click', (e) => { if (!realClick(e)) return e.preventDefault(); stop.disabled = true; api('POST', `/api/conversations/${st.conversation}/tasks/${encodeURIComponent(x.id)}/stop`).catch((err) => { stop.disabled = false; showError(err); }); });
    head.append(' ', stop);
  }
  if (x.summary) { const s = document.createElement('div'); s.className = 'task-text'; s.textContent = x.summary; r.append(s); }
  el.append(r);
}
export function showTasks() {
  const running = st.tasks.filter((x) => x.status === 'busy').length;
  const open = st.todos.filter((x) => x.status !== 'completed').length;
  const buttonEl = $('tasks-button');
  const empty = !st.tasks.length && !st.todos.length;
  buttonEl.classList.toggle('hidden', empty);
  buttonEl.classList.toggle('active', running > 0);
  const label = empty ? '' : running ? t('Tasks: {n} running', { n: running }) : t('Tasks {a}/{b}', { a: st.todos.length - open, b: st.todos.length });
  if (changed(buttonEl, [label, open, st.todos.length])) buttonEl.replaceChildren(...(st.todos.length ? [ring(st.todos.length - open, st.todos.length), ' '] : []), label); // the ring shows the to-do list; a click opens the panel
  showPanel(empty);
  renderAllTeams(); // the subagent blocks in the turns show the same data
}
// An element is only rebuilt when what it shows changes: a tap that falls across a rebuild does nothing (#851).
const built = new WeakMap();
function changed(el, what) {
  const key = JSON.stringify([what, t('Tasks')]);
  if (built.get(el) === key && el.firstChild) return false;
  built.set(el, key);
  return true;
}
function showPanel(empty) {
  const el = $('tasks-content');
  if (!el.querySelector('.todo-part')) el.replaceChildren(...['todo-part', 'task-part'].map((c) => Object.assign(document.createElement('div'), { className: c })));
  const [todos, tasks] = /** @type {HTMLElement[]} */ ([...el.children]);
  if (changed(todos, [st.todos, empty])) {
    todos.replaceChildren();
    if (st.todos.length) appendTodos(todos);
    if (empty) todos.append(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('No tasks in this chat.') }));
  }
  if (changed(tasks, [st.conversation, st.tasks.map((x) => [x.id, x.status, x.kind, x.agent, x.caption, x.summary])])) {
    tasks.replaceChildren();
    if (st.tasks.length) {
      tasks.append(Object.assign(document.createElement('h3'), { textContent: t('Subagents and background commands') }));
      for (const x of [...st.tasks].reverse()) appendTask(tasks, x);
    }
    return;
  }
  // The same tasks: only the line with time, tokens and actions moves on.
  const rows = new Map([...tasks.querySelectorAll('[data-task]')].map((r) => [r.getAttribute('data-task'), r]));
  for (const x of st.tasks) { const info = rows.get(String(x.id))?.querySelector('.sub'); if (info) info.textContent = taskInfo(x); }
}
export const setTaskPanel = (open) => { $('task-panel').classList.toggle('hidden', !open); if (open) $('change-panel').classList.add('hidden'); }; // Never over the change panel
$('tasks-button').addEventListener('click', () => setTaskPanel($('task-panel').classList.contains('hidden')));
$('tasks-closed').addEventListener('click', () => setTaskPanel(false));
setInterval(() => { if (st.tasks.some((x) => x.status === 'busy') && !$('task-panel').classList.contains('hidden')) showTasks(); }, REFRESH_MS);
// A row of a subagent block in a turn (chat-team.js) was clicked: the panel opens at that task.
document.addEventListener('steward:open-task', (e) => {
  setTaskPanel(true);
  const row = [...$('tasks-content').querySelectorAll('[data-task]')].find((x) => x.getAttribute('data-task') === /** @type {CustomEvent} */ (e).detail);
  row?.scrollIntoView({ block: 'center' });
  row?.classList.add('found');
  setTimeout(() => row?.classList.remove('found'), 2000);
});
