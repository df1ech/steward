// Forgejo issues panel (#116): list the issues of the configured repositories, read one, start a chat from it, and
// (admin) comment and close. Issue text is untrusted: it is only ever put in the page as text (textContent), never as HTML.
// The chat starts with a quoted draft in the input box; the user reads it and sends it.
import { api } from './api.js';
import { t } from './language.js';
import { node } from './make-node.js';
import { registerEscape } from './commands.js';
import { latest } from './util.js';

let dialog = null;
const turn = latest(); // the search, filter or page asked for last
const viewing = latest(); // the issue asked for last; a new list ends it too (#712)
const isAdmin = () => document.body.dataset.role === 'admin';
const errorOf = (e) => e?.data?.error || e?.message || String(e);

// The menu item next to "Report bug"; only when Forgejo is set up (cfg from /api/issues/config).
export function addIssuesButton(menu, anchor, cfg) {
  if (!cfg?.enabled || menu.querySelector('.menu-forgejo-issues')) return;
  const b = node('button', { type: 'button', className: 'menu-issue menu-forgejo-issues', textContent: t('📋 Forgejo issues') });
  b.addEventListener('click', () => { menu.classList.add('hidden'); openIssues(cfg); });
  menu.insertBefore(b, anchor);
}

function build(cfg) {
  const repo = node('select', { id: 'fi-repo', ariaLabel: t('Repository') }, ...cfg.repos.map((r) => node('option', { value: r, textContent: r })));
  repo.value = cfg.defaultRepo || cfg.repos[0] || '';
  const state = node('select', { id: 'fi-state', ariaLabel: t('State') },
    node('option', { value: 'open', textContent: t('Open') }), node('option', { value: 'closed', textContent: t('Closed') }), node('option', { value: 'all', textContent: t('All') }));
  state.value = 'open';
  const search = node('input', { id: 'fi-search', type: 'search', placeholder: t('Search'), maxLength: 100 });
  const list = node('ul', { id: 'fi-list', className: 'fi-list' });
  const detail = node('div', { id: 'fi-detail', className: 'fi-detail hidden' });
  const status = node('p', { id: 'fi-status', className: 'issue-status', role: 'status' });
  const close = node('button', { type: 'button', id: 'fi-close', textContent: t('Close') });
  const box = node('div', { id: 'fi-dialog', className: 'issue-dialog', role: 'dialog', ariaModal: 'true', ariaLabelledby: 'fi-heading' },
    node('div', { className: 'issue-card' },
      node('h2', { id: 'fi-heading', textContent: t('Forgejo issues') }),
      node('div', { className: 'issue-row' }, repo, state, search), status, list, detail,
      node('div', { className: 'issue-row' }, close)));
  document.body.append(box);
  const d = { box, repo, state, search, list, detail, status, close };
  close.addEventListener('click', () => box.classList.add('hidden'));
  registerEscape('dialogs', () => !box.classList.contains('hidden'), () => box.classList.add('hidden'));
  repo.addEventListener('change', () => load(d));
  state.addEventListener('change', () => load(d));
  let timer = null;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(d), 400); });
  return d;
}

const query = (d, extra = {}) => new URLSearchParams({ repo: d.repo.value, ...extra }).toString();

function item(d, i) {
  const open = node('button', { type: 'button', className: 'fi-item' },
    node('span', { className: 'fi-number', textContent: `#${i.number}` }), ' ', node('span', { textContent: i.title }),
    ...i.labels.map((l) => node('span', { className: 'fi-label', textContent: l })),
    i.state === 'closed' ? node('span', { className: 'fi-label', textContent: t('closed') }) : '');
  open.addEventListener('click', () => show(d, i.number));
  return node('li', { id: `fi-item-${i.number}` }, open);
}

async function load(d, page = 1) {
  const current = turn();
  viewing();
  d.detail.classList.add('hidden'); d.list.classList.remove('hidden');
  if (page === 1) d.list.replaceChildren();
  d.status.textContent = t('Loading...');
  let r;
  try { r = await api('GET', `/api/forgejo-issues?${query(d, { state: d.state.value, q: d.search.value.trim(), page })}`); } catch (e) { if (current()) { d.status.textContent = errorOf(e); const older = d.list.querySelector('#fi-more'); if (older) /** @type {HTMLButtonElement} */ (older).disabled = false; } return; }
  if (!current()) return;
  d.list.querySelector('.fi-more')?.remove();
  if (page === 1) d.list.replaceChildren();
  d.status.textContent = r.issues.length || page > 1 ? '' : t('No issues.');
  for (const i of r.issues) d.list.append(item(d, i));
  if (!r.more) return;
  // Forgejo answers one page at a time (#608).
  const older = node('button', { type: 'button', id: 'fi-more', textContent: t('Show older') });
  older.addEventListener('click', () => { older.disabled = true; load(d, page + 1); });
  d.list.append(node('li', { className: 'fi-more' }, older));
}

