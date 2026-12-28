// Usage, context card and cost advice.
import { t, loc } from './language.js';
import { $, STATUSTEXT, clock, hourMin, k, st } from './chat-core.js';
import { showAdvice } from './chat-advice.js';
import { contextCard } from './chat-context.js';
import { shortTime } from './chat-activity.js';
import { WINDOW_MS, meter } from './meter.js';
import { api } from './api.js';
import { CRITICAL_PCT, HIGH_PCT } from './shared-values.js';

async function refreshLimits(e) {
  e.stopPropagation(); const b = e.currentTarget; b.disabled = true; b.classList.add('busy');
  try { const u = await api('POST', '/api/usage/refresh'); st.limits = u.limits; st.monthlyCost = u.monthlyCost; } catch { /* keep the old state */ }
  showUsage();
}

const pctLevel = (pct, forceHigh = false) => (pct >= CRITICAL_PCT ? 'critical' : pct >= HIGH_PCT || forceHigh ? 'high' : '');
const compactThreshold = (usage) => usage?.threshold || st.cfg?.compact_threshold;
function win(name) {
  const l = st.limits;
  const w = l?.unifiedWindows?.[name] || (l?.rateLimitType === name ? { utilization: l.utilization, resetsAt: l.resetsAt } : null);
  if (!w || typeof w.utilization !== 'number') return null;
  return { pct: Math.round(w.utilization * 100), reset: w.resetsAt };
}
const SOURCE = { usage: 'Claude account (/usage)', event: 'latest CLI report', estimate: 'estimate from own counters' };
function fiveHour() {
  const v = st.limits?.prediction;
  if (v && v.win === 'five_hour' && typeof v.pct === 'number') return { ...v, pct: Math.round(v.pct) };
  const w = win('five_hour');
  return w ? { pct: w.pct, reset: w.reset ? w.reset * 1000 : null, on: null, onForReset: false } : null;
}
function fiveHourPart(session) {
  const reset = session.reset ? t(' · resets {t}', { t: hourMin(session.reset) }) : '';
  const on = session.onForReset && session.on ? t(' · at this pace used up at {t}', { t: hourMin(session.on) }) : '';
  const d = part(t('5-hour limit'), `${session.source === 'estimate' ? '~' : ''}${session.pct}%${reset}${on}`,
    pctLevel(session.pct, !!on));
  if (session.source) d.title = t('Pace: {p} %/hour over the last hour. Source: {b}.', { p: (session.pace ?? 0).toLocaleString(loc()), b: t(SOURCE[session.source] || session.source) });
  return d;
}
function part(label, value, className = '') {
  const s = document.createElement('span'); if (className) s.className = className;
  s.append(document.createTextNode(label + ' '));
  const b = document.createElement('b'); b.textContent = value; s.append(b);
  return s;
}
function nb(label) { const s = document.createElement('span'); s.className = 'after'; s.textContent = t('{l} not available', { l: t(label) }); return s; }
// Quiet indicator from 80k context in an ordinary chat (not in subchats). Only in the UI: the model
// sees nothing of this and the auto-compact (~120k) stays as it is.
const FRESH_FROM = 80_000;
function freshChatPaysOff() {
  const c = st.usage?.context || 0;
  return c >= FRESH_FROM && !st.conversations.find((x) => x.id === st.conversation)?.parent;
}
function freshChatLabel() {
  const s = document.createElement('span'); s.className = 'after fresh-pays-off'; s.textContent = t('fresh chat pays off');
  s.title = t('The context is above {g}: a new chat (optionally with a handoff) reads far fewer tokens per turn', { g: k(FRESH_FROM) });
  return s;
}
// Two bars under the usage line (#156); the tick shows how far the window has passed, so a bar past it means "ahead of pace".
function appendMeters(el, session, week) {
  if (!session && !week) return;
  const row = document.createElement('span'); row.className = 'limit-meters';
  if (session) row.append(meter(t('5h'), session.pct, WINDOW_MS.five_hour, session.reset || null));
  if (week) row.append(meter(t('wk'), week.pct, WINDOW_MS.seven_day, week.reset ? week.reset * 1000 : null));
  el.append(row);
}
export function showUsage() {
  const el = $('usage'); el.replaceChildren();
  const g = st.usage;
  if (g) {
    el.append(part(t('Chat:'), t('{n} tokens', { n: k(g.tokens) })));
    const dr = compactThreshold(g);
    const ctx = part(t('Context:'), t('{a} / compact at {b}', { a: k(g.context), b: k(dr) }), (g.context > (dr || Infinity) ? 'high ' : '') + 'click');
    ctx.title = t('Click for the context card (Alt+X)'); ctx.setAttribute('role', 'button'); ctx.tabIndex = 0;
    ctx.addEventListener('click', contextCard); ctx.addEventListener('keydown', (e) => { if (e.key === 'Enter') contextCard(); });
    el.append(ctx);
    if (freshChatPaysOff()) el.append(freshChatLabel());
  } else el.append(part(t('Chat:'), t('nothing yet')));
  const session = fiveHour(), week = win('seven_day');
  el.append(session ? fiveHourPart(session) : nb('5-hour limit'));
  el.append(week ? part(t('Week:'), `${week.pct}%${week.reset ? t(' · resets {t}', { t: clock(week.reset) }) : ''}`, pctLevel(week.pct)) : nb('Week:'));
  if (g) el.append(part(t('API value:'), t('${k} (not billed)', { k: (g.cost || 0).toFixed(2) })));
  if (st.monthlyCost) { // API value of this calendar month, all conversations together
    const mk = st.monthlyCost, name = new Date(mk.year, mk.month - 1, 1).toLocaleDateString(loc(), { month: 'long' });
    const d = part(t('{m}:', { m: name }), t('${k} (not billed)', { k: mk.amount.toFixed(2) }));
    d.title = t('API value of all chats together since {m} 1', { m: name }); el.append(d);
  }
  appendMeters(el, session, week);
  if (st.limits?.updated) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'limits-refresh';
    const time = new Date(st.limits.updated).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
    b.textContent = `⟳ ${time}`; b.title = b.ariaLabel = t('Limits as of {t}; tap to refresh', { t: time });
    b.addEventListener('click', refreshLimits);
    (el.querySelector('.limit-meters') || el).append(b);
  }
  showShort(); showAdvice();
}

