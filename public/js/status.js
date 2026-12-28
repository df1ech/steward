// Status page: checks with ticks and crosses, manual backup and the history.
import { api, notification, notLoggedIn } from './api.js';
import { t, loc, translatePage } from './language.js';
import { linkNavigation } from './back.js';
import { site } from './site.js';
import { siteReady } from './page-start.js';
import { LK_TEXT, linkMenu, localDetail, localLabel } from './menu.js';
import { $, $field, dateTime, latest } from './util.js';
import { WINDOW_MS, limitWindows, meter } from './meter.js';
import './login-sessions.js'; // section "login sessions" (#132)
import './cli-version.js'; // admin section "Claude CLI version" (#78)
import './usage-report.js'; // #122: the usage section mounts itself into #usage-part

const CHAR = { ok: '✓', warn: '!', error: '✗' };
const STATE_LABEL = { ok: 'good', warn: 'attention', error: 'error' }; // tooltip of the tick, translated with t()
let oldest = null;
let admin = false; // the history is admin only (the server refuses it to role user)
let roleKnown = false;
let statusError = ''; // the message of a failed refresh: gone again after one that works
const reading = latest();

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

// The 5-hour and week limits as meters with the pace tick (#156); no limits known = the block stays hidden.
async function loadLimits() {
  const box = $('limits');
  try {
    const w = limitWindows((await api('GET', '/api/usage')).limits);
    box.replaceChildren(...[w.five && meter(t('5h'), w.five.pct, WINDOW_MS.five_hour, w.five.reset), w.week && meter(t('wk'), w.week.pct, WINDOW_MS.seven_day, w.week.reset)].filter(Boolean));
  } catch { box.replaceChildren(); }
  box.classList.toggle('hidden', !box.children.length);
}

// A fix next to a self-check line (set cleanupPeriodDays, restore ~/.claude.json); the server only sends it to admins.
function actionButton(a) {
  const b = el('button', 'small', t(a.label, a.w || {}));
  b.type = 'button';
  b.addEventListener('click', async () => {
    if (a.confirm && !confirm(t(a.confirm))) return;
    b.disabled = true;
    try { await api('POST', a.url, {}); } catch (e) { notification($('notification'), 'error', e.message); }
    loadStatus();
  });
  return b;
}

// The role decides which parts are asked for; asked again with every refresh until the server has said it (#856).
async function askRole() {
  try { admin = (await api('GET', '/api/me')).role === 'admin'; } catch { return; }
  roleKnown = true;
  $('history-part').classList.toggle('hidden', !admin);
  loadHistory();
}

