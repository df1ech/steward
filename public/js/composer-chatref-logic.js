// "@chat" references in the composer (#99): pure helpers, no DOM, so node can test them.
export const MENU_MAX = 8;

// The @query before the caret: '@' at the start or after whitespace, then no whitespace. → { start, query } or null.
export function chatRefAt(value, caret) {
  // A backwards scan instead of a regex: linear in the typed text, whatever was pasted.
  const before = String(value).slice(0, caret);
  const STOP = new Set(['[', ']', '(', ')']);
  const blank = (ch) => ch.trim() === '';
  for (let i = before.length - 1; i >= 0; i--) {
    const c = before[i];
    if (c === '@') return i === 0 || blank(before[i - 1]) ? { start: i, query: before.slice(i + 1) } : null;
    if (blank(c) || STOP.has(c)) return null;
  }
  return null;
}

// Chats whose title contains every word of the query (case-insensitive), newest first as given; never the current chat.
export function filterChats(list, query, current = null) {
  const words = String(query).toLowerCase().split(/[\s_-]+/).filter(Boolean);
  return list
    .filter((c) => c && c.id !== current && typeof c.title === 'string' && words.every((w) => c.title.toLowerCase().includes(w)))
    .slice(0, MENU_MAX);
}

// [title](steward:chat/<id>): brackets in the title would break the link.
export const refLink = (chat) => `[${String(chat.title).replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim() || 'chat'}](steward:chat/${chat.id})`;

// Replaces the @query with the link and a trailing space. → { value, caret }
export function applyChatRef(value, at, caret, chat) {
  const link = `${refLink(chat)} `;
  return { value: value.slice(0, at.start) + link + value.slice(caret), caret: at.start + link.length };
}
