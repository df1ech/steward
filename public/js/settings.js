// Settings page: language, MFA, session duration, passkeys, chat thresholds.
import { api, notification, notLoggedIn, passkeyError } from './api.js';
import { t, loc, translatePage, applySiteLanguage, chooseLanguage } from './language.js';
import { linkNavigation } from './back.js';
import { linkMenu } from './menu.js';
import { catalogLabel, currentModelOf, setSite, site } from './site.js';
import { EFFORT_NAMES } from './shared-values.js';
import { $, $field, dateTime, safeDecode, whileOff } from './util.js';
import { collapseTurns, setCollapseTurns } from './collapse-pref.js';
import { leaveOk } from './edit-guard.js';
import './settings-notify.js'; // #86/#87 devices and channels
import './api-keys.js'; // feat-11: the API key section of the Scheduling tab
import { later, transient } from './page-start.js';

const dateOrDash = (x) => (x ? dateTime(x) : '-');

const m = $('notification');
let cfg = null, me = null;
const showNotice = (kind, text) => { notification(m, kind, text); m.scrollIntoView({ block: 'nearest' }); };

function showMe() {
  $('who').textContent = t('Logged in as {g} via {n} ({ip}). Session valid until {t}.', { g: me.user, n: t(me.networkName), ip: me.ip, t: dateOrDash(me.expires) });
  const tb = $('passkey-list');
  tb.replaceChildren();
  for (const p of me.passkeys) {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = p.name + ' ';
    if (p.synced) {
      const e = document.createElement('span'); e.className = 'label'; e.textContent = t('synced'); name.append(e);
    }
    const g = document.createElement('td'); g.className = 'date'; g.textContent = dateOrDash(p.created);
    const l = document.createElement('td'); l.className = 'date'; l.textContent = dateOrDash(p.last_used);
    const k = document.createElement('td');
    const b = document.createElement('button'); b.className = 'small danger'; b.textContent = t('Delete');
    b.addEventListener('click', async () => {
      if (!confirm(t("Delete passkey '{n}'?", { n: p.name }))) return;
      try { await api('DELETE', `/api/passkeys/${encodeURIComponent(p.id)}`); showNotice('ok', t('Deleted.')); loadMe(); }
      catch (e) { showNotice('error', e.message); }
    });
    k.append(b);
    tr.append(name, g, l, k);
    tb.append(tr);
  }
}

// What 'auto' chooses comes from the server ([models.auto] of its configuration).
function showAutoTiers() {
  const [a, b, c] = site.autoTiers.map((x) => `${catalogLabel(x.model) || x.model} · ${t(EFFORT_NAMES[x.effort])}`);
  $('auto-explanation').textContent = c ? t('Auto picks per message: {a} for short checks, {b} for questions and explanations, {c} for building and changing. Other models you always pick yourself. Default = what Claude Code picks itself.', { a, b, c }) : '';
}

// `only`: the settings to put back in their fields (all when left out), so that saving one choice keeps what was typed
// elsewhere and not saved yet (#605).
const checkbox = (id) => /** @type {HTMLInputElement} */ ($(id));
const SWITCHES = ['everything_free', 'unattended_plans'];
function showSettings(only) {
  if (!cfg) return; // not loaded yet (#859)
  const wanted = (k) => !only || only.includes(k);
  if (wanted('language')) $field('language').value = cfg.language;
  showAutoTiers();
  const on = cfg.mfa_on;
  const s = $('mfa-state');
  s.className = `notification ${on ? 'ok' : 'error'}`;
  s.textContent = t(on ? 'MFA is ON: a passkey is required after the password.' : 'MFA is OFF: only the password protects this interface, which has root on your whole network.');
  $('mfa-button').textContent = t(on ? 'Turn MFA off' : 'Turn MFA on');
  $('mfa-button').classList.toggle('danger', on);
  for (const k of ['session_hours_lan', 'session_hours_wg', 'compact_threshold', 'default_level', 'default_model']) if (wanted(k)) $field(k).value = cfg[k] ?? '';
  // automatic archiving, choices in days (0 = never) from data-dagen in instellingen.html
  for (const k of ['archive_after_days', 'archive_sub_after_days']) {
    const el = /** @type {HTMLSelectElement} */ ($(k));
    const before = el.value, filled = el.options.length > 0;
    el.replaceChildren(...el.dataset.days.split(',').map(Number).map((n) => new Option(n === 0 ? t('Never') : n === 1 ? t('After 1 day') : t('After {n} days', { n }), String(n))));
    el.value = wanted(k) || !filled ? String(cfg[k] ?? '') : before;
  }
  if (wanted('passkey_per_window')) $field('passkey_per_window').value = cfg.passkey_per_window;
  if (wanted('notifications')) $field('notifications-state').value = cfg.notifications || 'absent';
  for (const k of SWITCHES) if (wanted(k)) checkbox(k).checked = cfg[k] === true;
  showFixed();
}

