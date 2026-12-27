// Thousands of loose *, _ or ~ (also mixed) in one paragraph make the Markdown parser take quadratic time: 30 kB froze the page for
// 12 seconds (#589). Code blocks do not count: their content is not parsed.
const MAX_MARKS = 1000; // at most about 0.2 s; the highest seen in 4500 real answers was 76 (#840)
const FENCE = /^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm;

export function tooSlow(text) {
  if (text.length <= MAX_MARKS) return false;
  return String(text).replace(FENCE, '\n\n').split(/\n[ \t]*\n/).some((p) => p.length > MAX_MARKS && (p.match(/[*_~]/g)?.length || 0) > MAX_MARKS);
}
