// Chat profiles (#125): a sidebar button opens a window with the user's profiles; "Start chat" makes a new chat with
// the profile (the server clamps level and rules to the user's role), and the current chat's settings can be saved as
// a profile. Export downloads JSON, import reads such a file. The server validates everything; this is only the form.
import { fixedText, t } from './language.js';
import { api } from './api.js';
import { registerEscape } from './commands.js';
import { whileOff } from './util.js';
import { $, act, showError, st } from './chat-core.js';

const LEVEL_LABEL = { plan: 'Plan first', ask: 'Strict', read: 'Reading free', all: 'Everything free' }; // the labels of the level menu
const profileNode = (tag, className, text) => Object.assign(document.createElement(tag), className ? { className } : {}, text != null ? { textContent: text } : {});
function actionButton(text, className, onClick) {
  const b = profileNode('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

// The window, built once; same classes as the other windows of the chat page.
const win = profileNode('div', 'window plain hidden');
win.id = 'profiles';
win.setAttribute('role', 'dialog'); win.setAttribute('aria-modal', 'true'); win.setAttribute('aria-labelledby', 'profiles-title');
const card = profileNode('div', 'window-card');
const head = profileNode('div', 'panel-head');
const title = fixedText(profileNode('h2'), 'Chat profiles'); title.id = 'profiles-title';
const close = actionButton('✕', 'icon close', () => closeProfiles());
fixedText(close, '', { 'aria-label': 'Close' });
head.append(title, close);
const note = fixedText(profileNode('p', 'sub'), 'A profile starts a new chat with your instructions, model, effort, level and machine rules. It never gives more rights than your own role.');
const content = profileNode('div'); content.id = 'profiles-content';
const status = profileNode('p', 'sub'); status.setAttribute('role', 'status');
const name = profileNode('input'); name.id = 'profile-name'; name.maxLength = 80; fixedText(name, '', { placeholder: 'Profile name' });
const prompt = profileNode('textarea'); prompt.id = 'profile-prompt'; prompt.rows = 3; prompt.maxLength = 8000; fixedText(prompt, '', { placeholder: 'Extra instructions for Claude (optional)' });
const file = profileNode('input'); file.type = 'file'; file.accept = 'application/json,.json'; file.className = 'hidden'; file.id = 'profile-file';
const actions = profileNode('div', 'row links');
actions.append(
  fixedText(actionButton('', 'choice', (e) => whileOff(e.currentTarget, saveCurrent)), 'Save current settings as profile'),
  fixedText(actionButton('', 'small', () => exportAll()), 'Export'),
  fixedText(actionButton('', 'small', () => file.click()), 'Import'),
);
card.append(head, note, content, fixedText(profileNode('h2'), 'New profile'), name, prompt, actions, status, file);
win.append(card);
document.body.append(win);
win.addEventListener('click', (e) => { if (e.target === win) closeProfiles(); });
registerEscape('dialogs', () => !win.classList.contains('hidden'), closeProfiles);

function closeProfiles() { win.classList.add('hidden'); }
const say = (text) => { status.textContent = text; };

export async function showProfiles() {
  win.classList.remove('hidden');
  say('');
  await load();
}

async function load() {
  content.replaceChildren(profileNode('p', 'sub', t('Loading...')));
  /** @type {any} */
  let list;
  try { list = await api('GET', '/api/chat-profiles'); } catch (e) { content.firstChild.textContent = e.message; return; }
  content.replaceChildren();
  if (!list.length) { content.append(profileNode('p', 'sub', t('No profiles yet.'))); return; }
  for (const p of list) {
    const r = profileNode('div', 'session');
    r.dataset.profile = String(p.id);
    const rules = Object.entries(p.rules || {}).map(([m, k]) => `${m}: ${t(k === 'free' ? 'free' : 'read-only')}`).join(', ');
    r.append(profileNode('div', 'name', p.name), profileNode('div', 'sub', [t(LEVEL_LABEL[p.level] || p.level), p.model || t('default model'), p.effort, rules].filter(Boolean).join(' · ')));
    if (p.prompt) r.append(profileNode('div', 'sub first', p.prompt));
    r.append(actionButton(t('Start chat'), 'choice', (e) => whileOff(e.currentTarget, () => start(p))), actionButton(t('Delete'), 'small', () => remove(p)));
    content.append(r);
  }
}

let starting = false; // one chat per tap, also for a second tap before the answer (#845)
async function start(p) {
  if (starting) return;
  starting = true;
  try {
    const x = await api('POST', `/api/chat-profiles/${p.id}/apply`, {});
    closeProfiles();
    $('sidebar')?.classList.remove('open');
    await act.open(x.id);
  } catch (e) { showError(e); } finally { starting = false; }
}

async function remove(p) {
  if (!confirm(t('Delete profile "{n}"?', { n: p.name }))) return;
  try { await api('DELETE', `/api/chat-profiles/${p.id}`); await load(); } catch (e) { say(e.message); }
}

// The settings of the open chat (or the defaults for a new one) plus the typed name and instructions.
async function saveCurrent() {
  if (!name.value.trim()) { say(t('Give the profile a name first.')); name.focus(); return; }
  /** @type {any} */
  let rules = {};
  if (st.conversation) {
    // Saving without the rules of this chat would store a profile without its machine rules and still say "Saved" (#852).
    try { const g = await api('GET', `/api/conversations/${st.conversation}?limit=1`); rules = JSON.parse(g.conversation.rules || '{}'); } catch (e) { say(t('Not saved: the machine rules of this chat could not be read ({e}).', { e: e.message })); return; }
    if (Array.isArray(rules)) rules = Object.fromEntries(rules.map((m) => [m, 'free']));
  }
  const body = { name: name.value.trim(), prompt: prompt.value, model: st.model || '', effort: st.effort || '', level: st.level, rules };
  try {
    const p = await api('POST', '/api/chat-profiles', body);
    say(p.clamped ? t('Saved; level or machine rules were lowered to what your role allows.') : t('Saved.'));
    name.value = ''; prompt.value = '';
    await load();
  } catch (e) { say(e.message); }
}

async function exportAll() {
  try {
    const doc = await api('GET', '/api/chat-profiles/export');
    const a = profileNode('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    a.download = 'steward-chat-profiles.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (e) { say(e.message); }
}

file.addEventListener('change', async () => {
  const f = file.files?.[0];
  file.value = '';
  if (!f) return;
  try {
    const r = await api('POST', '/api/chat-profiles/import', JSON.parse(await f.text()));
    say(t('{n} profile(s) imported.', { n: r.imported }) + (r.clamped ? ` ${t('{n} lowered to what your role allows.', { n: r.clamped })}` : ''));
    await load();
  } catch (e) { say(e instanceof SyntaxError ? t('That file is not JSON.') : e.message); }
});

// The sidebar button, right below "+ New chat".
const open = fixedText(actionButton('', 'small', () => showProfiles()), 'Chat profiles');
open.id = 'profiles-open';
$('new')?.after(open);