// ---------- fixed rules: remove only ----------
function showFixed() {
  const el = $('fixed-list'); el.replaceChildren();
  const list = cfg.fixed_rules || [];
  if (!list.length) { el.append(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('No fixed rules: Claude asks for permission everywhere (except what a chat\'s level allows).') })); return; }
  for (const m of list) {
    const r = document.createElement('div'); r.className = 'button-row fixed-rule';
    const n = document.createElement('strong'); n.textContent = m;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'small danger'; b.textContent = t('Remove from list');
    b.addEventListener('click', async () => {
      if (!confirm(t('Remove the fixed rule for {m}? Claude will ask for permission there again.', { m }))) return;
      await keep({ fixed_rules: list.filter((x) => x !== m) });
    });
    r.append(n, b); el.append(r);
  }
}

// ---------- MCP servers: status, on/off, test ----------
const MCPSTATUS = { connected: 'connected', failed: 'did not work', 'needs-auth': 'needs sign-in', pending: 'connecting', disabled: 'off' };
async function loadMcp(servers = null) {
  if (!servers) { try { servers = await api('GET', '/api/mcp'); } catch (e) { showNotice('error', e.message); return; } }
  const el = $('mcp-list'); el.replaceChildren();
  if (!servers.length) el.append(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('No MCP servers configured.') }));
  for (const s of servers) {
    const r = document.createElement('div'); r.className = 'planning mcp' + (s.on ? '' : ' off');
    const head = document.createElement('div'); head.className = 'planning-head';
    const n = document.createElement('strong'); n.textContent = s.name;
    const w = document.createElement('span'); w.className = 'sub'; w.textContent = ` · ${s.kind} · ${s.where}`;
    head.append(n, w);
    const st = document.createElement('div'); st.className = 'sub';
    const share = [];
    if (!s.on) share.push(t('Off for Steward'));
    if (s.conversation) share.push(t('Last chat: {s} ({t})', { s: t(MCPSTATUS[s.conversation.status] || s.conversation.status), t: dateOrDash(s.conversation.time) }));
    if (s.test) share.push(s.test.ok ? t('Test passed: {n} tools, {ms} ms ({t})', { n: s.test.tools, ms: s.test.ms, t: dateOrDash(s.test.time) }) : t('Test failed ({t}): {f}', { t: dateOrDash(s.test.time), f: s.test.error }));
    if (!share.length) share.push(t('Not tested yet.'));
    st.textContent = share.join(' · ');
    const dot = document.createElement('span');
    const good = s.test ? s.test.ok : s.conversation ? s.conversation.status === 'connected' : null;
    dot.className = 'mcp-dot ' + (!s.on ? 'grey' : good === null ? 'grey' : good ? 'green' : 'red');
    n.before(dot);
    const k = document.createElement('div'); k.className = 'buttons';
    const button = (text, fn, className = 'small') => { const b = document.createElement('button'); b.type = 'button'; b.className = className; b.textContent = text; b.addEventListener('click', () => fn(b)); return b; };
    k.append(
      button(t('Test'), async (b) => {
        b.disabled = true; b.textContent = t('Testing...');
        try { const x = await api('POST', `/api/mcp/${encodeURIComponent(s.name)}/test`, {}); showNotice(x.ok ? 'ok' : 'error', x.ok ? t('{n}: connection OK, {t} tools.', { n: s.name, t: x.tools }) : t('{n}: test failed: {f}', { n: s.name, f: x.error })); loadMcp(x.servers); } catch (e) { showNotice('error', e.message); b.disabled = false; b.textContent = t('Test'); }
      }),
      button(t(s.on ? 'Turn off' : 'Turn on'), async () => {
        if (s.on && !confirm(t("Turn off MCP server '{n}'? Claude can then no longer use its tools in Steward.", { n: s.name }))) return;
        try { const x = await api('PATCH', `/api/mcp/${encodeURIComponent(s.name)}`, { on: !s.on }); showNotice('ok', t(s.on ? '{n} is off.' : '{n} is on.', { n: s.name })); loadMcp(x.servers); } catch (e) { showNotice('error', e.message); }
      }, s.on ? 'small danger' : 'small full'),
    );
    r.append(head, st, k); el.append(r);
  }
}

