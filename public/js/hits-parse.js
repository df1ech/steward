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

// First non-flag word after rg/grep in a Bash command, if the command is a plain search; null otherwise.
export function bashPattern(command) {
  const words = [...String(command || '').matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const at = words.findIndex((w) => w === 'rg' || w === 'grep' || w === 'egrep');
  if (at !== 0) return null; // only a command that starts with the search: a pipeline's output is not path:line:text
  if (String(command).includes('|')) return null;
  for (let i = 1; i < words.length; i++) {
    if (words[i].startsWith('-')) { if (/^-[ABCme]$|^--(?:max-count|type|glob)$/.test(words[i])) i++; continue; }
    return words[i];
  }
  return null;
}

export function searchPattern(tool, input) {
  if (tool === 'Grep') return { pattern: input?.pattern, ignoreCase: !!input?.['-i'] };
  if (tool === 'Bash') { const p = bashPattern(input?.command); return p ? { pattern: p, ignoreCase: /\s-\w*i/.test(input.command) } : null; }
  return null;
}
export const isSearchTool = (tool, input) => tool === 'Glob' || tool === 'Grep' || (tool === 'Bash' && !!bashPattern(input?.command));

