/// <reference path="./globals.d.ts" />
// Shared state and small helpers of the chat page; late-bound actions (act) that keep module imports one-directional.
import { tv, t, loc, shownTitle } from './language.js';
import { site, selfLabel } from './site.js';
import { api, notLoggedIn, toLogin } from './api.js';
import { errorToast, toast } from './issue.js';
// @ts-expect-error -- a URL that server.js maps onto lib/target/label-words.js; tsc cannot resolve it (see globals.d.ts)
import { labelName, OWN_STATE, UNKNOWN } from '/static/shared/label-words.js';

export const DEFAULT_LEVEL = 'ask';
const NEAR_BOTTOM_PX = 120;
const COMPOSER_MAX_SHARE = 0.4; // the input field grows to at most this share of the visible height
const SEEN_KEEP = 50;

// ---------- DOM and state ----------
/** @typedef {HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement} Field */
/** @param {string} id */
export const $ = (id) => document.getElementById(id);
// The same lookup for a form control (input, select, textarea or button): its value, disabled, focus() are typed.
/** @param {string} id */
export const $field = (id) => /** @type {Field} */ (document.getElementById(id));
export const st = {
  attachments: [], settings: null, searchTerm: '', limits: null, usage: null, cfg: null, level: DEFAULT_LEVEL,
  conversation: null, conversations: [], status: 'done', activity: '', activityV: null, permissions: [], live: null, liveText: '',
  tasks: [], todos: [], contextInfo: null, commands: [], sideQuestions: [], archive: false, older: null,
  model: null, effort: null, modelinfo: null, switches: {}, workplan: null, expanded: new Map(), panels: [],
  view: null, viewer: null, reportDelay: null, plainPlaceholder: null, monthlyCost: null, lastCall: 0,
  subHeadConversation: null, forkOnlyRead: false, sort: 'updated',
};
// What the server has for a chat: after a change that failed the page shows that instead of what was tried. null = no answer.
export async function chatOnServer(id) {
  try { return (await api('GET', `/api/conversations/${id}?limit=1`)).conversation || null; } catch { return null; }
}
export const touch = matchMedia('(pointer: coarse)').matches;
// As a panel in the split screen (/split?…): ?panel=1, 2 or 3. The panel reports its conversation to /split.
export const PANEL = window.parent !== window ? new URLSearchParams(location.search).get('panel') : null;
// A narrow panel on the desktop is not a phone; the mobile CSS that hides split and watching skips panels.
if (PANEL) document.documentElement.classList.add('in-panel');
// In a panel only the permission requests of its own conversation; panel 1 also takes those of conversations that
// are not open in any panel (st.panels, sent by /split).
export const ofMe = (a) => !PANEL || a.conversation === st.conversation || (PANEL === '1' && !st.panels.includes(a.conversation));
export const busy = () => st.status === 'busy' || st.status === 'waiting';

// Late-bound actions, set by chat.js: lower modules call these through act, so imports stay one-directional.
export const act = {};

// ---------- errors ----------
// Server messages are English keys: shown translated, one way everywhere.
export const errorText = (e) => t(e?.message || String(e));
export function showError(e) {
  // Expired session: go to the login and back to this chat; chat-draft.js keeps what was typed (#473).
  if (notLoggedIn(e)) { toLogin(); return; }
  if (e instanceof TypeError && /fetch|network|load failed/i.test(String(e))) { toast(t('No connection to Steward. Your text is kept.')); return; }
  errorToast(errorText(e));
}
export function blockedWhileBusy() {
  if (!busy()) return false;
  alert(t('Claude is still working: wait until done or stop first (Ctrl-C).'));
  return true;
}

// ---------- scrolling and sizes ----------
export const atBelow = () => { const b = $('messages'); return b.scrollHeight - b.scrollTop - b.clientHeight < NEAR_BOTTOM_PX; };
export const toBelow = () => { const b = $('messages'); b.scrollTop = b.scrollHeight; };
export function growth() {
  const field = $('text');
  if (document.body.classList.contains('composer-big')) { field.style.height = ''; return; } // the large editor sizes it by CSS
  const box = $('messages'), top = box.scrollTop; // collapsing the field below would let the browser clamp this
  field.style.height = 'auto';
  const border = field.offsetHeight - field.clientHeight; // scrollHeight leaves the border out, the height includes it
  field.style.height = `${Math.min(field.scrollHeight + border, (window.visualViewport?.height || innerHeight) * COMPOSER_MAX_SHARE)}px`;
  box.scrollTop = top;
}

