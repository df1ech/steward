// Contrast of what is on screen (WCAG), for the browser tests: page.evaluate(lowContrast, [selectors]).
// In the page: every visible text element under `roots` whose contrast is below 4.5, with its colours.
export function lowContrast(roots) {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const page = parse(getComputedStyle(document.documentElement).backgroundColor);
  const canvas = page && page[3] === 1 ? page : parse(getComputedStyle(document.body).backgroundColor)?.[3] === 1 ? parse(getComputedStyle(document.body).backgroundColor) : [255, 255, 255, 1];
  const background = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] === 1) break; }
    }
    let bg = layers.length && layers[layers.length - 1][3] === 1 ? layers.pop() : canvas;
    for (const l of layers.reverse()) bg = over(l, bg);
    return bg;
  };
  const opacity = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
  // The elements that carry visible text, each once; disabled controls are exempt.
  const texts = new Map();
  for (const root of roots.flatMap((sel) => [...document.querySelectorAll(sel)])) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const n = walker.currentNode, el = n.parentElement;
      if (el && !texts.has(el) && n.textContent.trim()) texts.set(el, n.textContent.trim());
    }
  }
  const shownText = (el) => {
    const r = el.getBoundingClientRect();
    return r.width && r.height && !el.closest(':disabled, [aria-disabled="true"], script, style') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  const out = [];
  for (const [el, text] of texts) {
    const fg = shownText(el) && parse(getComputedStyle(el).color);
    if (!fg) continue;
    const bg = background(el);
    const shown = over([fg[0], fg[1], fg[2], fg[3] * opacity(el)], bg);
    const q = ratio(shown, bg);
    if (q < 4.5) out.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${text.slice(0, 24)}" ${q.toFixed(2)} fg ${shown.slice(0, 3).map(Math.round)} bg ${bg.slice(0, 3).map(Math.round)}`);
  }
  return { checked: texts.size, low: out };
}

// In the page: contrast of an icon that is drawn in the text colour of its button, against the button's own background.
export function iconContrast(sel) {
  const s = getComputedStyle(document.querySelector(sel));
  const lum = (c) => c.match(/[\d.]+/g).slice(0, 3).map((v) => Number(v) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [lum(s.color), lum(s.backgroundColor)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
