// Where the streamed text of an answer can be split into a frozen part and a tail (pure, no DOM; see live-markdown.js).
// Length of the prefix of `text` that is safe to freeze: it ends after a blank line and no code fence is open there.
export function frozenEnd(text) {
  let pos = 0, end = 0, fence = null;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const complete = nl !== -1; // an unfinished last line is never frozen
    if (!complete) break;
    const line = text.slice(pos, nl);
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^\s*$/.test(line.slice(f[0].length))) fence = null; }
    else if (f) fence = f[1];
    else if (/^\s*$/.test(line)) end = nl + 1;
    pos = nl + 1;
  }
  return end;
}
