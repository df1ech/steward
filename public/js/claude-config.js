// Claude configuration page (admin): MCP servers add/import/remove, editor for commands/skills/agents and CLAUDE.md,
// read-only view of the effective hooks. The server checks everything again; this page only shows and asks.
import { api, notification, notLoggedIn } from './api.js';
import { t, translatePage } from './language.js';
import { linkNavigation } from './back.js';
import { linkMenu } from './menu.js';
import { $, dateTime, latest } from './util.js';
import { leaveOk } from './edit-guard.js';
import { siteReady } from './page-start.js';

const st = { tab: 'mcp', edit: null, dirty: false };
const turn = latest(); // the file in the editor now
// Inputs, text areas, selects and buttons by id, typed for value/readOnly/disabled.
const inputEl = (id) => /** @type {HTMLInputElement} */ (/** @type {unknown} */ ($(id)));
const tabButtons = () => /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-cc-tab]'));
const note = (kind, text) => notification($('notification'), kind, text);
const elem = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const ccButton = (label, onClick, cls = 'small') => { const b = elem('button', { type: 'button', className: cls, textContent: label }); b.addEventListener('click', onClick); return b; };
const empty = () => elem('li', { className: 'explanation', textContent: t('Nothing found.') });
const fail = (e) => { if (notLoggedIn(e)) location.href = '/login'; else note('error', e.message); };
const SCOPES = () => ({ user: t('user'), 'user-local': t('user (local)'), project: t('project'), local: t('local'), nested: t('nested'), managed: t('managed policy'), steward: t('Steward'), 'steward-local-model': t('Steward (local model)') });
const FLAGS = () => ({ 'can-approve': t('can approve a tool call'), 'all-tools': t('runs for every tool'), slow: t('may hold up every action') });

function showTab(name) {
  turn(); st.dirty = false; // an answer that is still under way belongs to what was closed
  st.tab = name;
  for (const b of tabButtons()) b.setAttribute('aria-selected', String(b.dataset.ccTab === name));
  for (const id of ['mcp', 'files', 'md', 'hooks']) $(`cc-${id}`).classList.toggle('hidden', id !== name);
  $('cc-edit').classList.add('hidden');
  ({ mcp: loadMcp, files: loadFiles, md: loadMd, hooks: loadHooks })[name]();
}

// ---------- MCP servers ----------
async function loadMcp() {
  let r;
  try { r = await api('GET', '/api/claude-config'); } catch (e) { fail(e); return; }
  $('cc-loads').textContent = r.stewardLoads ? t('Steward chats load these files too.')
    : t("Steward's own chats start without user settings: CLAUDE.md, skills, commands, agents and hooks here apply to Claude Code in the terminal, not to chats in Steward. MCP servers do apply to Steward chats.");
  $('cc-mcp-file').textContent = t('Servers are stored in {f} (user scope of Claude Code).', { f: r.mcpFile });
  const ul = $('cc-mcp-list'); ul.replaceChildren();
  for (const s of r.servers) {
    ul.append(elem('li', {}, elem('span', { className: 'name', textContent: s.name }), elem('span', { className: 'explanation', textContent: ` ${s.kind} · ${s.where}${s.on ? '' : ` · ${t('Off for Steward')}`} ` }),
      ccButton(t('Remove'), () => removeServer(s.name), 'small danger')));
  }
  if (!ul.children.length) ul.append(empty());
}

async function removeServer(name) {
  const typed = prompt(t("Remove MCP server '{n}' for Steward and Claude Code? Type its name to confirm.", { n: name }));
  if (typed === null) return;
  try { await api('POST', `/api/claude-config/mcp/${encodeURIComponent(name)}/remove`, { confirm: typed.trim() }); note('ok', t('{n} removed.', { n: name })); loadMcp(); } catch (e) { fail(e); }
}

function parsed() {
  try { return JSON.parse(inputEl('cc-mcp-json').value); } catch { note('error', t('That is not valid JSON.')); return null; }
}

