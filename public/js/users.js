// Users page: list, create, disable/enable and change role (admin only).
import { api, notification, notLoggedIn } from './api.js';
import { t, translatePage } from './language.js';
import { linkNavigation } from './back.js';
import { linkMenu } from './menu.js';
import { $, $field, whileOff } from './util.js';
import { siteReady } from './page-start.js';

const notice = (kind, text) => notification($('notification'), kind, text);
let myName = null; // the logged-in admin, for the extra warning
let passwordMin = null; // auth.password_min_length, comes with the list

// label: the column's name, shown next to the value on the phone, where the table head is not in view (#734).
function cell(text, label) { const td = document.createElement('td'); td.textContent = text; if (label) td.dataset.label = label; return td; }
function button(text, danger, onClick) {
  const b = document.createElement('button'); b.type = 'button'; b.className = `small${danger ? ' danger' : ''}`; b.textContent = text;
  b.addEventListener('click', onClick); return b;
}

async function act(name, body, done) {
  try { show((await api('PATCH', `/api/users/${encodeURIComponent(name)}`, body)).users); notice('ok', done); } catch (e) { notice('error', e.message); }
}

// Disabling and a role change hit at once (all sessions of a disabled user end): ask first.
function sure(u, question) {
  return confirm(u.name === myName ? `${question}\n\n${t('This is your own account.')}` : question);
}

// The new password is typed in a password field, not in a prompt() that shows it.
function passwordForm(u, cellEl, opener) {
  const open = cellEl.querySelector('form');
  if (open) { open.remove(); return; }
  const form = document.createElement('form'); form.className = 'button-row';
  const input = Object.assign(document.createElement('input'), { type: 'password', autocomplete: 'new-password', minLength: passwordMin, required: true });
  input.setAttribute('aria-label', t('New password for {n} (at least {m} characters):', { n: u.name, m: passwordMin }));
  input.placeholder = t('At least {m} characters', { m: passwordMin });
  const save = Object.assign(document.createElement('button'), { type: 'submit', className: 'small', textContent: t('Save') });
  const cancel = button(t('Cancel'), false, () => { form.remove(); opener.focus(); });
  form.addEventListener('submit', (e) => { e.preventDefault(); whileOff(form, () => act(u.name, { password: input.value }, t('Password changed; the user is logged out everywhere.'))); });
  form.append(input, save, cancel);
  cellEl.append(form);
  input.focus();
}

function show(list) {
  const tb = $('list'); tb.replaceChildren();
  for (const u of list) {
    const tr = document.createElement('tr');
    const k = document.createElement('td'); k.className = 'actions';
    k.append(button(u.disabled ? t('Enable') : t('Disable'), !u.disabled, () => {
      if (!u.disabled && !sure(u, t('Disable {n}? All sessions of this user end at once and running work stops.', { n: u.name }))) return;
      act(u.name, { disabled: !u.disabled }, u.disabled ? t('Enabled.') : t('Disabled.'));
    }));
    k.append(button(u.role === 'admin' ? t('Make user') : t('Make admin'), false, () => {
      const role = u.role === 'admin' ? 'user' : 'admin';
      if (sure(u, t('Change the role of {n} to {r}?', { n: u.name, r: role }))) act(u.name, { role }, t('Role changed.'));
    }));
    const reset = button(t('New password'), false, () => passwordForm(u, k, reset));
    k.append(reset);
    tr.append(cell(u.name), cell(u.role), cell(u.disabled ? t('disabled') : t('active')), cell(String(u.passkeys), t('Passkeys')), cell(String(u.sessions), t('Sessions')), k);
    tb.append(tr);
  }
}

function passwordHint() {
  if (!passwordMin) return;
  const field = /** @type {HTMLInputElement} */ ($('new-password'));
  field.minLength = passwordMin;
  field.placeholder = t('password (at least {m} characters)', { m: passwordMin });
}
globalThis.addEventListener('steward:translated', passwordHint);

async function load() {
  try {
    const r = await api('GET', '/api/users');
    passwordMin = r.passwordMin;
    passwordHint();
    $('adding').hidden = r.multiUser === false;
    $('one-user').hidden = r.multiUser !== false;
    show(r.users);
  } catch (e) {
    if (notLoggedIn(e)) { location.href = '/login'; return; }
    notice('error', e.message);
  }
}

$('new-user').addEventListener('submit', (e) => {
  e.preventDefault();
  whileOff($('new-user'), createUser);
});
async function createUser() {
  try {
    show((await api('POST', '/api/users', { name: $field('new-name').value.trim(), password: $field('new-password').value, role: $field('new-role').value })).users);
    $field('new-name').value = ''; $field('new-password').value = '';
    notice('ok', t('User created.'));
  } catch (err) { notice('error', err.message); }
}

translatePage();
linkNavigation();
linkMenu();
siteReady().finally(async () => {
  try { myName = (await api('GET', '/api/me')).user; } catch { /* the question then comes without the extra line */ }
  load();
});
