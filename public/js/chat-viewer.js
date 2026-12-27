// File viewer window.
import { t, loc } from './language.js';
import { api, fetchFile } from './api.js';
import { me } from './me.js';
import { $, errorText, size, st } from './chat-core.js';

// Read-only view of files and folders on the machine Steward runs on.
const LANGUAGE = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', bash: 'bash', yml: 'yaml', yaml: 'yaml', json: 'json', md: 'markdown', conf: 'ini', ini: 'ini', toml: 'ini', css: 'css', html: 'xml', xml: 'xml', service: 'ini', timer: 'ini', sql: 'sql', php: 'php', go: 'go', rs: 'rust', c: 'c', h: 'c', nft: 'bash', Dockerfile: 'dockerfile' };
// Only the newest request draws (#584): a slow or failed older one stays out.
let viewerSeq = 0, imageUrl = null;
function releaseImage() { if (imageUrl) URL.revokeObjectURL(imageUrl); imageUrl = null; }
export async function openFile(filePath) {
  const mine = ++viewerSeq;
  releaseImage();
  st.viewer = { filePath, text: null };
  $('viewer-path').textContent = filePath; $('viewer-info').textContent = t('Loading...');
  $('viewer-content').replaceChildren(); $('viewer').classList.remove('hidden');
  let r;
  try {
    if ((await me()).role === 'user') throw new Error('This needs the admin role.'); // errorText() translates it
    r = await api('GET', `/api/file?filePath=${encodeURIComponent(filePath)}`);
  } catch (e) { if (mine === viewerSeq) $('viewer-info').textContent = errorText(e); return; }
  if (mine !== viewerSeq) return;
  st.viewer = { filePath: r.filePath, text: r.text ?? null };
  const when = new Date(r.changed).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' });
  $('viewer-info').textContent = `${r.real ? `→ ${r.real} · ` : ''}${r.kind === 'map' ? t('{n} items', { n: r.items.length }) : size(r.size)} · ${t('modified {t}', { t: when })}${r.shortened ? ' · ' + t('first 1 MB shown') : ''} · ${t('read-only')}`;
  $('viewer-copy').classList.toggle('hidden', r.kind !== 'text');
  const target = $('viewer-content');
  target.replaceChildren();
  if (r.kind === 'map') {
    const ul = document.createElement('ul'); ul.className = 'folder-list';
    for (const it of r.items) {
      const li = document.createElement('li');
      const b = document.createElement('button'); b.type = 'button'; b.className = 'link';
      b.textContent = `${it.map ? '📁' : it.link ? '🔗' : '📄'} ${it.name}${it.map ? '/' : ''}`;
      b.addEventListener('click', () => openFile(`${r.filePath.replace(/\/$/, '')}/${it.name}`));
      const g = document.createElement('span'); g.className = 'sub'; g.textContent = it.size !== null ? size(it.size) : '';
      li.append(b, g); ul.append(li);
    }
    target.append(ul);
  } else if (r.kind === 'image') {
    const img = document.createElement('img'); img.alt = r.filePath; img.className = 'viewer-image';
    fetchFile(`/api/file?filePath=${encodeURIComponent(r.filePath)}&raw=1`).then((f) => {
      if (mine !== viewerSeq) { URL.revokeObjectURL(f.url); return; }
      imageUrl = f.url; img.src = f.url;
    }).catch(() => { img.alt = `⚠ ${r.filePath}`; });
    target.append(img);
  } else if (r.kind === 'binary') {
    target.append(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('Binary file: cannot be shown as text.') }));
  } else {
    const lines = r.text.split('\n');
    const wrap = document.createElement('div'); wrap.className = 'viewer-code';
    const lineNumbers = document.createElement('pre'); lineNumbers.className = 'numbers'; lineNumbers.textContent = lines.map((_, i) => i + 1).join('\n');
    const pre = document.createElement('pre'); const code = document.createElement('code'); code.textContent = r.text;
    const language = LANGUAGE[r.language] || LANGUAGE[r.language?.split('.').pop()];
    if (language && r.text.length < 300000 && window.hljs?.getLanguage?.(language)) { code.className = `language-${language}`; try { window.hljs.highlightElement(code); } catch { /* no problem */ } }
    pre.append(code); wrap.append(lineNumbers, pre); target.append(wrap);
  }
}
$('viewer-up').addEventListener('click', () => { const p = st.viewer?.filePath?.replace(/\/$/, ''); if (p && p.lastIndexOf('/') >= 0) openFile(p.slice(0, p.lastIndexOf('/')) || '/'); });
$('viewer-copy-path').addEventListener('click', () => navigator.clipboard?.writeText(st.viewer?.filePath || '').catch(() => {}));
$('viewer-copy').addEventListener('click', () => navigator.clipboard?.writeText(st.viewer?.text || '').catch(() => {}));
// Closing hides the window (several ways): the image is released then.
new MutationObserver(() => { if ($('viewer').classList.contains('hidden')) { viewerSeq++; releaseImage(); } }).observe($('viewer'), { attributes: true, attributeFilter: ['class'] });