function showPreviews(items, serverOf) {
  const ul = $('cc-mcp-preview-list'); ul.replaceChildren();
  for (const p of items) {
    const li = elem('li', {}, elem('span', { className: 'name', textContent: p.name }));
    if (!p.ok) li.append(elem('span', { className: 'explanation', textContent: ` ${p.error}` }));
    else {
      li.append(elem('code', { className: 'cc-command', textContent: p.command }));
      if (p.exists) li.append(elem('span', { className: 'explanation', textContent: ` ${t('A server with this name already exists.')}` }));
      else li.append(ccButton(t('Add'), () => addServer(p, serverOf(p.name)), 'small full'));
    }
    ul.append(li);
  }
  $('cc-mcp-preview').classList.remove('hidden');
}

async function addServer(p, server) {
  // Second confirmation, with the command once more in the question itself.
  if (!confirm(t("Add MCP server '{n}'? Every chat with it on starts:\n{c}", { n: p.name, c: p.command }))) return;
  try {
    await api('POST', '/api/claude-config/mcp', { name: p.name, server, confirm: p.confirm });
    note('ok', t('{n} added; testing the connection…', { n: p.name }));
    $('cc-mcp-preview').classList.add('hidden');
    loadMcp();
    const x = await api('POST', `/api/mcp/${encodeURIComponent(p.name)}/test`, {});
    note(x.ok ? 'ok' : 'error', x.ok ? t('{n}: connection OK, {t} tools.', { n: p.name, t: x.tools }) : t('{n}: test failed: {f}', { n: p.name, f: x.error }));
    loadMcp();
  } catch (e) { fail(e); }
}

async function checkServer() {
  const server = parsed();
  if (!server) return;
  try { showPreviews([{ ok: true, ...await api('POST', '/api/claude-config/mcp/preview', { name: inputEl('cc-mcp-name').value.trim(), server }) }], () => server); } catch (e) { fail(e); }
}

async function importServers() {
  const j = parsed();
  if (!j) return;
  const map = j.mcpServers || j;
  try { showPreviews((await api('POST', '/api/claude-config/mcp/import', { text: inputEl('cc-mcp-json').value })).servers, (n) => map[n]); } catch (e) { fail(e); }
}

// ---------- commands, skills, agents and CLAUDE.md: one editor ----------
const TEMPLATE = { command: '---\ndescription: \n---\n\n', skill: '---\nname: \ndescription: \n---\n\n', agent: '---\nname: \ndescription: \n---\n\n' };

const listingFiles = latest(), listingMd = latest(); // the list of the kind chosen last, not of the slowest answer (#861)
async function loadFiles() {
  const kind = inputEl('cc-kind').value, current = listingFiles();
  let r;
  try { r = await api('GET', `/api/claude-config/files/${kind}`); } catch (e) { if (current()) fail(e); return; }
  if (!current()) return;
  const ul = $('cc-file-list'); ul.replaceChildren();
  for (const x of r.entries) {
    const detail = [x.readOnly ? t('link, read only') : '', x.deleted ? t('deleted') : '', dateTime(x.changed)].filter(Boolean).join(' · ');
    ul.append(elem('li', {}, ccButton(x.name, () => openEdit({ mode: 'file', kind, name: x.name }), 'link'), elem('span', { className: 'explanation', textContent: ` ${detail}` })));
  }
  if (!ul.children.length) ul.append(empty());
}

async function loadMd() {
  const current = listingMd();
  let r;
  try { r = await api('GET', '/api/claude-config/claude-md'); } catch (e) { if (current()) fail(e); return; }
  if (!current()) return;
  const ul = $('cc-md-list'); ul.replaceChildren();
  for (const f of r.files) {
    const detail = [f.order ? `#${f.order}` : '', SCOPES()[f.scope] || f.scope, f.exists ? dateTime(f.changed) : t('does not exist yet'), f.editable ? '' : f.reason].filter(Boolean).join(' · ');
    const li = elem('li', {}, f.editable ? ccButton(f.path, () => openEdit({ mode: 'md', path: f.path }), 'link') : elem('span', { className: 'name', textContent: f.path }));
    li.append(elem('span', { className: 'explanation', textContent: ` ${detail}` }));
    ul.append(li);
  }
  if (r.truncated) ul.append(elem('li', { className: 'explanation', textContent: t('The folder is large: not every subfolder was searched.') }));
  if (!ul.children.length) ul.append(empty());
}

