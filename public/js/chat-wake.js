// Keeps the screen on while Claude works in the open chat, when switched on for this device in the ⋯ menu.
// The status comes from the class of #activity (set by showStatus), so the status code needs no hook.
import { t } from './language.js';
import { $, busy } from './chat-core.js';
import { setActions } from './chat-head.js';
import { setWakeEnabled, wakeController, wakeEnabled } from './wake-lock.js';

const button = $('action-wake');
const control = wakeController({ wakeLock: navigator.wakeLock, isVisible: () => document.visibilityState === 'visible' });
const sync = () => control.update(wakeEnabled(localStorage) && busy());

function showButton() {
  const on = wakeEnabled(localStorage);
  // data-t holds the key, so a later translatePage() (language switch) keeps the right state.
  button.dataset.t = on ? '☀ Screen stays on while Claude works: on' : '☀ Screen stays on while Claude works: off';
  button.textContent = t(button.dataset.t);
  button.setAttribute('aria-pressed', String(on));
}

if (navigator.wakeLock) {
  showButton();
  button.addEventListener('click', () => { setActions(false); setWakeEnabled(localStorage, !wakeEnabled(localStorage)); showButton(); sync(); });
  new MutationObserver(sync).observe($('activity'), { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', sync);
} else button.remove(); // this browser has no wake lock: nothing to offer
