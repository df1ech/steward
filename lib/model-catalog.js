// The one place that knows the Claude models Steward offers. A model change is an edit of CATALOG only: the server
// (auto choice, validation, migration) and the browser (selection lists, labels; sent through /api/settings) read it.
// Cost per turn comes from the CLI (total_cost_usd), so there is no price table to keep in step.

// rank: 1 = lightest. replacedBy: set on an old id that is still recognised (labels of old answers, history) but is no
// longer selectable; the stored choices of it are migrated to that id at start.
const CATALOG = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', family: 'fable', rank: 4 },
  { id: 'claude-opus-5-6', label: 'Opus 5.6', family: 'opus', rank: 3 },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', family: 'sonnet', rank: 2 },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', family: 'haiku', rank: 1 },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', family: 'fable', rank: 4, replacedBy: 'claude-fable-5-2' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', family: 'opus', rank: 3, replacedBy: 'claude-opus-5-6' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', family: 'sonnet', rank: 2, replacedBy: 'claude-sonnet-5-6' },
  { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', family: 'haiku', rank: 1, replacedBy: 'claude-haiku-5-5' },
];
export const FAMILIES = ['haiku', 'sonnet', 'opus', 'fable']; // light → heavy
export const familyLabel = (family) => family[0].toUpperCase() + family.slice(1);

const byId = new Map(CATALOG.map((m) => [m.id, m]));
// A model id as the CLI or the API reports it: without a context suffix like "[1m]".
const clean = (id) => String(id || '').replace(/\[.*\]$/, '');
// Exact catalog entry; an id with a date suffix (claude-sonnet-5-6-20270101) resolves to its prefix entry.
export function modelEntry(id) {
  const c = clean(id);
  if (!c) return null;
  return byId.get(c) || CATALOG.find((m) => c.startsWith(`${m.id}-`)) || null;
}
// Family of any id, also one that is not in the catalog (a newer model of a known family keeps working for rank/limit).
export const familyOf = (id) => modelEntry(id)?.family || FAMILIES.find((f) => clean(id).toLowerCase().includes(f)) || null;
// 1 (Haiku) … 4 (Fable); 0 = unknown (local model).
export const rankOf = (id) => modelEntry(id)?.rank || FAMILIES.indexOf(familyOf(id)) + 1;
// The selectable model of a family.
export const currentOf = (family) => CATALOG.find((m) => m.family === family && !m.replacedBy)?.id;
// A choice of the configuration ("sonnet/low") → { model, effort }.
export function choiceOf(text) {
  const [family, effort] = text.split('/');
  return { model: currentOf(family), effort };
}
// Selectable models, heavy → light (the order of the selection lists).
export const SELECTABLE = CATALOG.filter((m) => !m.replacedBy).map((m) => m.id);
// Label of any known id, also an old one; unknown ids stay as they are.
export const labelOfModel = (id) => modelEntry(id)?.label || id;
// The end of the chain of successors (old → newer → newest) in a Map of entries; the step limit stops a loop in damaged data.
export function followReplaced(entries, id) {
  let cur = id;
  for (let i = 0; i < entries.size && typeof cur === 'string'; i++) {
    const next = entries.get(cur)?.replacedBy;
    if (!next) break;
    cur = next;
  }
  return cur;
}
// Old id → the successor that can still be chosen; anything else unchanged.
export const currentId = (id) => followReplaced(byId, id);
export const RENAMED = Object.fromEntries(CATALOG.filter((m) => m.replacedBy).map((m) => [m.id, currentId(m.id)]));
// What the browser gets (GET /api/settings → site.models).
export const catalogForBrowser = () => CATALOG.map(({ id, label, family, rank, replacedBy }) => ({ id, label, family, rank, selectable: !replacedBy }));
