// Login sessions on the status page (#132): your own sessions with "sign out" per device and "sign out all other
// devices"; an admin also sees the sessions of every user. The server decides what may be ended (lib/login-sessions.js).
import { api, notification } from './api.js';
import { t } from './language.js';
import { $, dateTime } from './util.js';
import { later, siteReady, transient } from './page-start.js';

function sessionNode(tag, text, className) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function row(x, admin, reload) {
  const tr = sessionNode('tr');
  const end = sessionNode('td');
  if (x.current) end.append(sessionNode('span', t('This device (login session)'), 'soft'));
  else {
    const b = sessionNode('button', t('Sign out this login session'), 'small');
    b.type = 'button';
    b.addEventListener('click', async () => {
      if (!confirm(t('Sign out this device? It has to log in again.'))) return;
      try { await api('DELETE', `${admin ? '/api/sessions' : '/api/me/sessions'}/${encodeURIComponent(x.id)}`); } catch (e) { notification($('notification'), 'error', e.message); }
      reload();
    });
    end.append(b);
  }
  const cells = [x.browser || '?', `${x.network || '?'} ${x.ip || ''}`.trim(), dateTime(x.created), x.last_seen ? dateTime(x.last_seen) : '–'];
  if (admin) cells.unshift(x.user);
  tr.append(...cells.map((c) => sessionNode('td', c)), end);
  return tr;
}

async function load(section, admin) {
  const body = section.querySelector('tbody');
  let r;
  try { r = await api('GET', admin ? '/api/sessions' : '/api/me/sessions'); } catch (e) {
    notification($('notification'), 'error', e.message);
    if (transient(e)) later('sessions', () => load(section, admin));
    return;
  }
  body.replaceChildren(...(r.sessions || []).map((x) => row(x, admin, () => load(section, admin))));
  section.querySelector('.others').classList.toggle('hidden', !(r.sessions || []).some((x) => !x.current && (!admin || x.user === r.sessions.find((y) => y.current)?.user)));
}

// Inside the status card, before the (admin) history.
export function place(part) {
  const history = $('history-part');
  if (history) history.before(part);
  else document.querySelector('main section')?.append(part);
}

async function show() {
  await siteReady();
  let me;
  // Not logged in: status.js sends the page to /login. A restart passes: ask again (#856).
  try { me = await api('GET', '/api/me'); } catch (e) { if (transient(e)) later('sessions-me', show); return; }
  const admin = me.role === 'admin';
  const section = sessionNode('div');
  section.id = 'login-sessions';
  const head = admin ? ['User (login session)'] : [];
  const cols = [...head, 'Browser (login session)', 'Network (login session)', 'Started (login session)', 'Last active (login session)', ''];
  const thead = sessionNode('thead');
  thead.append(sessionNode('tr'));
  thead.firstChild.append(...cols.map((c) => sessionNode('th', c ? t(c) : '')));
  const table = sessionNode('table', null, 'table session-table');
  table.append(thead, sessionNode('tbody'));
  const others = sessionNode('button', t('Sign out all other devices'), 'small others hidden');
  others.type = 'button';
  others.addEventListener('click', async () => {
    if (!confirm(t('Sign out all your other devices? They have to log in again.'))) return;
    try { await api('POST', '/api/me/sessions/revoke-others'); } catch (e) { notification($('notification'), 'error', e.message); }
    load(section, admin);
  });
  section.append(sessionNode('h2', t(admin ? 'Login sessions of all users' : 'Your login sessions')), table, others);
  place(section);
  load(section, admin);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true });
else show();