// ---------- notifications: Web Push per device ----------
const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
async function pushRegistration() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  return navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => navigator.serviceWorker.ready);
}
async function showPush() {
  const s = $('push-state');
  const reg = await pushRegistration().catch(() => null);
  if (!reg) { notification(s, 'error', t('This browser cannot receive notifications.')); $field('push-on').disabled = true; return; }
  const ab = await reg.pushManager.getSubscription();
  let info = null;
  try { info = await api('GET', '/api/push'); } catch { /* later */ }
  const n = info?.devices?.length || 0;
  const denied = typeof Notification !== 'undefined' && Notification.permission === 'denied';
  notification(s, ab ? 'ok' : denied ? 'error' : 'info', (ab ? t('Notifications are ON on this device.') : denied ? t('The browser blocks notifications for this site: allow them in the browser\'s site settings.') : t('Notifications are off on this device.')) + ' ' + t('Devices with notifications: {n}.', { n }));
  $('push-on').classList.toggle('hidden', !!ab);
  $('push-off').classList.toggle('hidden', !ab);
}
$('push-on').addEventListener('click', async () => {
  try {
    const reg = await pushRegistration();
    if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('Permission for notifications was not granted.'));
    const { key } = await api('GET', '/api/push');
    const ab = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
    const name = /Android|iPhone|Mobile/.test(navigator.userAgent) ? t('phone') : t('computer');
    await api('POST', '/api/push', { subscription: ab.toJSON(), name: `${name} (${new Date().toLocaleDateString(loc())})` });
    showNotice('ok', t('Notifications are on on this device.'));
  } catch (e) { showNotice('error', e.message); }
  showPush();
  dispatchEvent(new Event('steward:push-changed'));
});
$('push-off').addEventListener('click', async () => {
  try {
    const reg = await pushRegistration();
    const ab = await reg?.pushManager.getSubscription();
    if (ab) { await api('DELETE', '/api/push', { endpoint: ab.endpoint }); await ab.unsubscribe(); }
    showNotice('ok', t('Notifications are off on this device.'));
  } catch (e) { showNotice('error', e.message); }
  showPush();
  dispatchEvent(new Event('steward:push-changed'));
});
$('push-test').addEventListener('click', async () => {
  try { await api('POST', '/api/push/test', {}); showNotice('ok', t('Test notification sent to all devices with notifications.')); } catch (e) { showNotice('error', e.message); }
});
$('notifications-state').addEventListener('change', () => keep({ notifications: $field('notifications-state').value }));

