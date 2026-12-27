// The search of the Help: which sections of the manual hold all the words, the best first. Without the page, so that
// bin/test-help.mjs can run it. data = docs/manual/help/search.json: { chapters: [{ n, slug, title }], sections: [[chapter
// index, anchor, title, title of the section above, text]] }.
const SNIPPET_CHARS = 150, SNIPPET_LEAD = 40;
const TITLE_IS_QUERY = 100, WORD_IN_TITLE = 20, WORD_STARTS_TITLE = 10, WORD_ABOVE = 4, PHRASE_IN_TEXT = 8, COUNT_MAX = 5;

const count = (text, word) => { let n = 0; for (let i = text.indexOf(word); i >= 0 && n < COUNT_MAX; i = text.indexOf(word, i + word.length)) n++; return n; };

function score(title, above, text, words, query) {
  let points = title === query ? TITLE_IS_QUERY : 0;
  if (words.length > 1 && text.includes(query)) points += PHRASE_IN_TEXT;
  for (const w of words) {
    const inText = count(text, w);
    if (!inText && !title.includes(w) && !above.includes(w)) return 0;
    points += inText + (title.includes(w) ? WORD_IN_TITLE : 0) + (title.startsWith(w) ? WORD_STARTS_TITLE : 0) + (above.includes(w) ? WORD_ABOVE : 0);
  }
  return points;
}
// → { words, hits: [{ chapter, id, title, above, text }] }
export function rankSections(data, query) {
  const wanted = query.toLowerCase().replace(/\s+/g, ' ').trim(), words = [...new Set(wanted.split(' ').filter(Boolean))];
  if (!words.length) return { words, hits: [] };
  const hits = data.sections
    .map(([c, id, title, above, text]) => ({ chapter: data.chapters[c], id, title, above, text, points: score(title.toLowerCase(), above.toLowerCase(), text.toLowerCase(), words, wanted) }))
    .filter((h) => h.points > 0)
    .sort((a, b) => b.points - a.points); // stable: equal ones stay in the order of the manual
  return { words, hits };
}
// A piece of the text around the first word → [{ text, hit }]
export function snippetParts(text, words) {
  const lower = text.toLowerCase();
  const first = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), text.length);
  const from = first === text.length || first <= SNIPPET_LEAD ? 0 : text.lastIndexOf(' ', first - SNIPPET_LEAD) + 1;
  const piece = text.slice(from, from + SNIPPET_CHARS), low = piece.toLowerCase(), parts = [];
  if (from) parts.push({ text: '… ', hit: false });
  for (let at = 0; at < piece.length;) {
    const next = words.map((w) => ({ w, i: low.indexOf(w, at) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i || b.w.length - a.w.length)[0];
    if (!next) { parts.push({ text: piece.slice(at), hit: false }); break; }
    if (next.i > at) parts.push({ text: piece.slice(at, next.i), hit: false });
    parts.push({ text: piece.slice(next.i, next.i + next.w.length), hit: true });
    at = next.i + next.w.length;
  }
  if (from + SNIPPET_CHARS < text.length) parts.push({ text: ' …', hit: false });
  return parts;
}
