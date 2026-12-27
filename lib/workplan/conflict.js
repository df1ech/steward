// #269: conflict handling when a changed wish clashes with work already done. Before the main chat steers an item,
// stops one or changes the plan because of a new wish, it calls workplan_edit op "conflicts" with the wish. This module
// compares the wish with the finished and running items (title, RESULT line, report file), names the items that may
// clash, lists what is known about undoing each one (an "undo: ..." part of the RESULT line, or an "Undo:" line in the
// report) and records a proposal that waits for the user's choice. While a proposal waits, every steer and plan change is
// refused (also after a restart: the state lives in wp_supervisor_log); stopping an item is always possible. A proposal
// belongs to the run it was made in: the next plan in the same chat does not wait for it. op "confirm" with the choice
// (undo | continue | cancel) ends the wait. Nothing here undoes anything: the undo steps are for the main chat, which
// still asks the user for every action. Missing undo info, or an action that cannot be undone (a delivery with
// steward-lever, an external API call, a push), is said explicitly: manual rollback is needed. Never throws.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { trimTrailing } from '../text.js';
import { oneLine, reportPath, withoutNumber } from './texts.js';

export const CHOICES = ['undo', 'continue', 'cancel'];
// Words that say nothing about the subject (English and Dutch), and the verbs every work item has.
const WISH_MAX = 2000;
const STOP_WORDS = new Set(`this that with from have will into when then than they them item items plan work should would could about after before
  again also only your their there here what which while does done not and the for are but can new now use via make made build write change
  test check please actually need want instead every some more most other first last next still just very well
  voor niet naar door over onder tussen tegen zonder omdat zodat maar want deze dit dat die daar hier waar welke alle alles iets niets meer
  minder veel weinig heel erg goed eerst laatst nog weer altijd nooit ook even graag moet moeten kan kunnen wordt worden werd zijn waren
  heeft hebben zou zouden wil willen gaat gaan komt komen maak maken gemaakt doen doet zet zetten bouw bouwen schrijf schrijven nieuw nieuwe
  punt punten werk werkplan klaar getest testen wijzig wijzigen toch niets mijn jouw onze haar zijn een van het uit bij met als dan toen`.split(/\s+/));
const UNDO_PART = /(?:^|[;·|—–]\s*|\.\s+)(?:undo|rollback|revert|terugdraaien)\s*[:=]\s*([^;|\n]+)/i;
const UNDO_LINE = /^[^\S\n\r\u2028\u2029]*(?:undo|rollback|terugdraaien)\s*[:=]\s*(.+)$/im;
const IRREVERSIBLE = /steward-lever|\bdelivered\b|\bgeleverd\b|\bpush(?:ed)?\b|forgejo-issue|\bcloses?d?\b|\bsent\b|\bdeploy|\binstalled\b|\bapi\b|\bexternal\b|\bmigrat|\bdeleted\b|\bverwijderd\b|\birreversible\b|\bonomkeerbaar\b/i;

