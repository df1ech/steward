// A work plan item that forces its model and/or effort (#307): the item lines "Model: <family|id> [effort] (approved)
// [- reason]" and "Effort: <level> (approved) [- reason]", and the per-item choice of the start popup. The result goes to
// auto.pointChoice, which puts it above its own choice. A line without the mark "(approved)" is only a proposal (#923):
// the item stays on auto and the popup shows the text. The mark is written by Claude after an explicit yes of the user, so
// it is an agreement, not a hard check. Invalid lines do not stop the plan: the item gets a warning and stays on auto.
import { tk as tt } from '../text.js';
import { FAMILIES, currentId, currentOf, labelOfModel, modelEntry, SELECTABLE } from '../model-catalog.js';
import { EFFORTS } from '../../public/js/shared-values.js';

const REASON_MAX = 160;
const LINE = /^(Model|Effort):(.*)$/i;
const DASHES = /^[—–-]+$/;
const APPROVED = /^\(approved\)$/i; // before the dash, so a reason that mentions it approves nothing
// A line that is meant as one but not read: behind a list dash or in bold, or with a blank before the colon (#742).
const NEAR = /^(?:[-*+>]\s+)?[*_`]{0,3}(Model|Effort)[*_`]{0,3}\s{0,4}:[*_`]{0,3}(.*)$/i;
export const POPUP_WHY = 'chosen in the start popup';

// "fable", "Opus", an id from the catalog (an old one → its successor, a date suffix → the base id), "auto" → '' (auto).
// → id | '' | null (unknown).
export function resolveModel(word) {
  const w = String(word || '').trim();
  if (!w) return null;
  if (w.toLowerCase() === 'auto') return '';
  if (FAMILIES.includes(w.toLowerCase())) return currentOf(w.toLowerCase()) || null;
  const entry = modelEntry(w);
  return entry ? currentId(entry.id) : null;
}
const resolveEffort = (word) => {
  const w = String(word || '').trim().toLowerCase();
  return w === 'auto' ? '' : EFFORTS.includes(w) ? w : null;
};

// Words of a line value with the reason after the first lone dash: "fable xhigh - security audit". Split on blanks, not
// with a regex over the whole value (a long run of blanks must stay linear).
function words(value) {
  const all = value.trim().split(/\s+/).filter(Boolean);
  const d = all.findIndex((w) => DASHES.test(w));
  const before = d < 0 ? all : all.slice(0, d);
  return { head: before.filter((w) => !APPROVED.test(w)), approved: before.some((w) => APPROVED.test(w)), reason: d < 0 ? '' : all.slice(d + 1).join(' ').slice(0, REASON_MAX) };
}
function modelLine(value) {
  const { head, approved, reason } = words(value);
  if (!head.length) return { warning: tt('the "Model:" line names no model; this item stays on auto') };
  if (head.length > 2) return { warning: tt('the "Model:" line has more than a model and an effort ("{t}"); this item stays on auto', { t: head.join(' ').slice(0, 60) }) };
  const model = resolveModel(head[0]);
  if (model === null) return { warning: tt('unknown model "{t}" in the "Model:" line (use {l} or a model id); this item stays on auto', { t: head[0].slice(0, 40), l: FAMILIES.join(', ') }) };
  const effort = head[1] === undefined ? '' : resolveEffort(head[1]);
  if (effort === null) return { warning: tt('unknown effort "{t}" in the "Model:" line (use {l}); this item stays on auto', { t: head[1].slice(0, 20), l: EFFORTS.join(', ') }) };
  return { model, effort, reason, approved };
}
function effortLine(value) {
  const { head, approved, reason } = words(value);
  const effort = head.length === 1 ? resolveEffort(head[0]) : null;
  if (!effort) return { warning: tt('the "Effort:" line must name one of {l} ("{t}"); this item stays on auto', { l: EFFORTS.join(', '), t: head.join(' ').slice(0, 40) }) };
  return { effort, reason, approved };
}

// Lines that were meant as a Model or Effort line but are not read; read = the valid line per kind, which makes them moot.
function nearWarnings(lines, read) {
  return lines.flatMap((raw) => {
    const x = String(raw).trim();
    const n = LINE.test(x) ? null : x.match(NEAR), head = n ? words(n[2]).head : [];
    if (!head.length || head.length > 2) return []; // longer is a sentence about something else
    const k = n[1].toLowerCase() === 'model' ? 'Model' : 'Effort';
    return read[k] ? [] : [tt('a "{k}:" line is not read: it must start with "{k}:", without a list dash or bold', { k })];
  });
}

// The Model and Effort line together → { model, effort, why } | null.
function combine(m, e) {
  const model = m?.model || '', effort = m?.effort || e?.effort || '';
  if (!model && !effort) return null;
  return { model, effort, why: [m?.reason, e?.reason].filter(Boolean).join('; ') };
}
// Lines of an item (trimmed or not) → { force, proposal: { model, effort, why } | null, warnings: [{ s, w }, for tv() in
// the page] }. model/effort '' = auto. force = the approved lines, proposal = the others (never used for the run).
// The first Model line and the first Effort line count; an invalid line is ignored as a whole (auto) with a warning.
// The effort of a Model line takes precedence over an Effort line.
export function readForce(lines) {
  const warnings = [];
  let m = null, e = null;
  for (const raw of lines) {
    const x = String(raw).trim().match(LINE);
    if (!x) continue;
    const isModel = x[1].toLowerCase() === 'model';
    if (isModel ? m : e) continue;
    const r = isModel ? modelLine(x[2]) : effortLine(x[2]);
    if (r.warning) { warnings.push(r.warning); continue; }
    if (isModel) m = r; else e = r;
  }
  warnings.push(...nearWarnings(lines, { Model: m, Effort: e }));
  const pick = (approved) => combine(m?.approved === approved ? m : null, e?.approved === approved ? e : null);
  return { force: pick(true), proposal: pick(false), warnings };
}
export const withoutForceLines = (text) => String(text || '').split('\n').filter((r) => !LINE.test(r.trim())).join('\n');
export const forceOfText = (text) => readForce(String(text || '').split('\n')).force;

// The choice of the start popup per item ({ model: id|'' , effort: level|'' }) over the plan's own force. An unknown
// value is refused (the popup only offers valid ones). Same as the plan → the plan's force (with its reason).
export function chosenForce(choice, planForce) {
  if (!choice || typeof choice !== 'object') return planForce || null;
  const model = String(choice.model ?? ''), effort = String(choice.effort ?? '');
  if (model && !SELECTABLE.includes(model)) throw new Error(`Unknown model "${model.slice(0, 40)}".`);
  if (effort && !EFFORTS.includes(effort)) throw new Error(`Unknown effort "${effort.slice(0, 20)}".`);
  if (model === (planForce?.model || '') && effort === (planForce?.effort || '')) return planForce || null;
  return model || effort ? { model, effort, why: POPUP_WHY } : null;
}
// "Fable 5.2 · xhigh", "auto · high" for the panel and the popup.
export const forceLabel = (f) => (f ? `${f.model ? labelOfModel(f.model) : 'auto'}${f.effort ? ` · ${f.effort}` : ''}` : 'auto');