// ---------- scheduled tasks ----------
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const LEVELNAME = { read: 'Reading free', ask: 'Strict', plan: 'Plan first' };
let plannings = [], edit = null;
/** @param {string} id @returns {HTMLInputElement} feat-11: typed lookup for the new form fields */
const field = (id) => /** @type {HTMLInputElement} */ ($(id));
function schema(p) {
  if (p.kind === 'interval') return t('every {n} hours', { n: p.hours });
  if (p.kind === 'once') return t('once at {u}', { u: p.at_local.replace('T', ' ') });
  const d = p.days.length === 7 ? t('every day') : DAYS.filter(([n]) => p.days.includes(n)).map(([, x]) => t(x)).join(', ');
  return t('{d} at {u}', { d, u: p.time });
}
async function loadPlannings() {
  try { plannings = await api('GET', '/api/plannings'); } catch (e) { showNotice('error', e.message); return; }
  dispatchEvent(new Event('steward:plannings-changed')); // the tasks an API key can start
  const el = $('planning-list'); el.replaceChildren();
  if (!plannings.length) el.append(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('No scheduled tasks yet.') }));
  for (const p of plannings) {
    const r = document.createElement('div'); r.className = 'planning' + (p.active ? '' : ' off');
    const head = document.createElement('div'); head.className = 'planning-head';
    const n = document.createElement('strong'); n.textContent = `⏰ ${p.name}`;
    const s = document.createElement('span'); s.className = 'sub';
    s.textContent = ` · ${schema(p)} · ${t(LEVELNAME[p.level])}${p.active ? '' : ' · ' + t('off')}${p.last ? ' · ' + t('last {t}', { t: dateOrDash(p.last) }) : ''}`;
    head.append(n, s);
    const o = document.createElement('div'); o.className = 'sub planning-assignment'; o.textContent = p.assignment;
    const k = document.createElement('div'); k.className = 'buttons';
    const button = (text, fn, className = 'small') => { const b = document.createElement('button'); b.type = 'button'; b.className = className; b.textContent = text; b.addEventListener('click', fn); return b; };
    k.append(
      button(t('Run now'), (ev) => whileOff(ev.currentTarget, async () => { try { const x = await api('POST', `/api/plannings/${p.id}/now`, {}); if (x.conversation) location.href = `/#g=${x.conversation}`; else showNotice('ok', t('Reminder sent.')); } catch (e) { showNotice('error', e.message); } })),
      button(t('Edit'), () => fillForm(p)),
      button(t(p.active ? 'Turn off' : 'Turn on'), async () => { await api('PATCH', `/api/plannings/${p.id}`, { active: !p.active }).catch((e) => showNotice('error', e.message)); loadPlannings(); }),
      button(t('Delete'), async () => { if (confirm(t("Delete scheduled task '{n}'?", { n: p.name }))) { await api('DELETE', `/api/plannings/${p.id}`).catch((e) => showNotice('error', e.message)); loadPlannings(); } }, 'small danger'),
    );
    if (p.last_conversation) { const a = document.createElement('a'); a.href = `/#g=${p.last_conversation}`; a.textContent = t('last chat'); a.className = 'small-link'; k.append(a); }
    r.append(head, o, k); el.append(r);
  }
}
// Typed text of the form of a scheduled task is only dropped after a question (#709): written counts what was typed in
// the name and the task, changes every change (to see whether something changed while a save ran).
let written = 0, filledAt = 0, changes = 0;
const formDirty = () => written !== filledAt && !$('planning-form').classList.contains('hidden');
for (const id of ['p-name', 'p-assignment']) $(id).addEventListener('input', () => { written++; });
for (const kind of ['input', 'change']) $('planning-form').addEventListener(kind, (e) => { if (/** @type {Element} */ (e.target).id !== 'p-template') changes++; });
addEventListener('beforeunload', (e) => { if (formDirty()) e.preventDefault(); });
function fillForm(p = null) {
  if (!leaveOk(formDirty())) return;
  filledAt = written;
  edit = p?.id || null;
  $field('p-template').value = '';
  $field('p-name').value = p?.name || ''; $field('p-assignment').value = p?.assignment || '';
  $field('p-kind').value = p?.kind || 'daily'; $field('p-time').value = p?.time || '07:00'; $field('p-hours').value = p?.hours || 24;
  $field('p-level').value = p?.level || 'read'; $field('p-model').value = p?.model || ''; $field('p-effort').value = p?.effort || '';
  /** @type {HTMLInputElement} */ ($('p-active')).checked = p ? !!p.active : true;
  field('p-quiet').checked = !!p?.quiet; field('p-notify').checked = !!p?.notify_only; field('p-at').value = p?.at_local || '';
  const days = p?.days || [0, 1, 2, 3, 4, 5, 6];
  const el = $('p-days'); el.replaceChildren();
  for (const [n, x] of DAYS) {
    const l = document.createElement('label'); l.className = 'checkmark day';
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: days.includes(n) }); c.dataset.day = String(n);
    l.append(c, document.createTextNode(' ' + t(x))); el.append(l);
  }
  showKind();
  $('planning-form').classList.remove('hidden'); $('p-new').classList.add('hidden');
  $('p-name').focus();
}
// The fields of the other kinds are off, not only hidden: an invalid one would block Save without a word (#861).
const showKind = () => {
  for (const k of ['daily', 'interval', 'once']) {
    const off = $field('p-kind').value !== k;
    $(`p-${k}`).classList.toggle('hidden', off);
    for (const f of /** @type {NodeListOf<HTMLInputElement>} */ ($(`p-${k}`).querySelectorAll('input, select'))) f.disabled = off;
  }
};
const closeForm = () => { $('planning-form').classList.add('hidden'); $('p-new').classList.remove('hidden'); edit = null; };
// Templates for new scheduled tasks. The site's own health report text (instructions_dir/health-report.md) replaces the generic one.
const TEMPLATES = {
  health: {
    name: 'Weekly health report', kind: 'daily', time: '09:00', days: [0], level: 'read', model: 'sonnet', effort: 'medium',
    assignment: 'Make the weekly health report of the network. ONLY read-only checks, change nothing, no restarts, do not start a backup or update. Bundle per machine in one action. Check: (1) backups (last backup per machine, older than 8 days or missing = attention, and the backup queue); (2) disk health (SMART); (3) available updates; (4) certificates that expire within 21 days; (5) disk space of all machines (> 85% = attention); (6) open problems in the monitoring. Answer briefly, in the user\'s language: start with "Attention:" and a list of what needs attention (one line per item, with machine and reason), then one line per category that is fine. If everything is in order, answer only: "All good." Do not show secrets.',
  },
  // feat-11 (#121): only fills the form; nothing runs until the user saves it (and it is saved inactive).
  geheugen: {
    name: 'Nightly memory tidy-up', kind: 'daily', time: '03:15', days: [0, 1, 2, 3, 4, 5, 6], level: 'plan', model: 'sonnet', effort: 'medium', quiet: true, active: false,
    assignment: 'Tidy up the memory notes. ONLY read, write nothing. Look at the notes changed since the previous run (at most the last 2 days) and the index. Report: (1) duplicates or notes that cover the same fact; (2) notes larger than about 4 KB or index lines longer than one line; (3) contradictions between notes or with the index; (4) links [[name]] to notes that do not exist and index lines without a file. For each finding propose the edit as a small diff, for the user to approve. Do not show secrets.',
  },
};
$('p-template').addEventListener('change', () => {
  const j = TEMPLATES[$field('p-template').value]; if (!j) return;
  if (!leaveOk(formDirty())) { $field('p-template').value = ''; return; }
  filledAt = written;
  $field('p-name').value = t(j.name); $field('p-assignment').value = (j === TEMPLATES.health && site.healthReport) || j.assignment; $field('p-kind').value = j.kind; $field('p-time').value = j.time;
  $field('p-level').value = j.level; $field('p-model').value = currentModelOf(j.model); $field('p-effort').value = j.effort;
  for (const c of $('p-days').querySelectorAll('input')) c.checked = j.days.includes(Number(c.dataset.day));
  field('p-quiet').checked = !!j.quiet; field('p-active').checked = j.active !== false;
  showKind();
});
$('p-kind').addEventListener('change', showKind);
$('p-new').addEventListener('click', () => fillForm());
$('p-cancel').addEventListener('click', closeForm);
$('planning-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = $('planning-form');
  const data = {
    name: $field('p-name').value, assignment: $field('p-assignment').value, kind: $field('p-kind').value, time: $field('p-time').value, hours: Number($field('p-hours').value),
    days: [.../** @type {NodeListOf<HTMLInputElement>} */ ($('p-days').querySelectorAll('input:checked'))].map((c) => Number(c.dataset.day)),
    level: $field('p-level').value, model: $field('p-model').value, effort: $field('p-effort').value, active: /** @type {HTMLInputElement} */ ($('p-active')).checked,
    at: field('p-at').value, quiet: field('p-quiet').checked, notify_only: field('p-notify').checked,
  };
  await whileOff(form, async () => {
    const sent = changes, id = edit;
    try {
      const r = id ? await api('PATCH', `/api/plannings/${id}`, data) : await api('POST', '/api/plannings', data);
      loadPlannings();
      if (changes !== sent) { if (!id && edit === null) edit = r.id; showNotice('ok', t('Saved; what you typed since is not saved yet.')); return; }
      showNotice('ok', t('Scheduled task saved.')); filledAt = written; closeForm();
    } catch (err) { showNotice('error', err.message); }
  });
});

