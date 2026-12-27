// Tasks and task list (TodoWrite) of the running turn.
import { db } from '../db.js';
import { tk as tt } from '../text.js';
import { emit } from './events.js';
import { keepV } from './messages.js';
import { isClosing, state } from './state.js';
import { parseOr } from '../util.js';

// What the running turn is doing besides talking: helper agents and background commands (tasks) and the task list (todos).
export function tasksOf(id) {
  const s = state(id);
  const todos = parseOr(db.prepare('SELECT todos FROM conversations WHERE id = ?').get(id)?.todos, []); // unreadable todos count as none
  return { tasks: [...(s.tasks?.values() || [])], todos };
}
export function sendTasks(id) {
  const now = tasksOf(id);
  // While Steward stops the count stays: the next start tells the chat what it lost.
  if (!isClosing()) db.prepare('UPDATE conversations SET bg_tasks = ? WHERE id = ?').run(now.tasks.filter((t) => t.status === 'busy').length, id);
  emit('tasks', { conversation: id, ...now });
}
// At the start, before any turn: the tasks that ran when Steward stopped are gone with their processes.
export function reportLostTasks() {
  for (const { id } of db.prepare('SELECT id FROM conversations WHERE bg_tasks > 0').all()) {
    keepV(id, 'system', tt('The background task ended with the restart of Steward.'));
    db.prepare('UPDATE conversations SET bg_tasks = 0 WHERE id = ?').run(id);
  }
}
const MAX_TODOS = 100;

// Create or update one task of the running turn; fields that are undefined leave the old value alone.
export function trackTask(id, taskId, fields) {
  const tasks = state(id).tasks;
  const old = tasks.get(taskId) || { id: taskId, start: Date.now(), status: 'busy' };
  tasks.set(taskId, { ...old, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) });
  sendTasks(id);
}

export function setTodos(id, todos) {
  db.prepare('UPDATE conversations SET todos = ? WHERE id = ?').run(JSON.stringify(todos.slice(-MAX_TODOS)), id);
  sendTasks(id);
}
// Convert the task list of newer Claude Code versions (TaskCreate/TaskUpdate/TaskList) to the same shape as TodoWrite:
// { id, content, activeForm, status }. The id only comes in the result (structured, or else "#3" in the text).
export function updateTodosFromTool(id, { tool, input }, result, text) {
  const r = result && typeof result === 'object' ? result : {};
  let todos = tasksOf(id).todos;
  if (tool === 'TaskCreate') {
    const taskId = String(r.task?.id ?? (text.match(/#(\d+)/) || text.match(/\b(\d+)\b/) || [])[1] ?? '');
    if (!taskId) return;
    todos = todos.filter((x) => String(x.id) !== taskId);
    todos.push({ id: taskId, content: r.task?.subject || input.subject || '', activeForm: input.activeForm || '', status: 'pending' });
  } else if (tool === 'TaskUpdate') {
    const taskId = String(input.taskId ?? r.taskId ?? '');
    if (input.status === 'deleted') todos = todos.filter((x) => String(x.id) !== taskId);
    else todos = todos.map((x) => (String(x.id) !== taskId ? x : { ...x, ...(input.subject ? { content: input.subject } : {}), ...(input.activeForm ? { activeForm: input.activeForm } : {}), ...(input.status ? { status: input.status } : {}) }));
  } else if (tool === 'TaskList' && Array.isArray(r.tasks)) {
    const old = new Map(todos.map((x) => [String(x.id), x]));
    todos = r.tasks.map((x) => ({ id: String(x.id), content: x.subject, activeForm: old.get(String(x.id))?.activeForm || '', status: x.status }));
  } else return;
  setTodos(id, todos);
}
