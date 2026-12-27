// Item check command (#115): "Check: <command> @<machine>" under a plan item. After the item reported success Steward runs
// the command itself; exit 0 = green (the item counts as done), anything else = red (the item fails, the output tail goes
// into the report and the existing retry on a stronger model applies).
// The command goes through the same read-only analysis as a Bash call of the item itself (lib/target/reads.js) with the
// level and machine rules of the item's sub-chat (lib/agent/approvals.js automaticDecision): whatever would make the item
// ASK (a write, ssh, $(…), a machine that is not in the item's Machines line, a strict level without a fitting rule) is red
// and is NOT run. A check must also be read-only at level "everything free": verifying must never change anything. Only this machine is supported; another machine is "skipped" (neither green nor red).
import { targetMachine } from '../target.js';
import { checkMachine, commandProblem, machineProblem } from './check-lint.js';
import { run as runProgram } from '../exec.js';
import { config } from '../config.js';
import { event } from '../db.js';
import { levelOf, ruleFits } from '../agent/rules.js';
import { MINUTE } from '../time.js';
import { tk as tt, tl } from '../text.js';

export const TAIL_CHARS = 4000;
export const CHECK_TIMEOUT_MS = 2 * MINUTE;
const OUT_MAX = 64_000;
const SAFE_ENV_KEYS = ['PATH', 'LANG', 'LC_ALL', 'TZ'];

// The command runs under `env -i` (no secrets of the Steward process) in "/", through the shared exec.js helper: this
// module has no child_process call of its own.
// Levels at which a read-only Bash call runs without asking (plan mode lets reading through too).
const SILENT_READ_LEVELS = new Set(['plan', 'read', 'all']);

const cleanEnv = () => SAFE_ENV_KEYS.filter((k) => process.env[k] != null).map((k) => `${k}=${process.env[k]}`);

// May this check run? → { run: true, machine } | { run: false, red: true, reason } (would ask) | { run: false, red: false, reason } (not supported).
// sub = the item's sub-chat (its level and rules decide, as for its own Bash calls); none = strict level, no rules.
export function decideCheck(check, point, sub = null) {
  const self = config.self.name;
  const machine = checkMachine(check);
  if (!check?.command) return { run: false, red: true, reason: 'the check has no command' };
  const wrongMachine = machineProblem(check, point);
  if (wrongMachine) return { run: false, red: true, reason: wrongMachine };
  if (machine !== self) return { run: false, red: false, reason: `checks on another machine ("${machine}") are not supported yet`, reasonV: tt('checks on another machine ("{m}") are not supported yet', { m: machine }) };
  const wrongCommand = commandProblem(check);
  if (wrongCommand) return { run: false, red: true, reason: wrongCommand };
  const target = targetMachine('Bash', { command: check.command });
  const input = { command: check.command };
  if (!SILENT_READ_LEVELS.has((sub ? levelOf(sub) : null) || 'ask') && !ruleFits(sub, target || self, 'Bash', input)) {
    return { run: false, red: true, reason: 'at the level and machine rules of this item the check would ask for permission, so it is not run' };
  }
  return { run: true, machine };
}

const tail = (t, n = TAIL_CHARS) => (t.length > n ? `…${t.slice(-n)}` : t);

// → { status: 'green' | 'red' | 'skipped', reason, output, refused? }; refused = red without having run. exec is injectable for tests; it must be exec.js-shaped.
export async function runCheck(check, point, { exec = runProgram, timeoutMs = CHECK_TIMEOUT_MS, sub = null } = {}) {
  const d = decideCheck(check, point, sub);
  if (!d.run) return { status: d.red ? 'red' : 'skipped', reason: d.reason, reasonV: d.reasonV, output: '', refused: true };
  const options = { timeoutMs, outMax: OUT_MAX, errMax: OUT_MAX };
  const r = await exec('env', ['-i', '-C', '/', ...cleanEnv(), 'bash', '-c', check.command], options);
  const kept = tail(`${r.stdout || ''}${r.stderr ? `${r.stdout ? '\n' : ''}${r.stderr}` : ''}`.trim());
  const output = r.truncated ? `${kept}\n[output cut off at the limit]` : kept;
  if (r.error) return { status: 'red', reason: `the check could not start: ${r.error}`, output };
  if (r.timedOut) return { status: 'red', reason: `the check timed out after ${Math.round(timeoutMs / 1000)} s`, output };
  return r.code === 0 ? { status: 'green', reason: 'exit 0', output } : { status: 'red', reason: `exit ${r.code ?? r.signal}`, output };
}

// Called by the runner when an item is about to count as done. Returns true when it took over (the slot is closed by
// this function); false = no check, carry on as before. closePoint is the runner's own. notRun = an earlier check of this
// item that was skipped (issue-refs.js); it goes into the final line together with this one.
/** @param {any} h @param {any} run @param {any} slot @param {any} point @param {string} answer @param {any} [notRun] */
export function gateCheck(h, run, slot, point, answer, notRun = '') {
  if (!point?.check || slot.checking) return !!slot.checking;
  slot.checking = true;
  const number = slot.current, gone = () => !run.slots.includes(slot) || slot.current !== number; // closed meanwhile (stop button)
  runCheck(point.check, point, { sub: slot.sub }).then((r) => {
    slot.checking = false;
    if (gone()) return;
    if (r.status === 'green') return h.closePoint(run, slot, 'done', answer, '', { notRun });
    if (r.status === 'skipped') return h.closePoint(run, slot, 'done', `${answer}\n\n(Check not run: ${r.reason})`, '', { notRun: tl([notRun, tt('check NOT run: {r}', { r: r.reasonV || r.reason })].filter(Boolean), '; ') });
    const body = `${answer}\n\nCHECK FAILED (${r.reason}): ${point.check.command}${r.output ? `\n\nOutput (tail):\n${r.output}` : ''}`;
    // A check that may not run stays refused on a stronger model: no second attempt.
    return h.closePoint(run, slot, 'failed', body, tt('check failed ({r})', { r: r.reason }), { retry: !r.refused });
  }).catch((e) => {
    slot.checking = false;
    event('error', `Work plan ${run.name}: check of item ${slot.current} failed to run: ${e.message}`);
    if (!gone()) h.closePoint(run, slot, 'failed', answer, tt('check could not run: {e}', { e: e.message }));
  });
  return true;
}

// Warnings for the plan page (no errors, the plan starts anyway): an item whose "Check:" will be skipped because it is for
// another machine, and an admin item without a check. → [{ point, kind: 'skipped' | 'none', message }]
export function checkWarnings(plan) {
  return plan.points.flatMap((p, i) => {
    if (p.ready) return [];
    const point = i + 1;
    if (p.check) { const d = decideCheck(p.check, p); return d.run || d.red ? [] : [{ point, kind: 'skipped', message: `The "Check:" of this item will not run: ${d.reason}.` }]; }
    return p.kind === 'admin' ? [{ point, kind: 'none', message: 'Admin item without a "Check:" line (Steward cannot verify its outcome itself).' }] : [];
  });
}
