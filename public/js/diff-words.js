// Word-level difference of two changed lines: a token LCS marks only what really changed.
const TOKEN = /\s+|\w+|[^\w\s]/g;
const MAX_TOKENS = 300; // the LCS table is tokens², so long lines are not compared
const MAX_CHANGED = 0.6; // when more than this share changed, the lines are different lines: no word marks

const tokens = (s) => s.match(TOKEN) || [];

// → { a, b } with [text, changed] pieces per side, or null (too long, or too little in common to be worth marking).
export function wordMarks(a, b) {
  const x = tokens(a), y = tokens(b);
  if (!x.length || !y.length || x.length > MAX_TOKENS || y.length > MAX_TOKENS) return null;
  const n = x.length, m = y.length, w = m + 1, L = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  const ka = new Uint8Array(n), kb = new Uint8Array(m);
  let i = 0, j = 0, common = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { ka[i] = 1; kb[j] = 1; if (/\S/.test(x[i])) common++; i++; j++; } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++; else j++;
  }
  const words = Math.max(x.filter((s) => /\S/.test(s)).length, y.filter((s) => /\S/.test(s)).length);
  if (!words || 1 - common / words > MAX_CHANGED) return null;
  const pieces = (tok, keep) => {
    const out = [];
    tok.forEach((s, k) => { const changed = !keep[k]; if (out.length && out[out.length - 1][1] === changed) out[out.length - 1][0] += s; else out.push([s, changed]); });
    return out;
  };
  return { a: pieces(x, ka), b: pieces(y, kb) };
}