const words = (t) => new Set((String(t || '').toLowerCase().match(/[a-z0-9_#.à-ÿ-]{4,}/g) || []).map((w) => trimTrailing(w, '.-')).filter((w) => w.length > 3 && !STOP_WORDS.has(w)));
// A word that names one thing: a file ("sort.js", "my_module") or a ticket ("#269").
const SPECIFIC = /[a-z0-9_-]\.[a-z][a-z0-9]{0,4}$|_|#\d/;
const CONTROL_LINE = /^(?:After|Na|Load|Last|Machines|Kind|Soort|Model|Effort):/i;
// The words the wish shares with an item; [] when they are too few to call it a possible clash: two subject words, one that
// names a file or ticket, a machine of the item, or one word that is at least half of a short title ("write docs").
export function overlap(wish, it) {
  const w = words(wish), title = words(it.title);
  const body = String(it.body || '').split('\n').filter((r) => !CONTROL_LINE.test(r)).join('\n');
  const common = [...words(`${it.title} ${it.line} ${body} ${String(it.report || '').slice(0, 4000)}`)].filter((x) => w.has(x));
  const said = ` ${String(wish).toLowerCase().replace(/[^a-z0-9.:-]+/g, ' ')} `;
  const machines = (it.machines || []).map((m) => String(m.name).toLowerCase()).filter((n) => n && n !== config.self.name.toLowerCase() && said.includes(` ${n} `));
  const inTitle = common.filter((x) => title.has(x)).length;
  return common.length >= 2 || machines.length || common.some((x) => SPECIFIC.test(x)) || (inTitle > 0 && inTitle * 2 >= title.size) ? [...common, ...machines] : [];
}

// What is known about undoing one item: { undo: string|null, irreversible: string|null }.
export function rollbackInfo(title, resultLine, report) {
  const line = String(resultLine || '');
  const undo = (line.match(UNDO_PART)?.[1] || String(report || '').match(UNDO_LINE)?.[1] || '').trim() || null;
  const marker = /^[^\S\n\r\u2028\u2029]*irreversible\s*[:=]\s*(.+)$/im.exec(String(report || ''))?.[1]?.trim();
  // A word in the title or result is only a hint: with a known undo ("Close the menu", undo: git revert) it says nothing.
  const hit = undo ? null : IRREVERSIBLE.exec(`${line} ${title || ''}`)?.[0];
  return { undo, irreversible: marker || (hit ? `the result mentions "${hit}"` : null) };
}

export function createConflicts(h, { logAction, actorName, lastConflict }) {
  const readReport = (run, n) => { try { return fs.readFileSync(reportPath(run.name, n), 'utf8'); } catch { return ''; } };

  // The proposal of this run that still waits for the user's choice, or null: the last conflict row decides.
  function pending(parent) {
    const run = h.runs.get(parent), row = run && lastConflict(parent, run.started);
    if (row?.action !== 'conflict' || row.outcome !== 'pending') return null;
    return /\bid=([0-9a-f]{8})/.exec(row.detail)?.[1] || null;
  }
  const blocker = (parent) => {
    const id = pending(parent);
    return id ? `A conflict proposal (${id}) waits for the user's choice: ask the user (undo / continue / cancel), then call workplan_edit op confirm. No steer or plan change until then; stopping an item stays possible.` : null;
  };

  function items(run) {
    const out = [];
    for (const p of run.open) {
      if (p.dropped) continue;
      const slot = run.slots.find((s) => s.current === p.number);
      const last = [...run.results].reverse().find((r) => r.number === p.number);
      if (!slot && !last) continue; // not started: nothing done yet that a wish could contradict
      const title = oneLine(withoutNumber(p.text.split('\n')[0]), 120);
      const report = readReport(run, p.number);
      out.push({ n: p.number, title, state: slot ? 'running' : last.outcome, sub: slot?.sub || last?.sub || '', line: slot ? '' : String(last.rule || ''), report, body: p.text, machines: p.machines });
    }
    return out;
  }

  function analyse(actor, parent, run, input) {
    const wish = String(input.wish || '').trim();
    if (wish.length > WISH_MAX) return { code: 400, ok: false, message: `The wish is ${wish.length} characters, more than the ${WISH_MAX} allowed; name the change more briefly.` };
    if (!wish) return { code: 400, ok: false, message: 'conflicts needs "wish" = the new wish of the user, in his or her words.' };
    const wanted = new Set((Array.isArray(input.points) ? input.points : []).map(Number).filter(Number.isInteger));
    const all = items(run);
    const hits = all.map((it) => {
      return { it, common: overlap(wish, it), forced: wanted.has(it.n) };
    }).filter((x) => x.forced || x.common.length);
    const id = crypto.createHash('sha256').update(`${parent}\0${wish}\0${Date.now()}`).digest('hex').slice(0, 8);
    if (!hits.length) {
      logAction(parent, '', 'conflict-clear', actorName(actor), `id=${id} wish: ${oneLine(wish, 150)}; no overlap with ${all.length} started item(s)`, 'clear');
      return { code: 200, ok: true, message: `No overlap found between the wish and the ${all.length} finished or running item(s) (compared title, RESULT line and report). Judge it yourself from the reports (workplan_subreport) if the wish may still contradict one; pass "points" to force items into the comparison. Otherwise you may go on; nothing waits.` };
    }
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
    const rows = hits.map(({ it, common }) => {
      const info = rollbackInfo(it.title, it.line, it.report);
      const manual = [];
      if (info.irreversible) manual.push(`cannot be undone automatically (${info.irreversible})`);
      if (!info.undo) manual.push('no undo info in its RESULT line or report');
      const undo = info.undo ? `undo: ${oneLine(info.undo, 200)}` : 'undo: unknown';
      const note = manual.length ? ` ⚠ MANUAL ROLLBACK NEEDED: ${manual.join('; ')}${info.irreversible ? '. Say so to the user; do not pretend this can be reverted' : '. Read the report and the diff and work out the undo steps with the user'}.` : '';
      return `- item ${it.n} [${it.state}] ${it.title}${it.state === 'running' ? ' (still running: stop/steer would change live work)' : ` — result: ${oneLine(it.line || '(none)', 200)}`}; ${undo}${note}${common.length ? ` (shared words: ${common.slice(0, 5).join(', ')})` : ''}`;
    });
    logAction(parent, '', 'conflict', actorName(actor), `id=${id} wish: ${oneLine(wish, 150)}; items ${hits.map((x) => x.it.n).join(', ')}`, 'pending');
    return { code: 200, ok: true, message: `Possible clash between the wish and work already started (proposal ${id}):\n${rows.join('\n')}\n\nNow: tell the user where the wish clashes and propose "undo" (revert the listed items, using the undo info above) or "continue" (keep the work, go on) or "cancel" (drop the wish). Do NOT steer or change the plan yet: that is refused until the user has chosen and you call workplan_edit op confirm with proposal ${id} and the choice.` };
  }

  function confirm(actor, parent, _run, input) {
    const id = pending(parent);
    const choice = String(input.choice || '');
    if (!id) return { code: 409, ok: false, message: 'No conflict proposal waits for a choice.' };
    if (String(input.proposal || '') !== id) return { code: 409, ok: false, message: `The proposal that waits is ${id}; pass it as "proposal".` };
    if (!CHOICES.includes(choice)) return { code: 400, ok: false, message: `"choice" must be the user's answer: ${CHOICES.join(' | ')}.` };
    logAction(parent, '', 'conflict-confirm', actorName(actor), `id=${id} choice=${choice}`, choice);
    const next = { undo: 'Undo chosen: carry out the undo steps of the listed items yourself (each action still asks the user); where the proposal said MANUAL ROLLBACK NEEDED, do that by hand with the user. Then make the plan change the wish needs.', continue: 'Continue chosen: keep the finished work; make the change the wish needs (steer, plan change) now.', cancel: 'Cancelled: the wish is dropped; change nothing.' }[choice];
    return { code: 200, ok: true, message: `Proposal ${id}: the user chose "${choice}". ${next}` };
  }
  return { analyse, confirm, blocker };
}