// ---------- elements ----------
export const paragraph = (text, className = 'sub') => Object.assign(document.createElement('p'), { className, textContent: text });

// ---------- buttons ----------
export function barButton(text, title, fn) {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title;
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
  return b;
}
export function button(text, title, fn) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'icon'; b.textContent = text; b.title = title; b.setAttribute('aria-label', title);
  b.addEventListener('click', (e) => { e.stopPropagation(); new Promise((ok) => ok(fn())).catch(showError); });
  return b;
}
// Only a real mouse click or touch decides: a click without a pointer (detail 0 / empty pointerType) is the keyboard.
export const realClick = (e) => !(e.detail === 0 || e.pointerType === '');
export const ignoreEnterAndSpace = (b) => {
  b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') e.preventDefault(); });
  b.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') e.preventDefault(); });
};
// Buttons in a popup only react to a real mouse click or touch (same rule as the permission dialog).
export function onlyMouse(b, fn) {
  b.addEventListener('click', (e) => { e.stopPropagation(); if (realClick(e)) fn(); else e.preventDefault(); });
  ignoreEnterAndSpace(b);
}
export function mouseButton(id, fn) {
  const b = $(id);
  b.addEventListener('click', (e) => { if (realClick(e)) fn(e); else e.preventDefault(); });
  ignoreEnterAndSpace(b);
}
// A dialog must never give a button focus (a space/Enter while typing approved an action). If the focus was
// on a button or link, it is removed; typing outside an input field then goes to #text (see chat-keys.js).
export function noButtonFocus() {
  const a = document.activeElement;
  if (a && a !== document.body && a.matches?.('button, a, summary, [role="button"], [tabindex]')) /** @type {HTMLElement} */ (a).blur();
}

// ---------- texts ----------
export const STATUSTEXT = { done: 'Ready', busy: 'Working', waiting: 'Waiting for your approval', error: 'Error' };
export const titleOf = (x) => (x === 'New chat' ? t('New chat') : shownTitle(x));
// Translate server text { s, w }; target machines (w.m) via targetText.
export const tvs = (v) => tv(v, { m: targetText });

// Only names, nothing more and nothing less. Machine from the list = its name, this machine = selfLabel()
// ('Steward (CT n)'), host outside the list = the host or the IP, target from a variable = that variable ($HOST, $(…)),
// otherwise not visible = 'unknown' (translated). The server (lib/target.js) keeps its labels internally; they still
// decide that such a target always asks for permission. The label vocabulary is the server's own file.
function targetName(x) {
  if (x === site.selfName) return selfLabel();
  const name = labelName(x);
  return name === UNKNOWN || name === OWN_STATE ? t(name) : name ?? x;
}
export function targetText(m) {
  const names = [];
  for (const x of String(m ?? '').split(' + ')) {
    for (const d of targetName(x).split(', ')) if (d && !names.includes(d)) names.push(d);
  }
  return names.join(', ');
}

// ---------- formatting ----------
export const k = (n) => (n >= 999_950 ? `${(n / 1e6).toFixed(2)} M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n || 0));
export const clock = (sec) => new Date(sec * 1000).toLocaleString(loc(), { weekday: 'short', hour: '2-digit', minute: '2-digit' });
export const hourMin = (ms) => new Date(ms).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
export const size = (n) => (Math.round(n / 1024) >= 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);
// Rounded to whole seconds first, so 119.6 s is 2 min 0 s and not 1 min 60 s.
export const duration = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`; };

// ---------- seen question messages ----------
// Ids of question messages already shown in this tab (sessionStorage), so a question pops up only once.
export function seenList(key) {
  const read = () => { try { return JSON.parse(sessionStorage.getItem(key) || '[]'); } catch { return []; } };
  return {
    has: (id) => read().includes(id),
    add(id) { try { sessionStorage.setItem(key, JSON.stringify([...read(), id].slice(-SEEN_KEEP))); } catch { /* no storage */ } },
  };
}