// On the phone the activity and usage lines are together one line; a tap expands or collapses the full block.
export function showShort() {
  const el = $('status-short'), g = st.usage;
  el.className = `status-short activity ${st.status}`;
  const dot = document.createElement('span'); dot.className = 'dot';
  const share = [t(STATUSTEXT[st.status])];
  const elapsed = shortTime(); if (elapsed) share.push(elapsed);
  const dr = compactThreshold(g);
  if (g) share.push(part(t('ctx'), `${k(g.context)}/${k(dr)}`, g.context > (dr || Infinity) ? 'high' : ''));
  if (g && freshChatPaysOff()) share.push(freshChatLabel());
  const session = fiveHour(), week = win('seven_day');
  if (session) { // "→ 20:15" = at this rate used up before the reset
    const on = session.onForReset && session.on ? ` → ${hourMin(session.on)}` : '';
    share.push(part(t('5h'), `${session.source === 'estimate' ? '~' : ''}${session.pct}%${on}`, pctLevel(session.pct, !!on)));
  }
  if (session) { const c = meter(t('5h'), session.pct, WINDOW_MS.five_hour, session.reset || null, { compact: true }); share.push(c); }
  if (week) share.push(part(t('wk'), `${week.pct}%`, pctLevel(week.pct)));
  const text = document.createElement('span'); text.className = 'short-text';
  share.forEach((d, n) => { if (n) text.append(' · '); text.append(d); });
  const arrow = document.createElement('span'); arrow.className = 'arrow'; arrow.textContent = '▾';
  el.replaceChildren(dot, text, arrow);
}
