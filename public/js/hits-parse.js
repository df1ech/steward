// Parsing of search output (Grep/Glob/rg/grep -n) for the grouped view; no DOM, so it can be unit tested.
const HIT = /^(.+?):(\d+):(.*)$/;

// path:line:text lines → [{ path, rows: [{ line, text }] }]; a plain list of paths (Glob, files_with_matches) → [{ path, rows: [] }].
export function parseHits(text) {
  const lines = String(text).split('\n').filter((l) => l.trim() !== '');
  if (!lines.length) return null;
  const hits = lines.map((l) => HIT.exec(l));
  if (hits.every(Boolean) && hits.every((m) => m[1].includes('/') || m[1].includes('.'))) {
    const groups = new Map();
    for (const m of hits) { if (!groups.has(m[1])) groups.set(m[1], { path: m[1], rows: [] }); groups.get(m[1]).rows.push({ line: Number(m[2]), text: m[3] }); }
    return [...groups.values()];
  }
  // A path list: every line looks like one path (no ':' + digits, no spaces-only prose).
  if (lines.every((l) => /^[^\s:][^:]*$/.test(l) && (l.includes('/') || /\.\w+$/.test(l)))) return lines.map((path) => ({ path, rows: [] }));
  return null;
}

// Options whose value is the next word (or the rest of a cluster such as -tjs). Some letters differ: -r is "recursive"
// for grep and "replace" for rg.
const VALUE_SHORT = { grep: 'ABCmefdD', rg: 'ABCmefdgtTMEjr' };
const VALUE_LONG = /^--(?:after-context|before-context|context|max-count|type|type-not|type-add|glob|iglob|max-depth|max-columns|max-filesize|encoding|threads|replace|sort|color|colors|label|directories|devices|regexp|file)$/;

// What the option at words[i] says: { pattern } when it settles the question (null = the patterns are in a file),
// otherwise { skip } = the number of following words that are its value.
function longOption(words, i) {
  const [name, ...rest] = words[i].split('=');
  const value = rest.length ? rest.join('=') : null;
  if (name === '--file') return { pattern: null };
  if (name === '--regexp') return { pattern: value ?? words[i + 1] ?? null };
  return { skip: value === null && VALUE_LONG.test(name) ? 1 : 0 };
}
function shortOption(words, i, tool) {
  const w = words[i];
  const at = [...w].findIndex((c, n) => n > 0 && VALUE_SHORT[tool].includes(c));
  if (at < 0) return { skip: 0 };
  const rest = w.slice(at + 1);
  if (w[at] === 'f') return { pattern: null };
  if (w[at] === 'e') return { pattern: rest || (words[i + 1] ?? null) };
  return { skip: rest ? 0 : 1 };
}

// The pattern of a Bash command that is a plain rg/grep search; null otherwise.
export function bashPattern(command) {
  const words = [...String(command || '').matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const tool = ['rg', 'grep', 'egrep'].includes(words[0]) ? words[0].replace('egrep', 'grep') : null;
  if (!tool) return null; // only a command that starts with the search: a pipeline's output is not path:line:text
  if (String(command).includes('|')) return null;
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w === '--') return words[i + 1] ?? null;
    if (!w.startsWith('-') || w === '-') return w;
    const option = w.startsWith('--') ? longOption(words, i) : shortOption(words, i, tool);
    if ('pattern' in option) return option.pattern;
    i += option.skip;
  }
  return null;
}

export function searchPattern(tool, input) {
  if (tool === 'Grep') return { pattern: input?.pattern, ignoreCase: !!input?.['-i'] };
  if (tool === 'Bash') { const p = bashPattern(input?.command); return p ? { pattern: p, ignoreCase: /\s-\w*i/.test(input.command) } : null; }
  return null;
}
export const isSearchTool = (tool, input) => tool === 'Glob' || tool === 'Grep' || (tool === 'Bash' && !!bashPattern(input?.command));

