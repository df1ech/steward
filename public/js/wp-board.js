// Live board of a work plan (#157): the items as cards in the columns Busy / Waiting for you / Done / Error. The data is the
// plan read of /api/workplan-panel; it is read again when the existing event stream (the bell's) reports a change, so there
// is no polling loop of its own.
import { t } from './language.js';
import { site } from './site.js';
import { onPending, onStreamEvent } from './bell.js';

const COLUMNS = [['busy', 'Busy'], ['waiting', 'Waiting for you'], ['done', 'Ready'], ['error', 'Failed or stopped']];
const base = (name) => String(name || '').replace(/\.md$/, '');

// Items of the plan sorted into the four columns; items that never started (state open) have no card.
// pending = the bell's list; an item with a permission or context question waits for the user instead of working.
export function groupCards(points, pending, planName) {
  const waiting = new Set((pending || []).filter((x) => x?.plan && base(x.plan) === base(planName)).map((x) => Number(x.point)));
  const out = { busy: [], waiting: [], done: [], error: [] };
  for (const p of points || []) {
    if (p.state === 'busy') out[waiting.has(p.number) ? 'waiting' : 'busy'].push(p);
    else if (p.state === 'done' || p.state === 'error') out[p.state].push(p);
  }
  return out;
}

const dur = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
function card(p, now) {
  const el = document.createElement(p.sub ? 'a' : 'div'); el.className = `wp-card ${p.state}`;
  if (p.sub) { el.setAttribute('href', `/#g=${encodeURIComponent(p.sub)}`); el.title = t('Open the sub-chat of this item'); }
  const head = document.createElement('b'); head.textContent = t('Item {n}', { n: p.number });
  const title = document.createElement('span'); title.className = 'wp-card-title'; title.textContent = p.title;
  const facts = [site.models.find((m) => m.id === p.model)?.label || p.model, p.since ? dur(now - p.since) : '', p.tokens ? t('{n} tokens', { n: p.tokens.toLocaleString() }) : '', p.peak ? t('peak {k}k', { k: Math.round(p.peak / 1000) }) : '', p.rule || '']
    .filter(Boolean).join(' · ');
  const sub = document.createElement('small'); sub.className = 'explanation'; sub.textContent = facts;
  el.append(head, title, sub);
  return el;
}

export function renderBoard(host, plan, pending, now = Date.now()) {
  const groups = groupCards(plan.points, pending, plan.name);
  host.replaceChildren(...COLUMNS.map(([key, label]) => {
    const col = document.createElement('section'); col.className = `wp-col ${key}`;
    const h = document.createElement('h3'); h.textContent = `${t(label)} (${groups[key].length})`;
    col.append(h, ...groups[key].map((p) => card(p, now)));
    if (!groups[key].length) { const e = document.createElement('p'); e.className = 'explanation wp-col-empty'; e.textContent = '–'; col.append(e); }
    return col;
  }));
}

// Calls refresh() (debounced) on a work plan event or a change of the bell list, while `active()` is true.
export function watchBoard(active, refresh) {
  let timer = null;
  const go = () => { if (!active() || timer) return; timer = setTimeout(() => { timer = null; if (active()) refresh(); }, 300); };
  onStreamEvent(go); onPending(go);
}
