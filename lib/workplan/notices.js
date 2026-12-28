// The lines a running work plan writes in its main chat, as translation key plus values (lib/text.js): the chat keeps the
// English text, which Claude reads too; the page shows them in the language of the interface (#479).
import { config } from '../config.js';
import { fill, tk as tt, tl } from '../text.js';
import { LOCALE, MINUTE, formatLocal } from '../time.js';
import { OUTCOMES, millions, resultLine } from './texts.js';

const pct = (x) => `${Math.round(x * 1000) / 10}%`;
// Why an item waits: the limit, session and week now, expected session after the item, the deciding reset.
function waitReason(sw) {
  if (sw.window === 'seven_day') return tt('the week is at {w} (limit {l}); session {s}', { w: pct(sw.weekUtil), l: pct(config.limits.week_stop), s: pct(sw.util) });
  const values = { s: pct(sw.util), w: sw.weekUtil == null ? '' : tt(', week {p}', { p: pct(sw.weekUtil) }), l: pct(config.limits.session_stop) };
  if (sw.expected != null) return tt('session {s}{w}, expected {e} after this item (limit {l}; ~{m} M)', { ...values, e: pct(sw.expected), m: (sw.needed / 1e6).toFixed(1) });
  return tt('session {s}{w} (limit {l})', values);
}
// An item that starts after the reset of the 5-hour session or the week.
export function limitText(n, sw) {
  if (sw.held === 'restart') return tt('⏸ item {n} waits: a planned restart of Steward comes first. It starts by itself after the restart.', { n });
  if (sw.held === 'serial') return tt('⏸ item {n} waits: the usage limit allows one item at a time and another one is running. It starts by itself after that one.', { n });
  if (sw.held === 'room') return tt('⏸ item {n} waits: the running items are expected to fill the 5-hour session ({r}). It starts by itself when there is room.', { n, r: waitReason(sw) });
  const week = sw.window === 'seven_day', clock = { hour: '2-digit', minute: '2-digit' };
  if (sw.family) {
    return tt('⏸ item {n} waits: the weekly {m} limit is at {w} (limit {l}). It starts by itself after the reset ({t}).', { n,
      m: sw.family[0].toUpperCase() + sw.family.slice(1), w: pct(sw.util), l: pct(config.limits.week_stop), t: formatLocal(sw.reset, LOCALE, { weekday: 'short', ...clock }) });
  }
  return tt('⏸ item {n} is waiting for {w} (reset {t}): {r}. It starts by itself after the reset.', { n, w: week ? tt('the weekly reset') : tt('the new 5-hour session'),
    t: formatLocal(sw.reset, LOCALE, week ? { weekday: 'short', ...clock } : clock), r: waitReason(sw) });
}

// The result line of an item: its RESULT line, the reason it ended, or both. A fixed reason is its own key.
// → { rule: text, ruleV?: translation }
export function ruleValues(outcome, answer, reason) {
  const line = resultLine(answer), why = typeof reason === 'string' ? tt(reason) : reason, said = fill(why);
  if (line && (!said || outcome === 'done')) return { rule: line };
  const ruleV = !said ? tt('(no RESULT line)') : line ? tt('{a} – {b}', { a: why, b: line }) : why;
  return { rule: fill(ruleV), ruleV };
}
// The final line of an item: full = with what happens next in the chain, short = without (phone).
export function finalLine(run, { number, outcome, notRun, rule, retry, carryOn }) {
  const running = run.slots.map((s) => s.current).join(', ');
  const stops = running && !run.stopped ? tt('; the chain stops (item {l} is still finishing).', { l: running }) : tt('; the chain stops.');
  const next = outcome === 'done' || retry ? '' : carryOn ? tt('; the items that depend on it are skipped, the others continue.') : stops;
  const line = (t) => tt(OUTCOMES[outcome].line, { n: number, x: notRun ? tl([' (', notRun, ')'], '') : '', r: rule, t });
  return { full: line(next), short: line('') };
}

// Why a run ended: a translation, or the text "item 2 failed" (compared as text in rerun.js) per item.
const reasonOf = (reason) => (typeof reason !== 'string' ? reason : tl(reason.split(', ').map((x) => {
  const m = /^item (\d+) (failed|stopped|aborted)$/.exec(x);
  return m ? tt('item {n} {o}', { n: m[1], o: tt(m[2]) }) : tt(x);
})));
export function endText(run, how, reason) {
  const values = { w: run.name, f: run.file, r: reasonOf(reason) };
  if (how === 'done') return tt('Work plan "{w}" done.', values);
  return how === 'stopped' ? tt('Work plan "{w}" stopped; the remaining items stay open in {f}.', values) : tt('Work plan "{w}" aborted: {r}; the remaining items stay open in {f}.', values);
}

export const remText = (n, used, factor, estimate) => tt('■ item {n}: usage {u} is more than {f}× the estimate (~{e}); the sub-chat is being stopped (stop per plan is on).', { n, u: millions(used), f: factor, e: millions(estimate) });
export const hangText = (n, since) => tt('⚠ item {n}: a tool or background task has been running without any output for {m} minutes (limit {l}); it may be hanging. The plan keeps waiting; you can stop with the stop button.', { n, m: Math.round(since / MINUTE), l: config.limits.tool_hang_minutes });
export const quietText = (n, since) => tt('⚠ item {n}: no activity in the sub-chat for {m} minutes. The chain is still waiting; you can stop with the stop button.', { n, m: Math.round(since / MINUTE) });