async function loadMe() {
  try { me = await api('GET', '/api/me'); } catch (e) {
    // A restart of Steward (502) is not an ended session (#605); ask again when it passes (#859).
    if (notLoggedIn(e)) location.href = '/login'; else { showNotice('error', e.message); if (transient(e)) later('me', loadMe); }
    return;
  }
  showMe();
}

// ---------- tabs ----------
// #algemeen … #planning selects a tab; an old anchor (#passkeys, #vaste-regels, #meldingen, #mcp, #planningen,
// #chat) opens the tab it is in and scrolls to it. Without an anchor: the last used tab.
const TABS = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tabs .tab'))].map((b) => b.dataset.tab);
const TABKEY = 'steward-settings-tab';
function chooseTab(name, { address = true } = {}) {
  if (!TABS.includes(name)) name = TABS[0];
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tabs .tab'))) {
    const on = b.dataset.tab === name;
    b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
    if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  for (const p of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tab-panel'))) p.classList.toggle('hidden', p.dataset.tab !== name);
  try { localStorage.setItem(TABKEY, name); } catch { /* no storage */ }
  if (address) history.replaceState(null, '', `#${name}`);
}
function tabOffAddress() {
  const h = safeDecode(location.hash.slice(1));
  if (TABS.includes(h)) { chooseTab(h, { address: false }); return; }
  const el = h ? document.getElementById(h) : null;
  const panel = /** @type {HTMLElement} */ (el?.closest('.tab-panel'));
  if (panel) { chooseTab(panel.dataset.tab, { address: false }); el.scrollIntoView({ block: 'start' }); return; }
  let last = null; try { last = localStorage.getItem(TABKEY); } catch { /* no storage */ }
  chooseTab(last, { address: false });
}
for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tabs .tab'))) {
  b.addEventListener('click', () => { chooseTab(b.dataset.tab); scrollTo({ top: 0 }); });
  // Arrows left/right (and Home/End) switch tabs, as with ordinary tabs.
  b.addEventListener('keydown', (e) => {
    const i = TABS.indexOf(b.dataset.tab);
    const j = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i - 1 + TABS.length) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault(); chooseTab(TABS[j]); /** @type {HTMLElement} */ (document.querySelector(`.tabs .tab[data-tab="${TABS[j]}"]`)).focus();
  });
}
addEventListener('hashchange', tabOffAddress);
tabOffAddress(); // right away, so the page does not first show everything stacked