const editUrl = (e) => (e.mode === 'md' ? `/api/claude-config/claude-md/file?path=${encodeURIComponent(e.path)}` : `/api/claude-config/files/${e.kind}/${encodeURIComponent(e.name)}`);

async function openEdit(e) {
  const current = turn();
  st.edit = e; st.dirty = false;
  for (const id of ['mcp', 'files', 'md', 'hooks']) $(`cc-${id}`).classList.add('hidden');
  $('cc-edit').classList.remove('hidden');
  $('cc-edit-new-name').classList.toggle('hidden', !e.fresh);
  $('cc-edit-name').textContent = e.fresh ? t('New') : e.path || `${e.kind}: ${e.name}`;
  $('cc-edit-info').textContent = '';
  $('cc-edit-remove').classList.toggle('hidden', e.fresh || e.mode === 'md');
  // A masked file viewed earlier left the editor read-only; a new item must be writable again.
  inputEl('cc-edit-text').readOnly = false; inputEl('cc-edit-save').disabled = false;
  if (e.fresh) { inputEl('cc-edit-text').value = TEMPLATE[e.kind]; e.version = null; showVersions([]); $('cc-edit-new-name').focus(); return; }
  // Empty and locked until the right content is here: a slow answer must not end up in another file (#443).
  inputEl('cc-edit-text').value = ''; inputEl('cc-edit-text').readOnly = true; inputEl('cc-edit-save').disabled = true; showVersions([]);
  let r;
  try { r = await api('GET', editUrl(e)); } catch (x) { if (current()) fail(x); return; }
  if (!current()) return;
  showContent(e, r);
}

// What the server answered, in the editor.
function showContent(e, r) {
  e.version = r.version;
  const deleted = e.mode === 'file' && r.exists === false; // only its kept versions are left
  $('cc-edit-remove').classList.toggle('hidden', e.mode === 'md' || deleted);
  inputEl('cc-edit-text').value = r.text;
  inputEl('cc-edit-text').readOnly = Boolean(r.masked); inputEl('cc-edit-save').disabled = Boolean(r.masked);
  $('cc-edit-info').textContent = r.masked ? t('This contains something that looks like a secret: it is masked (***) and read-only here.')
    : r.refusals?.length ? t('Cannot be saved as it is: {r}', { r: r.refusals.join(' ') }) : deleted ? t('Deleted. Choose a version below to put it back.') : (r.exists === false ? t('This file does not exist yet; saving creates it.') : '');
  showVersions(r.versions || []);
}

function showVersions(list) {
  const s = $('cc-edit-versions');
  s.replaceChildren(...list.map((v) => elem('option', { value: v.id, textContent: v.time ? dateTime(v.time) : v.id })));
  const show = list.length > 0 && st.edit?.mode === 'file';
  s.classList.toggle('hidden', !show); $('cc-edit-restore').classList.toggle('hidden', !show);
}

async function saveEdit() {
  const e = st.edit;
  if (!e) return;
  if (e.fresh) {
    e.name = inputEl('cc-edit-new-name').value.trim();
    if (!e.name) { note('error', t('Give it a name.')); return; }
  }
  inputEl('cc-edit-save').disabled = true;
  const current = turn.peek(), sent = inputEl('cc-edit-text').value;
  try {
    const body = { text: inputEl('cc-edit-text').value, version: e.version ?? null, ...(e.mode === 'md' ? { path: e.path } : {}) };
    const r = await api('PUT', e.mode === 'md' ? '/api/claude-config/claude-md/file' : `/api/claude-config/files/${e.kind}/${encodeURIComponent(e.name)}`, body);
    e.version = r.version; e.fresh = false;
    note('ok', t('Saved. It applies to newly started Claude processes.'));
    if (!current()) return;
    st.dirty = inputEl('cc-edit-text').value !== sent;
    if (!st.dirty) { openEdit(e); return; }
  } catch (x) { fail(x); if (!current()) return; }
  inputEl('cc-edit-save').disabled = false;
}

