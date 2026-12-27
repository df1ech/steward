// Which machine a tool call ends up on (a label for the permission dialog and the rules), whether it only reads,
// and how the call is described to the user. The analysis lives in lib/target/*; this is the entry the other modules import.
import { tk, fill as fillText, shorten } from './text.js';
import { SELF_CT, SELF_NAME } from './target/machines.js';
import { targetMachine } from './target/analysis.js';
import { labelName } from './target/label-words.js';
import { opensSocket } from './target/tools.js';

export { machineValid, isUncertain, guestNumber, sshKeyOf, machineIps, hostMachine } from './target/machines.js';
export { targetMachine } from './target/analysis.js';
export { onlyRead, onlyReadOnMachine } from './target/reads.js';
export { shellCommand } from './target/tools.js';
export { OWN_STATE } from './target/label-words.js';

// The answer is an estimate from the command text, deliberately strict. Whatever goes out without a recognisable
// target gets a label that says what happens (internet: host, … (not in list), ssh to $HOST, …). A label never
// contains ' + ' (that separates the parts) and is never a valid machine name, so it never gets rules (isUncertain).

const CAPTION_MAX = 90;
const captionText = (s) => shorten(s, CAPTION_MAX);
// The command comes first: the description is the model's own text and may say something else than what runs (#313).
const bashText = (input) => [input.command, input.description].map(captionText).filter(Boolean).join(' — ');
// Key + values (tk) so that the browser translates; caption() is the filled-in text.
export function captionV(tool, input = {}, machine = targetMachine(tool, input)) {
  switch (tool) {
    case 'Bash': return tk('run command on {m}: {o}', { m: machine, o: bashText(input) });
    case 'Monitor': // it runs a command too, and it can keep running for half an hour
      if (opensSocket(tool, input)) return tk('open WebSocket: {u}', { u: [input.ws.url, input.command].map(captionText).filter(Boolean).join(' — ') });
      return tk('run command on {m}: {o}', { m: machine, o: bashText(input) });
    case 'Read': return tk('read file: {p}', { p: captionText(input.file_path) });
    case 'Write': return tk('write file: {p}', { p: captionText(input.file_path) });
    case 'Edit': case 'MultiEdit': return tk('edit file: {p}', { p: captionText(input.file_path) });
    case 'Glob': case 'Grep': return tk('search files: {p}', { p: captionText(input.pattern) });
    case 'WebFetch': return tk('fetch web page: {u}', { u: captionText(input.url) });
    case 'WebSearch': return tk('search the web: {q}', { q: captionText(input.query) });
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': case 'TaskList': case 'TaskGet': return tk('update task list');
    case 'ExitPlanMode': return tk('present plan');
    case 'AskUserQuestion': return tk('question from Claude: {o}', { o: captionText(input.questions?.[0]?.question) });
    case 'Task': case 'Agent': return tk('start subagent: {o}', { o: captionText(input.description) });
    default:
      if (tool.startsWith('mcp__')) return tk('{m}: {a}', { m: machine, a: tool.split('__').slice(2).join('__').replace(/_/g, ' ') });
      return tk('{a} on {m}', { a: tool, m: machine });
  }
}
export const caption = (tool, input = {}, machine = targetMachine(tool, input)) => fillText(captionV(tool, input, targetName(machine)));

// What the user sees (push notification, description): only names, like targetText() in the browser.
function nameOf(x) {
  if (x === SELF_NAME) return SELF_CT ? `Steward (CT ${SELF_CT})` : 'Steward';
  return labelName(x) ?? x;
}
export function targetName(m) {
  const names = [];
  for (const x of String(m ?? '').split(' + ')) for (const d of nameOf(x).split(', ')) if (d && !names.includes(d)) names.push(d);
  return names.join(', ');
}