// The repository is taken when the issue is asked for; everything that acts on the shown issue gets that one (#712).
async function show(d, number, repo = d.repo.value) {
  const current = viewing();
  d.status.textContent = t('Loading...');
  let issue;
  try { ({ issue } = await api('GET', `/api/forgejo-issues/${number}?${query(d, { repo })}`)); } catch (e) { if (current()) d.status.textContent = errorOf(e); return; }
  if (!current()) return;
  d.status.textContent = '';
  d.list.classList.add('hidden'); d.detail.classList.remove('hidden');
  const back = node('button', { type: 'button', id: 'fi-back', textContent: t('← Back to the list') });
  back.addEventListener('click', () => { viewing(); d.detail.classList.add('hidden'); d.list.classList.remove('hidden'); });
  const link = node('a', { href: issue.url, target: '_blank', rel: 'noopener noreferrer', textContent: t('Open in Forgejo') });
  const chat = node('button', { type: 'button', id: 'fi-chat', className: 'primary', textContent: t('Start chat from issue') });
  chat.addEventListener('click', () => startChat(d, issue.number, chat, repo));
  const parts = [node('div', { className: 'issue-row' }, back, link),
    node('h3', { textContent: `#${issue.number} ${issue.title}` }),
    node('div', { className: 'fi-body', textContent: issue.body || t('(no description)') })];
  for (const c of issue.comments) parts.push(node('div', { className: 'fi-comment' }, node('strong', { textContent: c.user }), node('div', { className: 'fi-body', textContent: c.body })));
  if (issue.commentsError) parts.push(node('p', { className: 'fi-comments-error', textContent: t('The comments could not be read from Forgejo.') }));
  parts.push(node('div', { className: 'issue-row' }, chat));
  if (isAdmin()) parts.push(adminActions(d, issue, repo));
  d.detail.replaceChildren(...parts);
}

// Comment and close go out under the Steward token, so they are admin only (the server refuses others as well).
// The list behind the issue still holds it as open (#861).
function markClosed(d, number) {
  const li = d.list.querySelector(`#fi-item-${number}`);
  if (!li) return;
  if (d.state.value === 'open') li.remove();
  else li.querySelector('.fi-item').append(node('span', { className: 'fi-label', textContent: t('closed') }));
}

function adminActions(d, issue, repo) {
  const text = node('textarea', { id: 'fi-comment-text', placeholder: t('Comment'), maxLength: 20000 });
  const send = node('button', { type: 'button', id: 'fi-comment', textContent: t('Comment') });
  const shut = node('button', { type: 'button', id: 'fi-shut', className: 'deny', textContent: t('Comment and close'), disabled: issue.state === 'closed' });
  const act = async (what) => {
    send.disabled = true; shut.disabled = true;
    const current = viewing.peek();
    try {
      const r = await api('POST', `/api/forgejo-issues/${issue.number}/${what}`, { repo, body: text.value });
      if (what === 'close' && !r.closeError && d.repo.value === repo) markClosed(d, issue.number); // the list may show another repository by now
      if (!current()) return;
      await show(d, issue.number, repo); // reload first: show() clears the status line and the text box
      d.status.textContent = r.closeError ? t('Comment placed, but the issue was not closed: {e}', { e: r.closeError }) : what === 'close' ? t('Issue closed.') : t('Comment placed.');
    } catch (e) { d.status.textContent = errorOf(e); send.disabled = false; shut.disabled = issue.state === 'closed'; }
  };
  send.addEventListener('click', () => act('comment'));
  shut.addEventListener('click', () => act('close'));
  return node('div', { className: 'fi-admin' }, text, node('div', { className: 'issue-row' }, send, shut));
}

// The new chat opens with the quoted draft waiting in the input box (the same hand-over as a handoff from the bell).
async function startChat(d, number, button, repo) {
  button.disabled = true;
  try {
    const r = await api('POST', `/api/forgejo-issues/${number}/chat`, { repo });
    try { sessionStorage.setItem(`steward-handoff-${r.id}`, r.text || ''); } catch { /* no storage: the chat still opens */ }
    d.box.classList.add('hidden');
    location.href = `/#g=${r.id}`; if (location.pathname === '/') location.reload();
  } catch (e) { d.status.textContent = errorOf(e); button.disabled = false; }
}

export function openIssues(cfg) {
  dialog ??= build(cfg);
  dialog.box.classList.remove('hidden');
  load(dialog);
  dialog.search.focus();
}
