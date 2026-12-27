// What is certain about a "Check:" command before its item runs: the machine must be in the Machines line and the command
// must be read-only. Used by the plan lint (a mistake shows before the work, not after it) and by the decision at the end
// of the item (lib/workplan/check-cmd.js), which also looks at the level and the machine rules of the sub-chat.
import { onlyRead, targetMachine } from '../target.js';
import { config } from '../config.js';

export const checkMachine = (check) => check?.machine || config.self.name;

// → the reason why the machine is wrong, or ''.
export function machineProblem(check, point) {
  const machine = checkMachine(check);
  return (point?.machines || []).some((m) => m.name === machine) ? '' : `machine "${machine}" is not in the Machines line of this item`;
}
// → the reason why the command may never run, or ''.
export function commandProblem(check) {
  const self = config.self.name;
  if (!onlyRead('Bash', { command: check.command })) return 'the check is not a read-only command (it would ask for permission, so it is not run)';
  const target = targetMachine('Bash', { command: check.command });
  return target && target !== self ? `the command touches "${target}", not this machine` : '';
}
// For the lint: every reason that is certain already. A machine without a Machines line has its own lint error.
export function checkProblems(point) {
  const { check } = point;
  if (!check?.command) return [];
  return [point.machines ? machineProblem(check, point) : '', commandProblem(check)].filter(Boolean);
}