async function load() {
  await loadMe();
  cfg = await api('GET', '/api/settings');
  setSite(cfg.site);
  applySiteLanguage(cfg);
  if (me) showMe();
  // Parts that other scripts drew take over the language and date format of the site (#858).
  dispatchEvent(new Event('steward:language'));
  showSettings();
  $('time-zone').textContent = t('Times are in the time zone {z}.', { z: cfg.time_zone });
  showPush().catch(() => {}); loadMcp(); await loadPlannings();
  tabOffAddress(); // only scroll to an anchor (#vaste-regels ...) after loading: the lists are filled by then
}

async function keep(data) {
  try {
    const r = await api('PATCH', '/api/settings', data);
    cfg = r.settings;
    showSettings([...Object.keys(data), ...(r.changed || [])]);
    showNotice('ok', t(r.changed.length ? 'Saved.' : 'Nothing changed.'));
    return true;
  } catch (e) {
    if (cfg) showSettings(Object.keys(data)); // a refused choice does not stay on screen
    showNotice('error', e.message);
    return false;
  }
}

// Appearance: kept in localStorage (read synchronously by theme-boot.js, so there is no flash on load).
function prefValue(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
for (const [id, key, fallback] of [['theme', 'steward-theme', 'dark'], ['text-size', 'steward-text-size', '100']]) {
  const select = /** @type {HTMLSelectElement} */ ($(id));
  select.value = prefValue(key, fallback);
  select.addEventListener('change', () => {
    try { localStorage.setItem(key, select.value); } catch { /* no storage: applies until reload only */ }
    dispatchEvent(new Event('steward:theme-pref'));
  });
}

$('language').addEventListener('change', async () => {
  if (chooseLanguage($field('language').value)) {
    // Everything the scripts wrote themselves follows as well (#607).
    if (me) showMe();
    showSettings([]); showPush().catch(() => {}); loadMcp(); loadPlannings();
    dispatchEvent(new Event('steward:language'));
  }
  await keep({ language: $field('language').value });
});

// "Collapse turns" (#138) lives in this browser only; the chat page follows through the storage event.
const collapseBox = /** @type {HTMLInputElement} */ ($('collapse-turns'));
collapseBox.checked = collapseTurns();
collapseBox.addEventListener('change', () => setCollapseTurns(collapseBox.checked));
$('passkey_per_window').addEventListener('change', () => keep({ passkey_per_window: $field('passkey_per_window').value }));

const loaded = () => { if (!cfg) showNotice('error', t('The settings are not loaded yet. Try again in a moment.')); return !!cfg; };
const FREE_WARNING = 'WARNING: with "Everything free" Claude carries out every action without asking, with all rights it has on every machine it can reach. A mistake or a misleading text on a web page then has direct consequences. Allow this level on this Steward?';
for (const k of SWITCHES) {
  $(k).addEventListener('change', () => {
    const on = checkbox(k).checked;
    if (!loaded()) { checkbox(k).checked = false; return; }
    if (k === 'everything_free' && on && !confirm(t(FREE_WARNING))) { checkbox(k).checked = false; return; }
    keep({ [k]: on });
  });
}
$('form-session').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!loaded()) return; // empty fields would be saved as 0
  keep({ session_hours_lan: Number($field('session_hours_lan').value), session_hours_wg: Number($field('session_hours_wg').value) });
});

