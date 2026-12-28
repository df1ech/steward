// Work plan files: reading and parsing the plan (items, Na/Last/Machines/Soort lines), the plan lint and ticking off.
import fs from 'node:fs';
import { machineValid } from '../target.js';
import { decimal } from '../text.js';
import { PLANS_DIR } from '../paths.js';
import { utf8Of, writeAtomic } from '../util.js';
import { config } from '../config.js';
import { hashText, withPlanLock } from './lock.js';
import { readForce } from './force.js';
import { checkProblems } from './check-lint.js';

const CONTEXT_MAX_CHARS = 24_000;
const STRAY_CHARS = 60, STRAY_SHOWN = 5, UNKNOWN_SHOWN = 5;
const ITEM_LINE = /^\s{0,3}[-*]\s+\[( |x|X)\]\s+(.*)$/;
// Plan files may still use the Dutch words (klein/middel/groot, bundel); they mean the same.
const LOAD_KIND = { small: 'small', medium: 'medium', large: 'large', klein: 'small', middel: 'medium', groot: 'large' };
function readLast(lines) {
  for (const r of lines) {
    const m = r.match(/^(?:Load|Last):\s*(small|medium|large|klein|middel|groot)\b(?:\s*\(\s*~?\s*([\d.,]+)\s*(?:[–-]\s*([\d.,]+)\s*)?M\s*\))?(?:\s*·\s*(bundle|subchat|bundel)\b)?/i);
    if (!m) continue;
    const estimate = m[2] ? Math.round(((decimal(m[2]) + decimal(m[3] ?? m[2])) / 2) * 1e6) || null : null;
    return { kind: LOAD_KIND[m[1].toLowerCase()], estimate, route: m[4] ? (m[4].toLowerCase() === 'subchat' ? 'subchat' : 'bundle') : null };
  }
  return null;
}
// "geen", "-", "start." …: no items. On the trimmed text with one \s*: the form /^\s*(…)?\s*\.?\s*$/ took minutes on a
// long run of blanks (three overlapping \s*).
export const noItems = (t) => /^(?:none|nothing|geen|niets|-|–|start)?\s*\.?$/i.test(t.trim());
// "Na: 2, 3", "Na: 1-4", "Na: punt 2 en 5", "Na: geen" / "Na: -" → list of item numbers. Any other form ("alle", "1 t/m 4",
// "12b", "4-1") → null: a guess would start items too early.
const ITEM_MAX = 999; // highest item number in a range (a larger one is a typo)
const AFTER_WORD = '(?:(?:items?|punt(?:en)?)\\s+)?', AFTER_NUMBER = '\\d+(?:\\s*[–-]\\s*\\d+)?';
const AFTER_FORM = new RegExp(`^${AFTER_WORD}${AFTER_NUMBER}(?:\\s*(?:,\\s*(?:en|and)\\s|,|\\ben\\s|\\band\\s)\\s*${AFTER_WORD}${AFTER_NUMBER})*$`, 'i');
export function afterNumbers(value) {
  const text = String(value).trim().replace(/\.$/, '');
  if (noItems(text)) return [];
  if (text.length > ITEM_MAX || !AFTER_FORM.test(text)) return null;
  const after = new Set();
  for (const [, a, b] of text.matchAll(/(\d+)(?:\s*[–-]\s*(\d+))?/g)) {
    const from = Number(a), to = Number(b ?? a);
    if (to < from || to > ITEM_MAX) return null;
    for (let n = from; n <= to; n++) after.add(n);
  }
  return [...after];
}
// → { after: list | null (no line), afterInvalid: the text that was not understood | null }.
function readAfter(lines) {
  for (const r of lines) {
    const m = r.match(/^(?:After|Na):\s*(.*)$/i);
    if (!m) continue;
    const after = afterNumbers(m[1]);
    return after ? { after, afterInvalid: null } : { after: [], afterInvalid: m[1].trim() };
  }
  return { after: null, afterInvalid: null };
}
// "Soort: code" = pure code item: the subchat starts without memory index/work rules, without WebSearch/WebFetch and
// with all MCP servers off. Default (no line or something else) 'beheer': memory, internet and MCP stay as always.
function readKind(lines) {
  for (const r of lines) {
    const m = r.match(/^(?:Kind|Soort):\s*(code|admin|beheer|troubleshoot)\b/i);
    if (m) return m[1].toLowerCase() === 'code' ? 'code' : 'admin';
  }
  return 'admin';
}
// Item line "Skills: claude-api, dataviz": the large skills this item may load without the question about their size.
function readSkills(lines) {
  const line = lines.find((r) => /^Skills?:/i.test(r));
  if (!line) return [];
  return line.slice(line.indexOf(':') + 1).split(',').map((s) => s.trim().replace(/^\//, '').replace(/\.$/, '')).filter((s) => s && !noItems(s));
}
// Header line "Unattended: yes|no" in the context (above the first item): yes = the run needs nobody (the supervisor in
// lib/workplan.js decides instead of asking). → true | false | 'invalid' (a value that is neither ja nor nee).
export function readUnattended(lines) {
  for (const r of lines) {
    const m = r.trim().match(/^(?:Unattended|Onbewaakt):\s*(.*)$/i);
    if (!m) continue;
    const v = m[1].trim().replace(/\.$/, '').toLowerCase();
    return v === 'yes' || v === 'ja' ? true : v === 'no' || v === 'nee' ? false : 'invalid';
  }
  return false;
}
// Header line "Level: strict | read-only free | everything free" (Niveau): the permission level the plan is meant for. Only
// a wish: the plan file can lower the level of the chat it starts in, never raise it (lib/workplan/open.js, the start
// popup). → 'ask' | 'read' | 'all' | null (no line) | 'invalid'.
const PLAN_LEVELS = { strict: 'ask', streng: 'ask', strikt: 'ask', 'read-only free': 'read', 'reading free': 'read', 'lezen vrij': 'read', 'everything free': 'all', 'alles vrij': 'all' };
export function readLevel(lines) {
  for (const r of lines) {
    const m = r.trim().match(/^(?:Level|Niveau):\s*(.*)$/i);
    if (!m) continue;
    const v = m[1].trim().replace(/\.$/, '').toLowerCase();
    return Object.hasOwn(PLAN_LEVELS, v) ? PLAN_LEVELS[v] : 'invalid';
  }
  return null;
}
// Header line "Retry at end: yes|no" (Opnieuw bij einde): yes = items that failed are started once more at the end of the
// run, one step higher, together with the items that wait for them. → true | false | 'invalid'.
export function readRetryAtEnd(lines) {
  for (const r of lines) {
    const m = r.trim().match(/^(?:Retry at end|Opnieuw bij einde):\s*(.*)$/i);
    if (!m) continue;
    const v = m[1].trim().replace(/\.$/, '').toLowerCase();
    return v === 'yes' || v === 'ja' ? true : v === 'no' || v === 'nee' ? false : 'invalid';
  }
  return false;
}
// Item line "Check: <command> @<machine>" (#115): Steward itself runs the command after the item reported success
// (lib/workplan/check-cmd.js decides whether it may). The machine after the last " @" is optional (default: this machine).
export function readCheck(lines) {
  for (const r of lines) {
    const m = r.trim().match(/^(?:Check|Controle):\s*(.*)$/i);
    if (!m) continue;
    const at = m[1].lastIndexOf(' @');
    const command = (at < 0 ? m[1] : m[1].slice(0, at)).trim();
    const machine = at < 0 ? null : m[1].slice(at + 2).trim() || null;
    return { command, machine };
  }
  return null;
}
// Header line "Worktree: <absolute repo path>" (#114): every item gets its own git worktree + branch of that repo.
// → path | null (no line) | 'invalid'. Only a path is accepted: it ends up in instructions for the sub-chat.
export function readWorktree(lines) {
  for (const r of lines) {
    const m = r.trim().match(/^Worktree:\s*(.*)$/i);
    if (!m) continue;
    const v = m[1].trim();
    return /^\/[\w@%+=:,./-]+$/.test(v) && !v.split('/').includes('..') ? v.replace(/\/+$/, '') || 'invalid' : 'invalid';
  }
  return null;
}
// "Machines: firewall, switch (read), <self.name>" → [{ name, read, known }]; no line → null. Unknown names stay
// with known:false (warning, not an error).
// t is trimmed, so the mark is anchored at the end without leading or trailing \s* (those made the regex quadratic on
// a long run of blanks; the .trim() on the name removes the blank before the mark).
const READ_ONLY_MARK = /\((?:(?:alleen|only)\s+)?(?:lezen|read)\)$/i;
function readMachines(lines) {
  for (const r of lines) {
    const m = r.match(/^Machines:\s*(.*)$/i);
    if (!m) continue;
    const machines = [];
    for (let t of m[1].split(',')) {
      t = t.trim().replace(/\.$/, '').trim();
      if (!t || /^(none|geen|-|–)$/i.test(t)) continue;
      const read = READ_ONLY_MARK.test(t);
      const name = t.replace(READ_ONLY_MARK, '').trim();
      if (!machines.some((x) => x.name === name)) machines.push({ name, read, known: machineValid(name) });
    }
    return machines;
  }
  return null;
}
// Summary for the popup: per machine what is needed (lezen|schrijven) and the items that touch it (numbers; only open
// items with stillOpen). A Machines line in the context counts for machines that are in no item at all.
export function planMachines(plan, { stillOpen = false } = {}) {
  const per = new Map(); const warnings = [];
  const note = (x, nr) => {
    if (!x.known && !warnings.some((w) => w.includes(`"${x.name}"`))) warnings.push(`Unknown machine name "${x.name}" in the Machines line`);
    const e = per.get(x.name) || { name: x.name, known: x.known, needed: 'read', points: [] };
    if (!x.read) e.needed = 'write';
    if (nr && !e.points.includes(nr)) e.points.push(nr);
    per.set(x.name, e);
  };
  let pointLines = 0;
  plan.points.forEach((p, i) => {
    if (!p.machines) return;
    pointLines++;
    if (stillOpen && p.ready) return;
    for (const x of p.machines) note(x, i + 1);
  });
  const above = readMachines(String(plan.context || '').split('\n').map((r) => r.trim()));
  for (const x of above || []) if (!per.has(x.name)) note(x, 0);
  return { estimated: pointLines > 0 || !!above, machines: [...per.values()], warnings,
    text: pointLines > 0 || above ? '' : 'no estimate in this plan' };
}

const nameOk = (n) => /^[\w.-]+$/.test(n || '') && !n.includes('..');

export function read(name) {
  if (!nameOk(name)) throw new Error('Invalid work plan name.');
  const file = `${PLANS_DIR}/${name}.md`;
  const text = fs.readFileSync(file, 'utf8');
  return { file, hash: hashText(text), ...parsePlan(text) };
}
// Lines that say nothing (a rule, a one-line HTML comment) may stand between the items.
const MEANINGLESS = /^(?:[-*_=\s]+|<!--.*-->)$/;
// Context = everything before the first checklist line; an item = "- [ ] / - [x]" plus the indented lines below it. stray =
// the other lines after the first item: they reach no sub-chat (the lint names them).
export function parsePlan(text) {
  const points = []; const context = []; const stray = [];
  for (const [i, r] of String(text).split('\n').entries()) {
    const m = r.match(ITEM_LINE);
    if (m) points.push({ ready: m[1] !== ' ', text: [m[2]] });
    else if (points.length && /^\s+\S/.test(r)) points.at(-1).text.push(r.trim());
    else if (!points.length) context.push(r);
    else if (r.trim() && !MEANINGLESS.test(r.trim())) stray.push({ line: i + 1, text: r.trim().slice(0, STRAY_CHARS) });
  }
  const above = context.join('\n').trim();
  return { context: above.slice(0, CONTEXT_MAX_CHARS), contextChars: above.length, stray, unattended: readUnattended(context), retryAtEnd: readRetryAtEnd(context), worktree: readWorktree(context), level: readLevel(context),
    points: points.map((p) => {
      const lines = p.text.slice(1);
      // force/proposal/forceWarnings: the item's "Model:"/"Effort:" lines (#307, #923; only approved lines force); a
      // warning does not block the plan (auto then).
      const { force, proposal, warnings } = readForce(p.text);
      return { ready: p.ready, text: p.text.join('\n'), last: readLast(lines), ...readAfter(lines), machines: readMachines(lines), kind: readKind(lines), check: readCheck(lines), skills: readSkills(lines),
        force, proposal, forceWarnings: warnings };
    }) };
}

// Text that no sub-chat would get: beyond the limit of the context, or not indented after the first item.
function lintLostText(plan, add) {
  if (plan.contextChars > CONTEXT_MAX_CHARS) add(0, `The context above the first item has ${plan.contextChars} characters; only the first ${CONTEXT_MAX_CHARS} reach the items. Shorten it or refer to a file.`);
  for (const s of plan.stray.slice(0, STRAY_SHOWN)) add(0, `Line ${s.line} ("${s.text}") is not indented and belongs to no item; indent it or move it above the first item.`);
  if (plan.stray.length > STRAY_SHOWN) add(0, `${plan.stray.length - STRAY_SHOWN} more line(s) after the first item are not indented.`);
}
// A number written in the item must be its place ("After:" counts places), and its first line must be unique (ticking off
// compares it).
const WRITTEN_NUMBER = /^[\s*_~`]*(\d+)([a-z]?)[.)](?=[\s*_]|$)/i;
function placesByTitle(plan) {
  const places = new Map();
  plan.points.forEach((p, i) => { const title = normalizeItem(p.text); places.set(title, [...(places.get(title) || []), i + 1]); });
  return places;
}
function lintTitle(p, num, places, add) {
  const w = p.text.match(WRITTEN_NUMBER);
  if (w && (Number(w[1]) !== num || w[2])) add(num, `The item is written as "${w[1]}${w[2]}" but is number ${num} in the file, and "After:" counts places; renumber the plan.`);
  const twin = places.get(normalizeItem(p.text)).find((x) => x !== num);
  if (twin) add(num, `The first line is the same as that of item ${twin}, so it cannot be ticked off; make the first lines different.`);
}

// Every open item needs "Na:", "Last:" (klein|middel|groot + estimate) and "Machines:"; "Na:" may only name existing
// item numbers (not itself) and must not form a cycle. → [{ point, message }]; empty = the plan is fine. Ticked items
// are not checked for the lines, but they count as existing targets.
export function lintPlan(plan) {
  const errors = [];
  const add = (point, message) => errors.push({ point, message });
  const n = plan.points.length;
  if (!n) add(0, 'The plan has no checklist items ("- [ ] ...").');
  if (plan.unattended === 'invalid') add(0, 'The "Unattended:" header must say yes or no.');
  if (plan.level === 'invalid') add(0, 'The "Level:" header must say strict, read-only free or everything free.');
  if (plan.retryAtEnd === 'invalid') add(0, 'The "Retry at end:" header must say yes or no.');
  if (plan.retryAtEnd === true && plan.unattended !== true && plan.points.some((p) => !p.ready)) add(0, '"Retry at end: yes" only works with "Unattended: yes"; remove one of the lines or add the other.');
  if (plan.worktree === 'invalid') add(0, 'The "Worktree:" header must be one absolute repository path (no spaces, no "..").');
  if (plan.points.some((p) => !p.ready)) lintLostText(plan, add);
  plan.points.forEach((p, i) => {
    const num = i + 1;
    if (p.ready) return;
    if (p.afterInvalid != null) add(num, `"After: ${p.afterInvalid.slice(0, 40)}" is not understood; use item numbers ("2, 3" or "1-4") or "none".`);
    else if (p.after == null) add(num, 'Missing "After:" line (use "After: none" if the item waits for nothing).');
    else {
      if (p.after.includes(num)) add(num, `"After:" names the item itself (${num}).`);
      for (const d of p.after.filter((x) => x < 1 || x > n).slice(0, UNKNOWN_SHOWN)) add(num, `"After:" names item ${d}, which does not exist (the plan has ${n} items).`);
    }
    if (!p.last) add(num, 'Missing or malformed "Load:" line (use "Load: small|medium|large (~N M) · bundle|subchat").');
    else if (!p.last.estimate) add(num, '"Load:" has no estimate (add "(~N M)").');
    if (p.machines == null) add(num, `Missing "Machines:" line (use "Machines: ${config.self.name}" or "Machines: none").`);
  });
  // Separate loops: they keep the item loop above within the complexity limit.
  const places = placesByTitle(plan);
  plan.points.forEach((p, i) => { if (!p.ready) lintTitle(p, i + 1, places, add); });
  plan.points.forEach((p, i) => {
    if (p.ready || !p.check) return;
    if (!p.check.command) add(i + 1, '"Check:" has no command (use "Check: <command> @<machine>").');
    for (const reason of checkProblems(p)) add(i + 1, `"Check:" can never run: ${reason}.`);
  });
  for (const v of cycleItems(plan)) add(v, `"After:" forms a cycle (item ${v} waits, directly or indirectly, for itself).`);
  return errors;
}
// Open items that wait, directly or indirectly, for themselves (edges to ticked or non-existing items are no problem).
function cycleItems(plan) {
  const n = plan.points.length;
  const deps = new Map(plan.points.map((p, i) => [i + 1, p.ready ? [] : (p.after || []).filter((d) => d >= 1 && d <= n && d !== i + 1)]));
  const state = new Map(); const inCycle = new Set();
  const walk = (v, stack) => {
    state.set(v, 1); stack.push(v);
    for (const d of deps.get(v) || []) {
      if (state.get(d) === 1) for (const x of stack.slice(stack.indexOf(d))) inCycle.add(x);
      else if (!state.get(d)) walk(d, stack);
    }
    stack.pop(); state.set(v, 2);
  };
  for (const v of deps.keys()) if (!state.get(v)) walk(v, []);
  return [...inCycle].sort((a, b) => a - b);
}
export const lintText = (text) => lintPlan(parsePlan(text));
export const lintMessage = (errors) => errors.map((e) => (e.point ? `item ${e.point}: ${e.message}` : e.message)).join(' | ');

// Text of an item as compared by tickOff: markdown marks and whitespace removed, case ignored, first line only.
export const normalizeItem = (t) => String(t ?? '').split('\n')[0].replace(/[*_`~\[\]]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

// Set the n-th checklist line to [x]. With `text` (the item text the caller started) the line must match it, after
// normalizing, and the text must occur only once in the plan; otherwise nothing is ticked and an error is thrown.
// Under the plan lock (lock.js), like every other writer of the plan, so a concurrent edit or Gemini review never loses it.
export function tickOff(file, number, text) {
  withPlanLock(file, () => {
    const lines = utf8Of(fs.readFileSync(file)).split('\n'); // never write back a damaged plan (#811)
    const items = [];
    lines.forEach((r, i) => { const m = ITEM_LINE.exec(r); if (m) items.push({ i, text: normalizeItem(m[2]) }); });
    const item = items[number - 1];
    if (!item) throw new Error(`item ${number} does not exist in the plan`);
    if (text !== undefined) {
      const want = normalizeItem(text);
      if (item.text !== want) throw new Error(`the text of item ${number} in the plan is not the text of the item that was run; not ticked`);
      if (items.filter((x) => x.text === want).length > 1) throw new Error(`the text of item ${number} occurs more than once in the plan; not ticked`);
    }
    lines[item.i] = lines[item.i].replace('[ ]', '[x]');
    // Temp file + rename: the plan editor reads and writes the same file, and a torn write would lose the plan.
    writeAtomic(file, lines.join('\n'));
  });
}
