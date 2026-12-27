// Settings → Scheduling: the API keys for external triggers (#119, lib/api-hooks.js). An admin makes a key for one
// owner with a scope (which scheduled tasks it may start, whether it may open a chat, the highest level); the key is
// shown once and then only its name and use are listed. Revoking is immediate.
import { api, notification } from './api.js';
import { t } from './language.js';
import { $, dateTime, whileOff } from './util.js';
import { later, transient } from './page-start.js';

const LEVELNAME = { read: 'Reading free', ask: 'Strict' };
const say = (kind, text) => notification($('notification'), kind, text);
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
/** @param {string} id @returns {HTMLInputElement} */
const input = (id) => /** @type {HTMLInputElement} */ ($(id));

function scopeText(k, tasks) {
  const names = k.scope.tasks.map((id) => tasks.find((x) => x.id === id)?.name || id);
  const parts = [];
  if (names.length) parts.push(t('tasks: {n}', { n: names.join(', ') }));
  if (k.scope.chat) parts.push(t('chat up to {l}', { l: t(LEVELNAME[k.scope.level] || k.scope.level) }));
  return parts.join(' · ');
}

async function load() {
  let d;
  try { d = await api('GET', '/api/api-keys'); } catch (e) {
    if (e.status === 403) return; // not an admin: the settings page itself already says so
    // Not an empty block without a word, and again when a restart has passed (#859).
    $('api-key-list').replaceChildren(el('p', { className: 'sub error', textContent: t('Could not be loaded: {f}', { f: e.message }) }));
    if (transient(e)) later('api-keys', load);
    return;
  }
  const list = $('api-key-list'); list.replaceChildren();
  if (!d.enabled) {
    list.append(el('p', { className: 'sub', textContent: t('API keys are off. Set enabled = true under [api_keys] in steward.toml to use them.') }));
    $('api-key-form').classList.add('hidden');
    return;
  }
  const active = d.keys.filter((k) => !k.revoked);
  if (!active.length) list.append(el('p', { className: 'sub', textContent: t('No API keys yet.') }));
  for (const k of active) {
    const r = el('div', { className: 'planning' });
    const head = el('div', { className: 'planning-head' });
    head.append(el('strong', { textContent: `🔑 ${k.name}` }), el('span', { className: 'sub', textContent: ` · ${t('runs as {u}', { u: k.owner_name || k.owner_user_id })} · ${scopeText(k, d.tasks)} · ${k.last_used ? t('last used {t}', { t: dateTime(k.last_used) }) : t('never used')}` }));
    const b = el('button', { type: 'button', className: 'small danger', textContent: t('Revoke') });
    b.addEventListener('click', async () => {
      if (!confirm(t("Revoke API key '{n}'? Callers using it stop working at once.", { n: k.name }))) return;
      try { await api('DELETE', `/api/api-keys/${encodeURIComponent(k.id)}`); load(); } catch (e) { say('error', e.message); }
    });
    const k2 = el('div', { className: 'buttons' }); k2.append(b);
    r.append(head, k2); list.append(r);
  }
  const tasks = $('k-tasks');
  const ticked = new Set([...tasks.querySelectorAll('input:checked')].map((c) => /** @type {HTMLInputElement} */ (c).dataset.task));
  tasks.replaceChildren();
  for (const x of d.tasks) {
    const l = el('label', { className: 'checkmark day' });
    const c = el('input', { type: 'checkbox', checked: ticked.has(String(x.id)) }); c.dataset.task = x.id;
    l.append(c, document.createTextNode(` ⏰ ${x.name}`)); tasks.append(l);
  }
  try {
    const [{ users }, me] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/me')]);
    // The chosen owner stays; otherwise the admin who is logged in, not whoever has the lowest number (#607).
    const chosen = input('k-owner').value;
    $('k-owner').replaceChildren(...users.filter((u) => !u.disabled).map((u) => el('option', { value: String(u.id), textContent: u.name, selected: chosen ? String(u.id) === chosen : u.name === me.user })));
  } catch { /* the owner then defaults to the admin who makes the key */ }
  $('api-key-form').classList.remove('hidden');
}

$('api-key-form').addEventListener('submit', (e) => {
  e.preventDefault();
  whileOff($('api-key-form'), createKey);
});
async function createKey() {
  const body = {
    name: input('k-name').value, owner: Number(input('k-owner').value) || undefined,
    scope: { chat: input('k-chat').checked, level: input('k-level').value, tasks: [...$('k-tasks').querySelectorAll('input:checked')].map((c) => /** @type {HTMLInputElement} */ (c).dataset.task) },
  };
  try {
    const r = await api('POST', '/api/api-keys', body);
    const shown = input('k-shown'); shown.value = r.key; shown.classList.remove('hidden'); shown.select();
    say('ok', t('Copy the key now: it is shown only this once.'));
    input('k-name').value = '';
    await load();
  } catch (err) { say('error', err.message); }
}

// Imported by settings.js (one entry point per page).
addEventListener('steward:plannings-changed', load);
addEventListener('steward:language', load);
load();
