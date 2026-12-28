// Opening a work plan in a new chat: the summary and the start button, or (unattended plan) the start itself.
import { db, event } from '../db.js';
import { mask } from '../file.js';
import { unwrapLines, tk, tl, fill } from '../text.js';
import { LEVELS, LEVELTEXT, levelOf, rulesOf, fixedFor } from '../agent/rules.js';
import { read, planMachines } from './plan.js';
import { CUT, oneLine, withoutNumber } from './texts.js';
import { markOpened } from './status.js';
import { runsAlone } from './unattended.js';

// Open the work plan in a new chat (same level as the source, model auto) with a summary and the start button.
// source null = from the work plan panel: then the default level of a new chat. accessQuestion: the chat first shows
// the access popup (🔐), whose start button starts the plan; owner/noOpen as in h.agent.fresh().
/** @param {object} h @param {string | null} source @param {string} name @param {{ accessQuestion?: boolean, owner?: string, noOpen?: boolean }} [options] */
export function openNew(h, source, name, { accessQuestion = false, owner, noOpen } = {}) {
  const plan = read(name);
  const g = source == null ? {} : db.prepare('SELECT id FROM conversations WHERE id = ?').get(source);
  if (!g) throw new Error('Chat not found.');
  const lines = plan.context.split('\n');
  const head = lines[0]?.match(/^#\s+(?:(?:Work plan|Werkplan):\s*)?(.+)$/i)?.[1].trim();
  const title = mask(head || name);
  // A work plan chat always starts on auto with the default effort, regardless of the opening chat; the level goes along.
  // An unattended plan has no access or limit popup: it starts at once at the level of the chat it was opened from (or the
  // stricter one its "Level:" header asks for), unless that level and the rules do not allow what its open items need
  // (#226), or the header asks for more: then it waits for the access popup, with a line that says why (nobody would
  // answer the permission questions, so the items would fail one by one).
  const id = h.agent.fresh(source == null ? undefined : levelOf(source), 'auto', '', { owner, noOpen });
  const alone = accessQuestion && runsAlone(plan);
  const higher = alone && wantedLevel(h, id, plan.level);
  const gap = alone && !higher ? accessGap(plan, levelOf(id), rulesOf(id), fixedFor(source ?? id)) : [];
  const auto = alone && !higher && gap.length === 0;
  h.inheritOwner(id, source);
  h.agent.rename(id, title);
  markOpened(id, name); // so the chat knows its plan before the run exists (#47)
  const context = mask((head ? lines.slice(1) : lines).join('\n').trim()); // the items get the plan as it is, the chat text is masked
  const open = plan.points.filter((p) => !p.ready).length;
  const points = plan.points.map((p, i) => {
    const after = p.after?.length ? tk(' _(after {l})_', { l: p.after.join(', ') }) : p.after ? tk(' _(at once)_') : '';
    return tk('- {m} **{n}.** {t}{a}', { m: p.ready ? '✅' : '⬜', n: i + 1, t: oneLine(mask(withoutNumber(p.text.split('\n')[0])), CUT.plan), a: after });
  });
  const ctx = context ? tk('### Context\n\n{c}\n\n', { c: context.split(/\n\s*\n/).map(unwrapLines).join('\n\n') }) : '';
  const v = tk('## 📋 {t}\n\n{c}### Items ({o} open of {n})\n\n{p}\n\n_Plan file: `{f}`_', { t: title, c: ctx, o: open, n: plan.points.length, p: tl(points, '\n'), f: plan.file });
  h.agent.reportInConversation(id, fill(v), { workplan: name, summary: true, translate: v, ...(accessQuestion && !auto ? { accessQuestion: true } : {}) });
  sayAttended(h, id, name, plan);
  if (higher) {
    const v = tk('⚠ This plan asks for the permission level "{l}", more than this chat has. A plan file cannot raise the level: choose the access (🔐) to start it.', { l: tk(LEVELTEXT[plan.level]) });
    h.agent.reportInConversation(id, fill(v), { translate: v, workplan: name });
  }
  if (gap.length) {
    const v = tk('⚠ This plan runs unattended, but the access of this chat does not allow what its open items need: {m}. Every permission question would be denied, so it does not start by itself. Choose the access (🔐) to start it.', { m: tl(gap.map(gapText)) });
    h.agent.reportInConversation(id, fill(v), { translate: v, workplan: name });
  }
  if (!accessQuestion && source != null) h.report(source, tk('Work plan "{w}" opened in a new chat.', { w: name }), { chat: id });
  h.agent.emit('conversations', {});
  if (auto) startUnattended(h, id, name, plan);
  event('chat', `Work plan ${name} opened in new chat ${id} (source ${source ?? 'werkplanpaneel'})`);
  return { id };
}

// The plan asks to run unattended, but an admin has not allowed that.
function sayAttended(h, id, name, plan) {
  if (plan.unattended !== true || runsAlone(plan)) return;
  const v = tk('ℹ This plan asks to run unattended, but that is off (Settings → Security). It runs as a normal plan: questions wait for you.');
  h.agent.reportInConversation(id, fill(v), { translate: v, workplan: name });
}

// The level an unattended plan asks for: a stricter one is set at once; true = it asks for more than the chat has.
function wantedLevel(h, id, wanted) {
  const own = Math.max(LEVELS.indexOf(levelOf(id)), LEVELS.indexOf('ask')); // the items of a chat in plan mode run on Strict
  if (!LEVELS.includes(wanted)) return false; // no line, or one the start refuses with a lint error (#790)
  if (LEVELS.indexOf(wanted) > own) return true;
  if (LEVELS.indexOf(wanted) < own) h.agent.setLevel(id, wanted);
  return false;
}

// #226: the machines of the open items that the chat's level and rules would not let through without asking.
// Everything free: nothing. A write needs a 'free' rule (or a fixed rule); a read-only item also fits level read or a
// 'read' rule. An unknown machine name can get no rule, so it only fits Everything free.
export function accessGap(plan, level, rules = {}, fixed = []) {
  if (level === 'all') return [];
  return planMachines(plan, { stillOpen: true }).machines.filter((x) => {
    if (!x.known) return true;
    if (fixed.includes(x.name) || rules[x.name] === 'free') return false;
    return !(x.needed === 'read' && (level === 'read' || rules[x.name] === 'read'));
  }).map((x) => ({ name: x.name, needed: x.needed, known: x.known }));
}
const GAP_WORD = { unknown: '{n} (unknown machine name)', read: '{n} (read)', write: '{n} (write)' };
const gapText = (x) => tk(GAP_WORD[!x.known ? 'unknown' : x.needed === 'read' ? 'read' : 'write'], { n: x.name });
function startUnattended(h, id, name, plan) {
  const lim = h.limitOfPlan(plan);
  if (lim?.warning) h.report(id, tk('⚠ Probably not enough usage left for this whole plan. It starts anyway; a usage limit is waited out automatically.'));
  try { h.start(id, name); } catch (e) { h.report(id, tk('The unattended work plan could not start: {e}', { e: tk(e.message) })); }
}

