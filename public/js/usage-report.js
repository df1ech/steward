// Usage section of the status page (#122): cost and tokens per day as bars, or a top list per model, chat, kind or
// work plan, from /api/usage/stats. History only; the live limit meters live elsewhere.
import { api } from './api.js';
import { t, loc } from './language.js';
import { $, makeEl, latest } from './util.js';
import { later, siteReady, transient } from './page-start.js';

const DAY_MS = 86400000;
const GROUP_LABEL = { day: 'per day', model: 'per model', chat: 'per chat', kind: 'per kind', workplan: 'per work plan' };
const KIND_LABEL = { chat: 'chat', subchat: 'sub-chat', workplan: 'work plan', scheduled: 'scheduled task', deleted: 'deleted chat' };
const PERIODS = [7, 30, 90, 365];

// A new element with an optional class and text.
const money = (n) => `$${(n || 0).toLocaleString(loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n) => (n || 0).toLocaleString(loc());
const tokensOf = (r) => r.input + r.output + r.cache_read + r.cache_write;
function nameOf(group, r) {
  if (group === 'chat') return r.label || (r.key ? t('deleted chat') : t('unknown'));
  if (group === 'kind') return t(KIND_LABEL[r.key] || r.key);
  if (group === 'workplan') return r.key || t('no work plan');
  return r.key;
}

function select(id, options, value) {
  // No data-language-select: language.js sets every such select to the interface language.
  const s = makeEl('select', 'usage-select');
  s.id = id;
  for (const [v, text] of options) { const o = makeEl('option', null, text); o.value = String(v); s.append(o); }
  s.value = String(value);
  return s;
}

// The line above the bars: the totals, and from when on they can be trusted.
const dayOf = (time) => new Date(time).toLocaleDateString(loc());
const totalLine = (r, total) => t('{c} in {n} turns, {k} tokens', { c: money(total.cost), n: count(total.turns), k: count(total.tokens) })
  + (r?.since ? ` · ${t('tokens counted since {d}', { d: dayOf(r.since) })}` : '')
  + (r?.tooHighBefore ? ` · ${t('costs before {d} can be too high', { d: dayOf(r.tooHighBefore) })}` : '');

// Builds the section inside `host` and loads it; a failing request shows a line instead of breaking the page.
export function mountUsage(host) {
  const group = select('usage-group', Object.entries(GROUP_LABEL).map(([k, v]) => [k, t(v)]), 'day');
  const period = select('usage-period', PERIODS.map((d) => [d, t('last {n} days', { n: d })]), 30);
  const sum = makeEl('p', 'sub');
  const body = makeEl('div', 'usage-body');
  const row = makeEl('div', 'row links');
  row.append(group, period);
  host.replaceChildren(makeEl('h2', null, t('Usage')), row, sum, body);
  const turn = latest(); // the choice made last wins (#602)
  const load = async () => {
    const current = turn();
    const days = Number(period.value), to = Date.now();
    let r;
    try { r = await api('GET', `/api/usage/stats?group=${encodeURIComponent(group.value)}&from=${to - days * DAY_MS}&to=${to}`); } catch (e) {
      if (!current()) return;
      sum.textContent = t('Usage could not be loaded: {f}', { f: e.message }); body.replaceChildren(); if (transient(e)) later('usage', load); return;
    }
    if (!current()) return;
    // An older server or an error page gives no report: show nothing rather than break the status page.
    const total = r?.total || { cost: 0, turns: 0, tokens: 0 }, rows = Array.isArray(r?.rows) ? r.rows : [];
    sum.textContent = totalLine(r, total);
    const shown = GROUP_LABEL[r?.group] ? r.group : group.value;
    body.replaceChildren(shown === 'day' ? bars(rows) : table(shown, rows));
  };
  group.addEventListener('change', load);
  period.addEventListener('change', load);
  load();
  return { load };
}

// Daily bars: the width is the share of the most expensive day; the number stays readable on a phone.
function bars(rows) {
  if (!rows.length) return makeEl('p', 'explanation', t('No usage in this period.'));
  const max = Math.max(...rows.map((r) => r.cost), 1e-9);
  const list = makeEl('div', 'usage-bars');
  for (const r of rows) {
    const line = makeEl('div', 'usage-bar-row');
    const bar = makeEl('span', 'usage-bar');
    bar.style.width = `${Math.max(1, Math.round((r.cost / max) * 100))}%`;
    const track = makeEl('span', 'usage-bar-track');
    track.append(bar);
    line.title = t('{k} tokens, {n} turns', { k: count(tokensOf(r)), n: count(r.turns) });
    line.append(makeEl('span', 'usage-bar-day', r.key), track, makeEl('span', 'usage-bar-cost', money(r.cost)));
    list.append(line);
  }
  return list;
}

function table(group, rows) {
  if (!rows.length) return makeEl('p', 'explanation', t('No usage in this period.'));
  const tb = makeEl('table', 'history usage-table');
  const head = makeEl('tr');
  for (const h of [t(GROUP_LABEL[group]), t('Cost'), t('Tokens'), t('Turns')]) head.append(makeEl('th', null, h));
  const thead = makeEl('thead'); thead.append(head);
  const tbody = makeEl('tbody');
  for (const r of rows) {
    const tr = makeEl('tr');
    tr.append(makeEl('td', 'name', nameOf(group, r)), makeEl('td', null, money(r.cost)), makeEl('td', null, count(tokensOf(r))), makeEl('td', null, count(r.turns)));
    tbody.append(tr);
  }
  tb.append(thead, tbody);
  return tb;
}

const host = $('usage-part');
if (host) siteReady().then(() => mountUsage(host));
