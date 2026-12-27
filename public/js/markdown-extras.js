// Extras on rendered Markdown (called at the end of markdown() in chat-markdown.js, on the sanitized result):
// - GitHub-style callouts: a blockquote starting with [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION] gets a
//   class and a translated title. Only classes and text nodes are changed, never HTML built from the message.
// - Mermaid diagrams: a ```mermaid block is drawn when it comes into view, by the vendored Mermaid (loaded only then).
//   securityLevel 'strict' and no HTML labels; the drawing is shown as an <img> of the SVG, so nothing of it becomes
//   part of the page (no script, no event handler, no style that could reach the page) and the CSP stays as it is.
//   A message that is still streaming is not drawn; the finished message is.
import { t } from './language.js';

// Kind → [title, class]; the class names are spelled out so the CSS check (bin/test-leftovers.mjs) can see them.
const CALLOUTS = {
  NOTE: ['Note', 'callout-note'], TIP: ['Tip', 'callout-tip'], IMPORTANT: ['Important', 'callout-important'],
  WARNING: ['Warning', 'callout-warning'], CAUTION: ['Caution', 'callout-caution'],
};
const MARKER = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i;

export function callouts(el) {
  for (const quote of el.querySelectorAll('blockquote')) {
    const p = quote.firstElementChild;
    const first = p?.tagName === 'P' ? p.firstChild : null;
    const m = first?.nodeType === Node.TEXT_NODE ? first.textContent.match(MARKER) : null;
    if (!m) continue;
    const [title, className] = CALLOUTS[m[1].toUpperCase()];
    first.textContent = first.textContent.slice(m[0].length);
    if (!first.textContent && first.nextSibling?.nodeName === 'BR') first.nextSibling.remove();
    if (!p.textContent.trim() && !p.children.length) p.remove();
    quote.classList.add('callout', className);
    quote.prepend(Object.assign(document.createElement('p'), { className: 'callout-title', textContent: t(title) }));
  }
}

// ---------- Mermaid ----------
const MERMAID_SRC = '/static/vendor/mermaid/mermaid.min.js';
const MAX_SOURCE = 20_000; // characters; a bigger diagram stays code (drawing it would block the page)
const MAX_PER_MESSAGE = 10;
const CACHE_MAX = 50; // drawn diagrams kept by source: opening a chat again does not draw them again
const NEAR_VIEW = '300px';
const CONFIG = {
  startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false },
  maxTextSize: MAX_SOURCE, suppressErrorRendering: true,
};
// The diagram theme follows the page theme (data-theme): the dark mermaid theme is unreadable on the light page.
const mermaidTheme = () => (document.documentElement.dataset.theme === 'light' ? 'default' : 'dark');
let loading = null;
let seq = 0;
const cache = new Map();

function loadMermaid() {
  loading ||= new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement('script'), { src: MERMAID_SRC, async: true });
    s.addEventListener('load', () => {
      const mermaid = /** @type {any} */ (window).mermaid; // the global the vendored bundle sets
      try { mermaid.initialize({ ...CONFIG, theme: mermaidTheme() }); resolve(mermaid); } catch (e) { reject(e); }
    });
    s.addEventListener('error', () => { loading = null; s.remove(); reject(new Error('Mermaid did not load.')); });
    document.head.append(s);
  });
  return loading;
}

async function svgImage(source) {
  const theme = mermaidTheme();
  const key = `${theme}\n${source}`;
  if (cache.has(key)) return cache.get(key);
  const mermaid = await loadMermaid();
  mermaid.initialize({ ...CONFIG, theme });
  const { svg } = await mermaid.render(`mermaid-diagram-${++seq}`, source);
  // Mermaid sizes the root as width="100%" for inline use; an image needs its own size, so the viewBox size is set.
  const box = svg.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/);
  const width = Math.ceil(Number(box?.[1]) || 0), height = Math.ceil(Number(box?.[2]) || 0);
  const sized = width && height ? svg.replace(/^<svg([^>]*?) width="100%"/, `<svg$1 width="${width}" height="${height}"`) : svg;
  const drawn = { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`, width };
  cache.set(key, drawn);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return drawn;
}

function toolButton(text, title, fn) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'copy diagram-button', textContent: text, title });
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
  return b;
}

async function draw(pre) {
  if (!pre.isConnected || pre.closest('.live') || pre.dataset.diagram) return;
  const source = pre.querySelector('code')?.textContent || '';
  pre.dataset.diagram = 'busy';
  try {
    if (source.length > MAX_SOURCE) throw new Error('too big');
    const drawn = await svgImage(source);
    if (!pre.isConnected) return;
    const figure = Object.assign(document.createElement('figure'), { className: 'diagram' });
    const img = Object.assign(new Image(), { src: drawn.src, alt: t('Diagram'), className: 'diagram-img' });
    if (drawn.width) img.width = drawn.width;
    const sourceButton = toolButton(t('Source'), t('Show the source of the diagram'), () => {
      const hidden = pre.classList.toggle('hidden');
      img.classList.toggle('hidden', !hidden);
      sourceButton.textContent = t(hidden ? 'Source' : 'Diagram');
    });
    const bar = Object.assign(document.createElement('div'), { className: 'code-buttons diagram-buttons' });
    bar.append(sourceButton);
    if (figure.requestFullscreen) bar.append(toolButton('⛶', t('Full screen'), () => figure.requestFullscreen().catch(() => {})));
    figure.append(img, bar);
    pre.before(figure);
    pre.classList.add('hidden');
    pre.dataset.diagram = 'done';
  } catch {
    pre.dataset.diagram = 'failed';
    pre.title = t('This diagram could not be drawn; the source is shown.');
  }
}

// Theme change: drawn diagrams are redrawn in the new theme (the cache is keyed on theme + source).
if (typeof addEventListener === 'function') addEventListener('steward:theme', async () => {
  for (const pre of document.querySelectorAll('pre[data-diagram="done"]')) {
    const img = /** @type {HTMLImageElement} */ (pre.previousElementSibling?.querySelector?.('img.diagram-img'));
    if (!img) continue;
    try {
      const drawn = await svgImage(pre.querySelector('code')?.textContent || '');
      img.src = drawn.src; if (drawn.width) img.width = drawn.width;
    } catch { /* the old drawing stays */ }
  }
});

const watcher = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { watcher.unobserve(e.target); draw(e.target); }
  }, { rootMargin: NEAR_VIEW })
  : null;

export function diagrams(el) {
  const blocks = [...el.querySelectorAll('pre > code.language-mermaid')].slice(0, MAX_PER_MESSAGE).map((c) => c.parentElement);
  if (!blocks.length || !watcher) return;
  // After this task: by then the element is in the page, so a streaming message (.live) can be recognised.
  setTimeout(() => { for (const pre of blocks) if (pre.isConnected && !pre.closest('.live')) watcher.observe(pre); }, 0);
}

export function markdownExtras(el) {
  callouts(el);
  diagrams(el);
}
