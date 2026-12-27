// The subagents of a turn as one block in the turn (#141): "2 working · 1 done", a row per subagent with its last tool
// and a ticking timer. Fed from st.tasks (the same data as the tasks panel); a click opens the panel at that task.
import { t } from './language.js';
import { duration, k, st } from './chat-core.js';

const AGENT_TOOLS = ['Agent', 'Task'];
const SLACK_MS = 5000;
const GLYPH = { busy: '⟳', done: '✓' };

export const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, ...(text === undefined ? {} : { textContent: text }) });

const hasAgentCall = (section) => [...section.querySelectorAll('.work-body .message.action')].some((a) => AGENT_TOOLS.includes(a.dataset.tool));
const spans = (section, x) => x.start >= Number(section.dataset.t0) - SLACK_MS && x.start <= (section.dataset.live ? Infinity : Number(section.dataset.t1 || 0) + SLACK_MS);

// Tasks that belong to a work block: started inside its time span (a block of an older turn has none: tasks are per turn).
// A task is shown once: in the first block of the chat that has an Agent call and whose span holds its start (#165).
const tasksOf = (section) => {
  const blocks = [...(section.parentElement?.querySelectorAll(':scope > .work') || [section])].filter(hasAgentCall);
  return (st.tasks || []).filter((x) => x.kind !== 'local_bash' && spans(section, x) && blocks.find((b) => spans(b, x)) === section);
};

function countsText(tasks) {
  const n = (f) => tasks.filter(f).length;
  const busy = n((x) => x.status === 'busy'), done = n((x) => x.status === 'done'), other = tasks.length - busy - done;
  return [busy && t('{n} working', { n: busy }), done && t('{n} done', { n: done }), other && t('{n} stopped', { n: other })].filter(Boolean).join(' · ');
}

function row(x) {
  const b = make('button', `team-row ${x.status === 'busy' ? 'busy' : x.status === 'done' ? 'done' : 'other'}`);
  b.type = 'button'; b.dataset.task = x.id;
  const kind = x.agent || (x.kind === 'local_agent' ? t('subagent') : x.kind || t('task'));
  const info = [x.lastTool, x.actions ? t('{n} actions', { n: x.actions }) : '', x.tokens ? t('{n} tokens', { n: k(x.tokens) }) : ''].filter(Boolean).join(' · ');
  b.append(make('span', 'team-glyph', GLYPH[x.status] || '■'), make('span', 'team-name', `${x.caption || x.id} · ${kind}`), make('span', 'team-info', info),
    make('span', 'team-time', duration((x.end || Date.now()) - x.start)));
  b.addEventListener('click', () => document.dispatchEvent(new CustomEvent('steward:open-task', { detail: x.id })));
  return b;
}

// Creates, updates or removes the block of one work section. Called on every task event and by the 1 s ticker.
export function renderTeams(section) {
  const body = section.querySelector('.work-body');
  const anchor = body && [...body.querySelectorAll('.message.action')].find((a) => AGENT_TOOLS.includes(a.dataset.tool));
  const tasks = anchor ? tasksOf(section) : [];
  let team = section.querySelector('.team');
  if (!tasks.length) { team?.remove(); return; }
  if (!team) {
    team = make('details', 'team'); team.open = true;
    team.append(make('summary', 'team-head'), make('div', 'team-rows'));
  }
  if (team.previousElementSibling !== anchor) anchor.after(team);
  team.querySelector('.team-head').textContent = `🤖 ${countsText(tasks)}`;
  team.querySelector('.team-rows').replaceChildren(...tasks.map(row));
}

// The tasks event or a reload changed st.tasks: every block follows.
export function renderAllTeams() {
  for (const s of document.querySelectorAll('#messages .work')) renderTeams(s);
}
