// ANSI SGR colours for tool output. Everything is built with textContent, never innerHTML, so output of a tool can
// not inject markup; colours are the --ansi-N variables of style.css (classes in chat.css), never literal colours.
// Built from the escape character code so no control character sits in a regex literal.
const ESC = String.fromCharCode(27), BEL = String.fromCharCode(7);
// A control sequence: parameters (also the private ones such as ?25), intermediates, one final character.
const CSI = new RegExp(`${ESC}\\[([\\x30-\\x3f]*)[\\x20-\\x2f]*([\\x40-\\x7e])|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}[()][0-9A-B]|${ESC}[=>78]`, 'g');

const fresh = () => ({ fg: null, bg: null, bold: false, dim: false, ul: false });

const FLAGS = { 1: ['bold', true], 2: ['dim', true], 4: ['ul', true], 22: ['bold', false], 24: ['ul', false] };

// Colour code → [target, index] for the 16 colours, or null.
function colourOf(c) {
  if (c >= 30 && c <= 37) return ['fg', c - 30];
  if (c >= 90 && c <= 97) return ['fg', c - 82];
  if (c >= 40 && c <= 47) return ['bg', c - 40];
  if (c >= 100 && c <= 107) return ['bg', c - 92];
  return null;
}

// The 16 colours are all there are (theme variables): another colour becomes the nearest of them.
function nearest(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 40) return max < 60 ? 0 : max < 140 ? 8 : max < 210 ? 7 : 15;
  const on = (v) => (v - min > (max - min) / 2 ? 1 : 0);
  return (on(r) | (on(g) << 1) | (on(b) << 2)) + (max > 200 ? 8 : 0);
}
const CUBE = [0, 95, 135, 175, 215, 255];
function of256(n) {
  if (n >= 0 && n <= 15) return n;
  if (n >= 232 && n <= 255) { const v = 8 + (n - 232) * 10; return nearest(v, v, v); }
  if (n >= 16 && n < 232) { const c = n - 16; return nearest(CUBE[Math.floor(c / 36)], CUBE[Math.floor(c / 6) % 6], CUBE[c % 6]); }
  return null;
}

// Extended colour (38/48 ; 5 ; n or ; 2 ; r ; g ; b). Returns how many extra codes it used.
function extended(state, target, codes, i) {
  if (codes[i + 1] === 5) { const n = of256(codes[i + 2]); if (n !== null) state[target] = n; return 2; }
  if (codes[i + 1] !== 2) return 0;
  const rgb = codes.slice(i + 2, i + 5);
  if (rgb.length === 3) state[target] = nearest(...rgb);
  return 4;
}

// The parameters as numbers. The colon form (38:2::r:g:b) is one parameter: it becomes the same list as with ';'.
function parameters(list) {
  return list.split(';').flatMap((p) => {
    const sub = p.split(':').map(Number);
    if (sub.length === 1) return sub;
    if (sub[0] !== 38 && sub[0] !== 48) return [sub[0]]; // e.g. 4:3, a kind of underline
    return sub[1] === 2 ? [sub[0], 2, ...sub.slice(-3)] : sub.slice(0, 3);
  });
}

// Applies one SGR parameter list to the state.
function sgr(state, codes) {
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i], colour = colourOf(c);
    if (c === 0) Object.assign(state, fresh());
    else if (FLAGS[c]) { state[FLAGS[c][0]] = FLAGS[c][1]; if (c === 22) state.dim = false; }
    else if (colour) state[colour[0]] = colour[1];
    else if (c === 39) state.fg = null;
    else if (c === 49) state.bg = null;
    else if (c === 38 || c === 48) i += extended(state, c === 38 ? 'fg' : 'bg', codes, i);
  }
}

// Text → [{ text, fg, bg, bold, dim, ul }]; every other escape sequence is dropped.
// A progress bar writes over its line with \r: only what was written last shows.
// One pass per line, no regex: a search for "anything, then \r" is quadratic on a long line (#699).
const lastWritten = (line) => {
  let end = line.length;
  while (end > 0 && line[end - 1] === '\r') end--;
  return end ? line.slice(line.lastIndexOf('\r', end - 1) + 1, end) : '';
};
const overwritten = (text) => (text.includes('\r') ? text.split('\n').map(lastWritten).join('\n') : text);

export function ansiRuns(input) {
  const text = overwritten(String(input));
  const runs = [], state = fresh();
  let last = 0;
  const push = (s) => { if (s) runs.push({ text: s, ...state }); };
  for (const m of text.matchAll(CSI)) {
    push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] === 'm' && !/[<=>?]/.test(m[1])) sgr(state, m[1] === '' ? [0] : parameters(m[1]));
  }
  push(text.slice(last));
  return runs;
}

export const stripAnsi = (text) => ansiRuns(text).map((r) => r.text).join('');

export function ansiFragment(text) {
  const frag = document.createDocumentFragment();
  for (const r of ansiRuns(text)) {
    const classes = [r.fg !== null && `a-fg-${r.fg}`, r.bg !== null && `a-bg-${r.bg}`, r.bold && 'a-b', r.dim && 'a-d', r.ul && 'a-u'].filter(Boolean);
    if (!classes.length) { frag.append(document.createTextNode(r.text)); continue; }
    const s = document.createElement('span'); s.className = classes.join(' '); s.textContent = r.text; frag.append(s);
  }
  return frag;
}