$('form-chat').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!loaded()) return;
  keep({
    default_level: $field('default_level').value,
    default_model: $field('default_model').value,
    compact_threshold: Number($field('compact_threshold').value),
    archive_after_days: Number($field('archive_after_days').value),
    archive_sub_after_days: Number($field('archive_sub_after_days').value),
  });
});

// ---------- MFA ----------
$('mfa-button').addEventListener('click', async () => {
  if (!loaded()) return;
  if (cfg.mfa_on) { $('mfa-off').classList.remove('hidden'); $('mfa-password').focus(); return; }
  try {
    const r = await api('POST', '/api/settings/mfa', { on: true });
    if (r.signedOut) { alert(t('MFA is on. You have to log in again with your passkey.')); location.href = '/login'; return; }
    cfg.mfa_on = true; showSettings([]); showNotice('ok', t('MFA is on.'));
  } catch (e) { showNotice('error', e.message); }
});
$('mfa-cancel').addEventListener('click', () => { $('mfa-off').classList.add('hidden'); $field('mfa-password').value = ''; });
$('mfa-confirm').addEventListener('click', async () => {
  if (!loaded()) return;
  try {
    await api('POST', '/api/settings/mfa', { on: false, password: $field('mfa-password').value });
    cfg.mfa_on = false; showSettings([]); showNotice('error', t('MFA is off.'));
    $('mfa-off').classList.add('hidden');
  } catch (e) { showNotice('error', e.message); }
  $field('mfa-password').value = '';
});

// ---------- passkeys ----------
$('button-add').addEventListener('click', async () => {
  $field('button-add').disabled = true;
  showNotice('info', t('Follow the steps of your browser...'));
  try {
    const options = await api('POST', '/api/passkey/enroll/options', {});
    const answer = await window.SimpleWebAuthnBrowser.startRegistration({ optionsJSON: options });
    await api('POST', '/api/passkey/enroll/check', { answer, name: $field('passkey-name').value });
    $field('passkey-name').value = '';
    showNotice('ok', t('Passkey added.'));
    loadMe();
  } catch (e) {
    showNotice('error', passkeyError(e));
  } finally {
    $field('button-add').disabled = false;
  }
});


translatePage();
linkNavigation();
linkMenu();
// A failed start (a restart of Steward) is tried again; until then the controls that need the settings wait (#859).
function start() {
  load().then(() => { if (failed && m.textContent === failed) notification(m, '', ''); failed = ''; }).catch((e) => {
    failed = e.message;
    showNotice('error', e.message);
    if (transient(e)) later('settings', start);
  });
}
let failed = '';
start();
