// First **bold** phrase or heading of a reasoning text (#140). Pure: no DOM, so it is unit-tested.
const TITLE_MAX = 80;
const SCAN_LINES = 60;

export function thinkTitle(text) {
  const lines = String(text || '').split('\n', SCAN_LINES);
  for (const raw of lines) {
    const line = raw.trim();
    let title = '';
    if (line.startsWith('#')) title = line.replace(/^#+/, '').trim();
    else {
      const a = line.indexOf('**'), z = a < 0 ? -1 : line.indexOf('**', a + 2);
      if (z > a + 2) title = line.slice(a + 2, z).trim();
    }
    if (title) return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
  }
  return '';
}


// The title for a row: the bold phrase or heading, else the first sentence (summaries from the CLI have no markup).
export function thinkLabel(text) {
  const title = thinkTitle(text);
  if (title) return title;
  const first = String(text || '').trim().split(/(?<=[.!?])\s|\n/, 1)[0].trim();
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX - 1)}…` : first;
}
