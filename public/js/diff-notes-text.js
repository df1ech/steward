// Pure text part of the diff comments (#112): no DOM, so it is unit-tested.
// A fence longer than any run of backticks inside the quoted text, so a quoted line cannot close it early.
export function fenceFor(texts) {
  let longest = 0;
  for (const s of texts) for (const m of String(s).matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

// notes: [{ file, kind: '+'|'-'|' ', line, text }] → the message for Claude (a fenced quote per note, grouped by file).
export function buildNotesMessage(notes, heading) {
  const fence = fenceFor(notes.flatMap((n) => [n.line, n.text]));
  const byFile = new Map();
  for (const n of notes) byFile.set(n.file, [...(byFile.get(n.file) || []), n]);
  const out = [heading];
  for (const [file, list] of byFile) {
    out.push('', file);
    for (const n of list) out.push(`${fence}diff`, `${n.kind}${n.line}`, fence, n.text);
  }
  return out.join('\n');
}