async function loadStatus() {
  await siteReady();
  if (!roleKnown) await askRole();
  loadLimits();
  let r;
  try { r = await api('GET', '/api/status'); } catch (e) {
    if (notLoggedIn(e)) { location.href = '/login'; return; }
    statusError = e.message;
    notification($('notification'), 'error', e.message); return;
  }
  if (statusError && $('notification').textContent === statusError) notification($('notification'), '', '');
  statusError = '';
  const tb = $('checks');
  tb.replaceChildren();
  for (const c of r.checks) {
    const tr = el('tr');
    const char = el('td', `char ${c.state.replace(' ', '-')}`, CHAR[c.state]);
    char.title = t(STATE_LABEL[c.state] || c.state);
    const name = c.id.startsWith('service-') ? t('Service {d}', { d: c.name }) : t(c.name, c.w);
    const text = el('td', 'soft', t(c.text, c.w));
    if (c.action) text.append(' ', actionButton(c.action));
    tr.append(char, el('td', 'name', name), text);
    tb.append(tr);
  }
  // One line "Lokaal model" (active or chosen model on the local_llm target); off, unreachable or not configured is not an error.
  // Admin only (the server refuses it to role user).
  const lr = el('tr');
  if (admin) tb.append(lr);
  if (admin) api('GET', '/api/local').then((l) => {
    if (l.configured === false) { lr.remove(); return; }
    const good = l.state === 'running', error = l.state === 'error';
    const text = LK_TEXT[l.state] || l.state;
    const det = localDetail(l); // model, load, system, sleep
    const extra = (det.length ? det : [l.vram ? t('VRAM {g}/{t} MiB', { g: l.vram.used, t: l.vram.total }) : '', l.error || l.notification || '']).filter(Boolean).join(' · ');
    lr.append(el('td', `char ${good ? 'ok' : error ? 'error' : l.state === 'loading' ? 'warn' : ''}`, good ? '✓' : error ? '✗' : '–'),
      el('td', 'name', t('Local model')), el('td', 'soft', t('{m} {s}', { m: localLabel(l.active || l.busyModel || l.chosen, l) || t('Local model'), s: t(text, { h: site.localTarget }) }) + (extra ? ` · ${extra}` : '')));
  }).catch(() => lr.remove());
  const error = r.checks.filter((c) => c.state !== 'ok').length;
  $('updated').textContent = t(error ? '{n} item(s) need attention. Updated at {t}.' : 'All good. Updated at {t}.',
    { n: error, t: new Date(r.time).toLocaleTimeString(loc()) });
  const b = r.backup;
  $('backup-explanation').textContent = b.active === false ? t('not configured')
    : t('Every night at {time} to {d} ({k} kept); if {h} is off, the archive waits up to {q} days in the queue (retry every 15 minutes). If one is dropped, you get an alert.', { d: b.target, time: b.time, k: b.keep, q: b.queueDays, h: site.backupTarget });
  $field('button-backup').disabled = b.busy;
}

function rowHistory(g) {
  const tr = el('tr', g.kind === 'error' || g.kind.includes('failed') || g.kind.includes('denied') ? 'bad' : '');
  const kind = el('td');
  kind.append(el('span', 'label', g.kind));
  const what = el('td', null, g.text);
  if (g.details?.ip) what.append(el('span', 'soft', ` · ${g.details.ip}`));
  tr.append(el('td', 'date', dateTime(g.time, 'medium')), kind, what);
  return tr;
}

async function loadHistory(further = false) {
  if (!admin) return;
  const q = new URLSearchParams();
  if ($field('kind').value) q.set('kind', $field('kind').value);
  if (further && oldest) q.set('before', oldest);
  const current = reading();
  let r;
  try { r = await api('GET', `/api/events?${q}`); } catch (e) { if (current()) notification($('notification'), 'error', e.message); return; }
  if (!current()) return;
  if (!further) $('history').replaceChildren();
  for (const g of r.rows) $('history').append(rowHistory(g));
  if (r.rows.length) oldest = r.rows.at(-1).id;
  $('button-more').classList.toggle('hidden', r.rows.length < 100);
  const s = /** @type {HTMLSelectElement} */ ($('kind'));
  if (s.options.length === 1) for (const x of r.kinds) s.append(new Option(`${x.kind} (${x.n})`, x.kind));
}

$('button-refresh').addEventListener('click', () => { loadStatus(); loadHistory(); });
$('kind').addEventListener('change', () => { oldest = null; loadHistory(); });
$('button-more').addEventListener('click', () => loadHistory(true));
$('button-backup').addEventListener('click', async () => {
  $field('button-backup').disabled = true;
  notification($('notification'), 'info', t('Backup running...'));
  try {
    const r = await api('POST', '/api/back-up', {});
    if (r.error) notification($('notification'), 'error', t('Created ({n}), but sending failed: {f}. The archive is in the queue.', { n: r.name, f: r.error }));
    else if (!site.backupTarget) notification($('notification'), 'ok', t('Created: {n}', { n: r.name }));
    else notification($('notification'), 'ok', t('Created and sent to {h}: {n}', { h: site.backupTarget, n: r.name }));
  } catch (e) { notification($('notification'), 'error', e.message); }
  loadStatus(); loadHistory();
});

translatePage();
linkNavigation();
linkMenu();
loadStatus();
// A hidden tab asks nothing: the local model alone costs an SSH connection per question (#857).
setInterval(() => { if (!document.hidden) loadStatus(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadStatus(); });
