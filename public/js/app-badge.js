// App-icon badge and "(n)" in the window title (#88): what waits for you (the bell) plus chats with news you have not
// seen. Sources report their own number; the sum is shown. Pages without the chat list only have the bell's number.
const counts = new Map();
let titleWatch = null;

const total = () => [...counts.values()].reduce((a, b) => a + b, 0);
const PREFIX = /^\(\d+\) /;

function drawTitle() {
  if (typeof document === 'undefined' || typeof document.title !== 'string') return; // not a real page (unit tests)
  const bare = document.title.replace(PREFIX, '');
  const n = total();
  const next = n ? `(${n}) ${bare}` : bare;
  if (next === document.title) return;
  document.title = next;
}

function draw() {
  const n = total();
  // The Badging API exists only in installed apps on some platforms; elsewhere this is a no-op.
  const nav = globalThis.navigator;
  if (nav?.setAppBadge) (n ? nav.setAppBadge(n) : nav.clearAppBadge()).catch(() => {});
  drawTitle();
  // A page may change its own title later (terminal, chat page): put the prefix back on.
  if (!titleWatch && typeof MutationObserver === 'function' && document.querySelector?.('title')) {
    titleWatch = new MutationObserver(drawTitle); // drawTitle does nothing when the title is already right
    titleWatch.observe(document.querySelector('title'), { childList: true, characterData: true, subtree: true });
  }
}

export function setBadgeCount(source, n) {
  const v = Math.max(0, Math.floor(Number(n) || 0));
  if (counts.get(source) === v) return;
  counts.set(source, v);
  draw();
}
