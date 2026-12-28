// Small helper for the pages of steward.
import { t, tNumber } from './language.js';

// Window lock: the key of this window (sessionStorage disappears when the window or the app closes).
const WINDOW = 'steward-window';
const OLD_WINDOW = 'steward-venster'; // tabs opened before the rename keep their window key
export function win() { try { return sessionStorage.getItem(WINDOW) || sessionStorage.getItem(OLD_WINDOW) || ''; } catch { return ''; } }
export function setWindow(k) { try { if (k) sessionStorage.setItem(WINDOW, k); } catch { /* no storage */ } }
export function toUnlock() {
  // From a panel of /split the whole window unlocks and then returns to /split.
  top.location.replace(`/login?unlock=1&back=${encodeURIComponent(top.location.pathname + top.location.hash)}`);
}

// The error for a refused request: message in the language of the page, `original` as the server wrote it (to compare with).
function answerError(r, j) {
  const original = j.error || `Error ${r.status}`;
  return Object.assign(new Error(tNumber(original)), { status: r.status, original });
}

/**
 * A JSON request to Steward's API. → the parsed answer, whose shape depends on the endpoint (hence any).
 * @param {string} method @param {string} filePath @param {unknown} [data] @returns {Promise<any>}
 */
export async function api(method, filePath, data) {
  const head = data === undefined ? {} : { 'Content-Type': 'application/json' };
  if (win()) head['X-Steward-Window'] = win();
  const r = await fetch(filePath, {
    method: method,
    headers: head,
    body: data === undefined ? undefined : JSON.stringify(data),
    credentials: 'same-origin',
  });
  let j = {};
  try { j = await r.json(); } catch { /* no JSON */ }
  if (r.status === 401 && j.locked) { toUnlock(); throw new Error(j.error); }
  if (!r.ok) throw answerError(r, j);
  return j;
}

// EventSource and WebSocket cannot send the window key as a header: they get a one-time ticket in the URL instead.
export async function ticketUrl(filePath) {
  const { ticket } = await api('POST', '/api/window-ticket', { path: filePath });
  return `${filePath}?t=${encodeURIComponent(ticket)}`;
}

// A file behind the window lock (image, attachment, export), fetched with the window key in the header.
// → { url: object URL, name: file name from the server or '' }
export async function fetchFile(filePath) {
  const r = await fetch(filePath, { headers: win() ? { 'X-Steward-Window': win() } : {}, credentials: 'same-origin' });
  if (!r.ok) {
    let j = {};
    try { j = await r.json(); } catch { /* no JSON */ }
    if (r.status === 401 && j.locked) toUnlock();
    throw answerError(r, j);
  }
  const name = /filename="([^"]*)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || '';
  return { url: URL.createObjectURL(await r.blob()), name };
}
const OBJECT_URL_KEEP_MS = 60_000;
export async function download(filePath, name = '') {
  const f = await fetchFile(filePath);
  const a = document.createElement('a');
  a.href = f.url; a.download = name || f.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(f.url), OBJECT_URL_KEEP_MS);
}

// The one check for an expired session; every page redirects to the login on it.
export const notLoggedIn = (e) => e?.status === 401;

export function notification(el, kind, text) {
  // Only the kind changes: a class such as "fixed" stays on the element (#445).
  el.classList.add('notification');
  for (const k of ['ok', 'info', 'error']) el.classList.toggle(k, k === kind);
  el.textContent = text;
}

// Understandable explanation for the browser's error messages around passkeys.
export function passkeyError(e) {
  if (e?.name === 'NotAllowedError') return t('Cancelled or timed out. Try again.');
  if (e?.name === 'InvalidStateError') return t('This passkey is already enrolled here.');
  if (e?.name === 'SecurityError') return t('The browser refuses passkeys on this page (certificate or address is wrong).');
  return e?.message || String(e);
}

// The session is gone (a request answered 401, or the live connection said so): to the login and back to this place
// (#473, #832). Listeners of steward:login keep what would be lost, such as typed text.
export function toLogin() {
  globalThis.dispatchEvent(new Event('steward:login'));
  top.location.href = `/login?back=${encodeURIComponent(`${location.pathname}${location.hash}`)}`;
}
