// Pure helpers of the composer extras (#96 quote, #97 history, #98 mentions). No DOM access, so node tests can import them.

const QUOTE_MAX = 4000;

// A selection as a Markdown quote block ("> line"); capped so a select-all cannot flood the input field.
export function quoteBlock(text) {
  let s = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!s) return '';
  if (s.length > QUOTE_MAX) s = `${s.slice(0, QUOTE_MAX)}…`;
  return s.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
}

// Insert text at the caret; returns the new value and caret.
export function insertAt(value, caret, insert) {
  const at = Math.max(0, Math.min(caret ?? value.length, value.length));
  const before = value.slice(0, at), after = value.slice(at);
  const lead = before && !before.endsWith('\n') ? '\n\n' : '';
  const text = `${lead}${insert}\n\n`;
  return { value: before + text + after, caret: before.length + text.length };
}

// Up-arrow recall: cycles through earlier prompts of this chat (oldest..newest in `list`). The draft that was in the
// field is kept and restored by the last ArrowDown.
export function createHistory() {
  let index = -1, draft = '';
  return {
    active: () => index >= 0,
    up(current, list) {
      if (!list.length) return null;
      if (index < 0) { draft = current; index = list.length; }
      if (index === 0) return list[0];
      index -= 1;
      return list[index];
    },
    down(list) {
      if (index < 0) return null;
      index += 1;
      if (index >= list.length) { index = -1; const d = draft; draft = ''; return d; }
      return list[index];
    },
    reset() { index = -1; draft = ''; },
  };
}
// Whether ArrowUp/ArrowDown should recall history: only in an empty field or while browsing, caret at the edge, no modifiers.
export function historyWanted(e, value, start, end, browsing) {
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing) return false;
  if (start !== end) return false;
  if (browsing) return e.key === 'ArrowUp' ? !value.slice(0, start).includes('\n') : !value.slice(start).includes('\n');
  return e.key === 'ArrowUp' && value === '';
}

// The @-mention being typed at the caret: "@" at the start or after whitespace, then the query without spaces.
export function mentionAt(value, caret) {
  const m = /(^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}
export function applyMention(value, caret, mention, insert) {
  const before = value.slice(0, mention.start), after = value.slice(caret);
  const text = insert + (insert.endsWith('/') ? '' : ' ');
  return { value: before + text + after, caret: before.length + text.length };
}
// A query that names a local path ("/…", "~/…", "./…"): completed by the server from the allowlists.
export const isPathQuery = (q) => /^(\/|~\/|~$)/.test(q);
