// Settings → Notifications: the devices with their last delivery and last failure (#86) and the generic channels
// with a test and a dry run (#87). The channels themselves are set up in steward.toml; this only shows and tests them.
import { api } from './api.js';
import { t } from './language.js';
import { $, dateTime, makeEl } from './util.js';

const when = (x) => (x ? dateTime(x) : '–');
const failed = (e) => makeEl('p', 'sub error', t('Could not be loaded: {f}', { f: e.message }));

async function drawDevices() {
  const box = $('push-devices');
  if (!box) return;
  let info;
  try { info = await api('GET', '/api/push'); } catch (e) { box.replaceChildren(failed(e)); return; }
  box.replaceChildren();
  for (const d of info.devices || []) {
    const row = makeEl('div', 'planning');
    const head = makeEl('div', 'planning-head');
    head.append(makeEl('strong', null, d.name || t('device')), makeEl('span', 'sub', ` · …${d.end}`));
    const parts = [t('Last delivered: {t}', { t: when(d.last) })];
    if (d.failure && (!d.last || d.failureAt > d.last)) parts.push(t('Last failure ({t}): {f}', { t: when(d.failureAt), f: d.failure }));
    row.append(head, makeEl('div', d.failure && (!d.last || d.failureAt > d.last) ? 'sub error' : 'sub', parts.join(' · ')));
    box.append(row);
  }
}

function paintState(el, c) {
  const parts = [t('Events: {k}', { k: (c.kinds || []).join(', ') || '–' })];
  if (c.problem) parts.push(t('Not ready: {p}', { p: c.problem }));
  if (c.lastOk) parts.push(t('Last delivered: {t}', { t: when(c.lastOk) }));
  if (c.lastError) parts.push(t('Last failure ({t}): {f}', { t: when(c.lastErrorAt), f: c.lastError }));
  el.className = c.problem || (c.lastError && (!c.lastOk || c.lastErrorAt > c.lastOk)) ? 'sub error' : 'sub';
  el.textContent = parts.join(' · ');
}

function channelRow(c) {
  const row = makeEl('div', 'planning' + (c.enabled ? '' : ' off'));
  const head = makeEl('div', 'planning-head');
  head.append(makeEl('strong', null, c.id), makeEl('span', 'sub', ` · ${c.preset || '?'} · ${c.enabled ? t('on') : t('off')}`));
  const state = makeEl('div');
  paintState(state, c);
  const out = makeEl('pre', 'sub hidden');
  const buttons = makeEl('div', 'buttons');
  const test = makeEl('button', 'small', t('Send test'));
  const dry = makeEl('button', 'small', t('Dry run'));
  test.type = dry.type = 'button';
  const run = async (isDry) => {
    test.disabled = dry.disabled = true;
    try {
      const r = await api('POST', '/api/push/channels/test', { id: c.id, dry: isDry });
      out.textContent = isDry ? JSON.stringify(r.dry, null, 2) : (r.ok ? t('Test sent.') : t('Not sent: {r}', { r: r.reason || '?' }));
      out.classList.remove('hidden');
    } catch (e) { out.textContent = e.message; out.classList.remove('hidden'); }
    test.disabled = dry.disabled = false;
    // Only the status line: redrawing the row would wipe the result of the test (#445).
    if (!isDry) api('GET', '/api/push/channels').then((r) => { const now = r.channels?.find((x) => x.id === c.id); if (now) paintState(state, now); }).catch(() => {});
  };
  test.addEventListener('click', () => run(false));
  dry.addEventListener('click', () => run(true));
  buttons.append(test, dry);
  row.append(head, state, buttons, out);
  return row;
}

async function drawChannels() {
  const box = $('push-channels');
  if (!box) return;
  let r;
  try { r = await api('GET', '/api/push/channels'); } catch (e) { box.replaceChildren(failed(e)); return; }
  box.replaceChildren();
  if (!r.channels?.length) { box.append(makeEl('p', 'sub', t('No notification channels configured (steward.toml, [notify.channels.<id>]).'))); return; }
  for (const c of r.channels) box.append(channelRow(c));
}

addEventListener('steward:push-changed', drawDevices);
addEventListener('steward:language', () => { drawDevices(); drawChannels(); });
drawDevices();
drawChannels();
