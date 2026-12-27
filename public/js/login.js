// Login page: password, then passkey or enrolling the first passkey.
import { api, notification, passkeyError, setWindow } from './api.js';
import { t, translatePage, chooseLanguage } from './language.js';
import { $, $field } from './util.js';

const m = $('notification');
const { startAuthentication, startRegistration } = window.SimpleWebAuthnBrowser;

// Unlocking a new window: already logged in, only the passkey. Then back to where you were (own paths only).
const question = new URLSearchParams(location.search);
const unlock = question.has('unlock');
const back = /^\/(?!\/)[\w\-/#=.%]*$/.test(question.get('back') || '') ? question.get('back') : '/';
// nosemgrep: js-open-redirect — back is checked where it is set: own path only, no // and no scheme
const further = (r) => { setWindow(r?.win); location.replace(back); }; // replace, so back does not return to the login page

function show(step) {
  for (const s of ['step-password', 'step-passkey', 'step-enroll']) $(s).classList.toggle('hidden', s !== step);
}

async function passkey() {
  $field('button-passkey').disabled = true;
  notification(m, 'info', t('Waiting for your passkey...'));
  try {
    const options = await api('POST', '/api/passkey/sign-in/options', {});
    const answer = await startAuthentication({ optionsJSON: options });
    further(await api('POST', '/api/passkey/sign-in/check', answer));
  } catch (e) {
    notification(m, 'error', passkeyError(e));
    $field('button-passkey').disabled = false;
  }
}

$('step-password').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $field('button-password').disabled = true;
  try {
    const r = await api('POST', '/api/login', { user: $field('user').value, password: $field('password').value });
    m.className = 'notification';
    if (r.next === 'done') { further(r); return; }
    if (r.next === 'enroll' || r.next === 'inschrijven') { show('step-enroll'); return; }
    show('step-passkey');
    passkey();
  } catch (e) {
    notification(m, 'error', t(e.message));
  } finally {
    $field('button-password').disabled = false;
  }
});

$('button-passkey').addEventListener('click', passkey);

$('button-enroll').addEventListener('click', async () => {
  $field('button-enroll').disabled = true;
  notification(m, 'info', t('Follow the steps of your browser...'));
  try {
    const options = await api('POST', '/api/passkey/enroll/options', {});
    const answer = await startRegistration({ optionsJSON: options });
    further(await api('POST', '/api/passkey/enroll/check', { answer, name: $field('passkey-name').value }));
  } catch (e) {
    notification(m, 'error', passkeyError(e));
    $field('button-enroll').disabled = false;
  }
});

// Language: before logging in only in this browser; after logging in the setting on the server applies.
translatePage();
const showHost = () => { $('login-host').textContent = t('Log in to {h}', { h: location.hostname }); };
showHost();
if (unlock) {
  $('step-passkey-explanation').textContent = t('You are still logged in, but this is a new window: confirm with your passkey.');
  show('step-passkey');
  $('button-otherwise').classList.remove('hidden');
  passkey();
}
$('button-otherwise').addEventListener('click', async () => {
  await api('POST', '/api/sign-out', {}).catch(() => {});
  location.href = '/login';
});
$('language-choice').addEventListener('change', () => { chooseLanguage($field('language-choice').value); showHost(); });
// no users yet (fresh install): no default password, explain how to create the first admin.
if (!unlock) {
  api('GET', '/api/login-state').then((r) => {
    if (r.users) return;
    $('step-password').classList.add('hidden');
    notification(m, 'info', t('There is no user yet. Create an admin in the container: steward user add <name> --admin'));
  }).catch(() => {});
}
