// Markdown rendering with code highlighting, copy and run buttons.
import { t } from './language.js';
import { run } from './chat-send.js';
import { openFile } from './chat-viewer.js';
import { tooSlow } from './markdown-guard.js';
import { markdownExtras } from './markdown-extras.js';
import { attachmentLink } from './offered-file.js';
import { safeHtml } from './safe-html.js';

const COPIED_FLASH_MS = 1500;
export function copyButton(text, inline = false) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = `copy${inline ? ' inline' : ''}`;
  b.textContent = inline ? '⧉' : t('Copy'); b.title = t('Copy');
  b.addEventListener('click', async (e) => {
    e.preventDefault(); // inside a link (code in the link text) the click must not follow it (#590)
    e.stopPropagation();
    try { await navigator.clipboard.writeText(text); b.classList.add('done'); b.textContent = inline ? '✓' : t('Copied'); }
    catch { b.textContent = t('Failed'); }
    setTimeout(() => { b.classList.remove('done'); b.textContent = inline ? '⧉' : t('Copy'); }, COPIED_FLASH_MS);
  });
  return b;
}

// highlight = false: the growing tail of a live answer, drawn again every frame (#579).
export function markdown(el, text, { highlight = true } = {}) {
  // Text that would freeze the page in the Markdown parser is shown as it is (#589).
  const plain = tooSlow(text);
  el.classList.toggle('plain-text', plain);
  if (plain) { el.textContent = text; return; }
  safeHtml(el, text);
  for (const code of el.querySelectorAll('pre > code')) {
    const pre = code.parentElement;
    const language = [...code.classList].find((c) => c.startsWith('language-'))?.slice(9);
    if (highlight) { try { window.hljs.highlightElement(code); } catch { /* unknown language */ } }
    if (language) { const tag = document.createElement('span'); tag.className = 'language'; tag.textContent = language; pre.prepend(tag); pre.classList.add('with-language'); }
    // Button bar at the top right: 'Run' (shell only) and always 'Copy' next to it, never on top of each other.
    const bar = document.createElement('div'); bar.className = 'code-buttons';
    if (/^(bash|sh|shell|zsh|console|shell-session)$/.test(language || '')) {
      const v = document.createElement('button'); v.type = 'button'; v.className = 'copy run'; v.textContent = t('Run');
      v.title = t('Give this command to Claude; you first get the permission dialog with the target machine');
      v.addEventListener('click', (e) => { e.stopPropagation(); run(code.textContent.replace(/\n$/, '')); });
      bar.append(v);
    }
    bar.append(copyButton(code.textContent.replace(/\n$/, '')));
    pre.append(bar);
  }
  // Safety net: inline code also gets a copy button.
  for (const code of el.querySelectorAll('code')) {
    if (code.parentElement.tagName === 'PRE') continue;
    if (isPath(code.textContent)) { code.classList.add('path'); code.title = t('Open in the file viewer'); code.addEventListener('click', () => openFile(code.textContent.replace(/:\d+(:\d+)?$/, ''))); }
    code.after(copyButton(code.textContent, true));
  }
  // Links to an attachment download in this window (#225); every other link opens in a new tab.
  for (const a of el.querySelectorAll('a[href]')) { if (!attachmentLink(a)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } }
  markdownExtras(el); // callouts and diagrams, on the sanitized result
}

// An absolute path on Steward's machine (optionally followed by :line), e.g. /etc/hosts or ~/backups/x.md.
const isPath = (x) => /^(~\/|\/)[\w.@+\-/]*[\w/](:\d+(:\d+)?)?$/.test(x) && x.length > 2 && !x.includes('//')
  && (x.startsWith('~/') || x.indexOf('/', 1) > 0); // one part (/compact) is usually a command, not a path
