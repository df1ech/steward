// Claude CLI on the status page (#78), admin only: known-good and pinned version, recent versions, and the smoke test
// that marks the installed version good. The check line itself comes with the other checks (lib/status.js).
import { api, notification } from './api.js';
import { t } from './language.js';
import { $, dateTime } from './util.js';
import { place } from './login-sessions.js';
import { later, siteReady, transient } from './page-start.js';

function cliNode(tag, text, className) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

async function fill(section) {
  let r;
  // A failed question in between must not end the following of a run: the button would stay off (#856).
  try { r = await api('GET', '/api/cli-version'); } catch (e) {
    notification($('notification'), 'error', e.message);
    if (transient(e)) later('cli', () => fill(section));
    return;
  }
  const facts = section.querySelector('.facts');
  facts.textContent = t('Installed {v} · known good {g} · pinned {p} · guard {m}', { v: r.w?.v || '?', g: r.known_good || '–', p: r.pinned || '–', m: r.guard });
  // A run started elsewhere (another tab or admin, or before a reload) keeps the button off until it is done (#205).
  const run = section.querySelector('button');
  if (run && !run.dataset.busy) run.disabled = !!r.smoke_running;
  if (r.smoke_running) later('cli', () => fill(section));
  const list = section.querySelector('ul');
  list.replaceChildren(...(r.history || []).map((h) => cliNode('li', `${h.version}: ${h.smoke_ok === 1 ? t('smoke test passed') : h.smoke_ok === 0 ? t('smoke test failed: {r}', { r: h.smoke_reason || '?' }) : t('not smoke-tested')} (${dateTime(h.smoke_at || h.first_seen)})`)));
}

async function show() {
  await siteReady();
  let me;
  try { me = await api('GET', '/api/me'); } catch (e) { if (transient(e)) later('cli-me', show); return; }
  if (me.role !== 'admin') return;
  const section = cliNode('div');
  section.id = 'cli-version';
  const run = cliNode('button', t('Run the CLI smoke test'), 'small');
  run.type = 'button';
  run.addEventListener('click', async () => {
    if (run.disabled) return;
    run.disabled = true;
    run.dataset.busy = '1';
    try {
      const r = await api('POST', '/api/cli-version/smoke-test');
      notification($('notification'), r.good ? 'ok' : 'error', r.good ? t('Smoke test passed: {v}', { v: r.version }) : t('smoke test failed: {r}', { r: r.reason }));
    } catch (e) { notification($('notification'), 'error', e.status === 409 ? t('A smoke test is already running') : e.message); }
    delete run.dataset.busy;
    run.disabled = false;
    fill(section);
  });
  section.append(cliNode('h2', t('Claude CLI version')), cliNode('p', '', 'sub facts'), run, cliNode('ul'));
  place(section);
  fill(section);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true });
else show();
