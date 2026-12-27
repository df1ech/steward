// Where code for an interpreter goes (python -c, node -e, a script): an estimate from the calls and hosts in its text.
import { SELF_HOST, machineOfHost, table } from './machines.js';
import { REMOTE_OR_WEB_WORDS, networkCode } from './outbound.js';
import { addMachine, clean, foreignHost, literalHosts, unsure } from './labels.js';
import { F } from './label-words.js';
import { codeChangesState } from './own-state.js';
import { DEEPEST, VIA_MAX, analysis, changesState, watchesState } from './context.js';

const SPAWN_CALLS_MAX = 20;
const CODE_RUNS = /\b(subprocess|os\.(system|popen|exec\w*|spawn\w*|posix_spawn\w*)|pty\.spawn|popen|check_output|check_call|getoutput|execSync|execFileSync|spawnSync|spawn\s*\(|exec\s*\(|system\s*[('"]|qx\s*[({/]|exec\s+['"]|passthru|shell_exec|proc_open|pcntl_exec|Open3|Deno\.Command|Bun\.(?:spawn|\$))|%x[({[]|\bopen\s*\([^)\n]{0,300}\|/;
// child_process counts as network, unless every spawn/exec starts a literal program that turns out to stay local
// (spawnSync('<home>/.local/bin/claude', …)) or the script restarts itself (process.execPath, [process.argv[1]]).
const CHILD = /(?:\brequire|\bimport)\s*\(\s*['"](node:)?child_process['"]|from\s+['"](node:)?child_process['"]/;
// Code that loads a network module, or a system call, by a name that is put together while it runs, per language.
const LOADS_NETWORK = {
  node: /\bimport\s*\(\s*['"](?:node:)?(?:net|https?|http2|tls|dgram|dns)['"]|\b(?:import|require)\s*\(\s*(['"`])[^'"`\n]*\1\s*\+/,
  python: /\b(?:__import__|import_module)\s*\(\s*(?:(['"])[^'"\n]*\1\s*\+|[^'"\s])|\bgetattr\s*\(\s*(?:os|sys|subprocess|builtins|__builtins__)\b/,
};
const languageOf = (via) => (/^python|\.py$/.test(via) ? 'python' : /^(?:node|nodejs|deno|bun)$|\.[cm]?[jt]s$/.test(via) ? 'node' : null);
const loadsNetwork = (code, via) => LOADS_NETWORK[languageOf(via)]?.test(code) ?? false; // nosemgrep: regex_dos — literal prefixes, one line
function spawnsLocal(code, acc) {
  const calls = [...code.matchAll(/\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(\s*([^,)]*)([^)]{0,40})/g)];
  if (!calls.length || calls.length > SPAWN_CALLS_MAX) return false;
  for (const [, first, rest] of calls) {
    const lit = /^(['"`])([^'"`$\\]*)\1$/.exec(first.trim());
    if (lit) {
      const before = acc.hits;
      analysis(lit[2], acc, DEEPEST); // one nesting level: the literal program itself
      if (acc.hits !== before) return false;
      continue;
    }
    if (first.trim() === 'process.execPath' && /^\s*,\s*\[\s*process\.argv\[1\]\s*\]/.test(rest)) continue;
    return false;
  }
  return true;
}
// The text without its comments, and the texts between quotes: a machine that is only named in a comment or a docstring does not say
// where the code connects (#745). In a language that is not known, # and // behind a blank start a comment.
const TOKENS = {
  python: /(?<comment>#[^\n]*|(?<=^|\n)[ \t]*(?:[rRuU]?"""[\s\S]*?"""|[rRuU]?'''[\s\S]*?'''))|"""(?<a>[\s\S]*?)"""|'''(?<b>[\s\S]*?)'''|"(?<c>(?:[^"\\\n]|\\[\s\S])*)"|'(?<d>(?:[^'\\\n]|\\[\s\S])*)'/g,
  node: /(?<comment>\/\/[^\n]*|\/\*[\s\S]*?\*\/)|`(?<a>(?:[^`\\]|\\[\s\S])*)`|"(?<c>(?:[^"\\\n]|\\[\s\S])*)"|'(?<d>(?:[^'\\\n]|\\[\s\S])*)'/g,
  other: /(?<comment>(?<=^|\s)(?:#|\/\/)[^\n]*|(?<=^|\n)=\w+[\s\S]*?\n=(?:cut|end)\b)|`(?<a>(?:[^`\\]|\\[\s\S])*)`|"(?<c>(?:[^"\\]|\\[\s\S])*)"|'(?<d>(?:[^'\\]|\\[\s\S])*)'/g,
};
function codeTexts(code, via) {
  const texts = [];
  const bare = code.replace(TOKENS[languageOf(via) ?? 'other'], (all, ...rest) => { // nosemgrep: regex_dos — each alternative starts with its own quote and is read once
    const { comment, a, b, c, d } = rest.at(-1);
    if (comment !== undefined) return ' ';
    texts.push(a ?? b ?? c ?? d ?? '');
    return all;
  });
  return { bare, texts };
}
// Does the code say itself where it goes: an address, a text that is the name of a known machine, or a command with that name?
const GOES = /(?<![\w.-])(?:ssh|scp|sftp|rsync|curl|wget|nc|ncat|sshpass|run-on)(?![\w.-])/;
const isElsewhere = (h) => { const m = machineOfHost(h); return m !== null && m !== SELF_HOST; };
const namesMachine = (text) => isElsewhere(text.trim().replace(/^(?:[\w.-]+@)?([\w.-]+)(?::[\w/.~-]*)?$/, '$1')); // nosemgrep: regex_dos — anchored, blanks and @ and : separate the parts
function saysWhere(code, via) {
  const { bare, texts } = codeTexts(code, via);
  return literalHosts(bare).some((h) => machineOfHost(h) !== SELF_HOST) || texts.some((x) => x.length < 4000 && (namesMachine(x) || (GOES.test(x) && x.split(/[\s'"`;|&()=]+/).some(namesMachine)))); // nosemgrep: regex_dos — literal words, one character class
}
// Code in python/perl/node/…: only if it executes something itself or goes onto the network do the machines in the
// code count; network code that does not say where it goes counts as unknown, unless the name of the script said it (`named`).
// In a script that only root can change, a machine that is mentioned will do.
export function codeTargets(code, acc, { via = 'code', script = false, named = false } = {}) {
  if (!script && watchesState(acc) && codeChangesState(code)) changesState(acc);
  const before = acc.hits;
  const network = networkCode(code) || loadsNetwork(code, via) || (CHILD.test(code) && !spawnsLocal(code, acc)); // nosemgrep: regex_dos — literal prefixes (networkCode is a scan)
  if (!network && !CODE_RUNS.test(code)) return; // nosemgrep: regex_dos — CODE_RUNS: literal alternatives, measured linear
  for (const m of table.machines) if (m.test.test(code)) addMachine(acc, m.name); // nosemgrep: regex_dos — machine patterns built from escaped addresses and names, measured linear
  if (!network && !REMOTE_OR_WEB_WORDS.some((re) => re.test(code))) return; // nosemgrep: regex_dos — literal words with fixed look-arounds
  for (const h of literalHosts(code)) addHost(h, acc);
  if (!named && (acc.hits === before || !(acc.trusted || saysWhere(code, via)))) unsure(acc, 'text', (script || acc.remote ? F.network : F.localNetwork)(clean(via, VIA_MAX)));
}
// A host that stands literally in the text: its machine, nothing for this machine, otherwise an uncertain label.
function addHost(h, acc) {
  const m = machineOfHost(h);
  if (m === null) foreignHost(h, acc); else if (m !== SELF_HOST) addMachine(acc, m);
}
