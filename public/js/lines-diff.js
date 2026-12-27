// Simple line diff for the work plan panel: longest common subsequence (LCS) on lines,
// after cutting away the equal start and end. No dependency. Too large for the table (> MAX cells): everything removed + everything added.
const MAX = 4_000_000;

// old, fresh: texts. Out: [{ s: ' ' | '-' | '+', r: line }].
export function lineDiff(old, fresh) {
  const a = String(old ?? '').split('\n'), b = String(fresh ?? '').split('\n');
  let begin = 0;
  while (begin < a.length && begin < b.length && a[begin] === b[begin]) begin++;
  let ea = a.length, eb = b.length;
  while (ea > begin && eb > begin && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const A = a.slice(begin, ea), B = b.slice(begin, eb);
  const n = A.length, m = B.length;
  const middle = [];
  if (n * m > MAX) {
    for (const r of A) middle.push({ s: '-', r });
    for (const r of B) middle.push({ s: '+', r });
  } else {
    // L[i][j] = length of the LCS of A[i..] and B[j..]
    const w = m + 1, L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { middle.push({ s: ' ', r: A[i] }); i++; j++; }
      else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) middle.push({ s: '-', r: A[i++] });
      else middle.push({ s: '+', r: B[j++] });
    }
    while (i < n) middle.push({ s: '-', r: A[i++] });
    while (j < m) middle.push({ s: '+', r: B[j++] });
  }
  return [...a.slice(0, begin).map((r) => ({ s: ' ', r })), ...middle, ...a.slice(ea).map((r) => ({ s: ' ', r }))];
}

// Only the changes with `rond` lines of context; long equal stretches become { s: '…', n: count }.
export function compact(diff, round = 3) {
  const keep = new Uint8Array(diff.length);
  diff.forEach((d, i) => { if (d.s !== ' ') for (let k = Math.max(0, i - round); k <= Math.min(diff.length - 1, i + round); k++) keep[k] = 1; });
  const out = [];
  for (let i = 0; i < diff.length; i++) {
    if (keep[i]) { out.push(diff[i]); continue; }
    let n = 0;
    while (i < diff.length && !keep[i]) { n++; i++; }
    i--;
    out.push({ s: '…', n });
  }
  return out;
}