async function removeEdit() {
  const e = st.edit;
  if (!e || !leaveOk(st.dirty) || !confirm(t("Delete '{n}'? Steward keeps the last version.", { n: e.name }))) return;
  try { await api('POST', `${editUrl(e)}/remove`, { version: e.version }); note('ok', t('Deleted.')); showTab('files'); } catch (x) { fail(x); }
}

async function restoreEdit() {
  const e = st.edit, id = inputEl('cc-edit-versions').value;
  // Typed text is in no version: ask for it first (#709).
  if (!e || !id || !leaveOk(st.dirty) || !confirm(t('Put this version back? The current content is kept as a version too.'))) return;
  const current = turn.peek(), sent = inputEl('cc-edit-text').value;
  try {
    await api('POST', `${editUrl(e)}/restore`, { id, version: e.version });
    note('ok', t('Version restored.'));
    if (current() && inputEl('cc-edit-text').value === sent) openEdit(e); // typed on meanwhile: that stays, saving then reports the change
  } catch (x) { fail(x); }
}

// ---------- hooks (read only) ----------
function hookRow(h) {
  const flags = h.flags.map((f) => FLAGS()[f] || f).join(', ');
  return elem('li', {}, elem('span', { className: 'name', textContent: `${h.event}${h.matcher ? ` (${h.matcher})` : ''}` }), elem('code', { className: 'cc-command', textContent: h.command }),
    elem('span', { className: flags ? 'explanation cc-flag' : 'explanation', textContent: flags ? ` ⚠ ${flags}` : '' }));
}

function sourceBlock(s) {
  const loads = s.steward ? t('loaded in Steward chats') : t('not loaded in Steward chats (terminal only)');
  const ul = elem('ul', { className: 'memory-list' }, ...s.hooks.map(hookRow));
  if (!s.hooks.length) ul.append(elem('li', { className: 'explanation', textContent: t('No hooks.') }));
  for (const f of s.findings) ul.append(elem('li', { className: 'explanation cc-flag', textContent: `⚠ ${f.message}` }));
  return [elem('h2', { textContent: `${SCOPES()[s.scope] || s.scope}` }), elem('p', { className: 'explanation', textContent: `${s.file} · ${loads}` }), ul];
}

async function loadHooks() {
  let r;
  try { r = await api('GET', '/api/claude-config/hooks'); } catch (e) { fail(e); return; }
  const box = $('cc-hooks-list');
  box.replaceChildren(...r.sources.filter((x) => x.exists).flatMap(sourceBlock));
  if (!box.children.length) box.append(elem('p', { className: 'explanation', textContent: t('No hooks.') }));
}

for (const b of tabButtons()) b.addEventListener('click', () => { if (leaveOk(st.dirty)) showTab(b.dataset.ccTab); });
$('cc-mcp-check').addEventListener('click', checkServer);
$('cc-mcp-import').addEventListener('click', importServers);
$('cc-kind').addEventListener('change', loadFiles);
$('cc-new').addEventListener('click', () => openEdit({ mode: 'file', kind: inputEl('cc-kind').value, name: '', fresh: true }));
$('cc-edit-save').addEventListener('click', saveEdit);
$('cc-edit-remove').addEventListener('click', removeEdit);
$('cc-edit-restore').addEventListener('click', restoreEdit);
$('cc-edit-close').addEventListener('click', () => { if (!st.dirty || confirm(t('Your changes will be lost. Go back anyway?'))) showTab(st.edit?.mode === 'md' ? 'md' : 'files'); });
$('cc-edit-text').addEventListener('input', () => { st.dirty = true; });
addEventListener('beforeunload', (e) => { if (st.dirty) e.preventDefault(); });

translatePage();
linkNavigation();
linkMenu();
siteReady().finally(() => showTab('mcp'));
