// The words and phrases Steward's own target labels are built from (lib/target/labels.js, lib/target/analysis.js),
// and how a label reduces to the names the user sees (lib/target.js nameOf(), the browser's targetText()).
// A machine name from machines.json must never equal or look like a label, or that label would get the machine's
// rules. No imports on purpose: machines.js and labels.js both read this, labels.js already imports machines.js,
// and the browser loads this same file (/static/shared/label-words.js).

// Fixed labels for commands whose target cannot be determined.
export const L = {
  nothing: 'outbound (target not visible)', deep: 'nested too deep (cannot follow)',
  open: 'cannot parse (unclosed quote)', stdin: 'commands from standard input', option: 'command behind an unknown option', envS: 'command via env -S', sshHidden: 'ssh with own config/ProxyCommand',
  environment: 'target may be changed by the environment',
};
// The labels with a variable part. `via` is the command (ssh, curl, `ssh -J`, /dev/tcp).
export const F = {
  internet: (hosts) => `internet: ${hosts}`,
  notInList: (hosts) => `${hosts} (not in list)`,
  more: (n) => `+${n} more`,
  localNetwork: (p) => `local → network via ${p}`,
  network: (p) => `network via ${p}`,
  noTarget: (via) => `${via} without a recognisable target`,
  hiddenTarget: (via) => `${via} with target from option/file`,
  commandFrom: (v) => `command from ${v}`,
  commandIn: (via) => `command inside ${via}`,
  script: (file) => `script ${file} that cannot be read`,
  to: (via, v) => `${via} to ${v}`,
  mcp: (server) => `MCP-server ${server}`,
  tool: (name) => `tool ${name} (target not visible)`,
};
// An action that changes Steward's own state (lib/target/own-state.js). It is shown as it is, unlike the labels above.
export const OWN_STATE = "Steward's own state";
// What every label that carries no name reduces to; the browser translates it.
export const UNKNOWN = 'unknown';

// Words a label starts with (as a whole word): `internet: host`, `local → network via x`, `unknown`, `MCP server x`.
export const LABEL_STARTS = ['internet', 'local', 'unknown', 'network', 'command', 'commands from', 'outbound', 'mcp-server', 'mcp server',
  'nested too deep', 'cannot parse', 'cannot follow', 'ssh with own config'];
// Parts a label contains anywhere: `host (not in list)` and the fixed labels above.
export const LABEL_PARTS = ['(not in list)', 'not in list', 'target not visible', 'that cannot be read', OWN_STATE, ...Object.values(L)];
// The Dutch label forms that stored rules, change logs and pending approvals still carry.
const DUTCH_LABEL = /^(lokaal|onbekend|netwerk|commando|naar buiten|niet te|te diep|doel niet)\b|niet in lijst|zonder herkenbaar|doel uit/i;

const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LABEL_RE = new RegExp(`^(${LABEL_STARTS.map(literal).join('|')})\\b|${LABEL_PARTS.map(literal).join('|')}`, 'i');


// Label → the names in it, [pattern, name]; the Dutch forms are the ones older rows carry. A target from a variable
// (`ssh to $HOST`, `command from $(…)`) always contains one of $*?{}`()[ — that keeps a machine called "Road to x" a name.
const VARIABLE = '(.*[$*?{}`()[].*)';
/** @type {[RegExp, (r: RegExpExecArray) => string][]} */
const NAMED = [
  [/^internet: (.+)$/, (r) => r[1]],
  [/^(.+) \((?:not in list|niet in lijst)\)$/, (r) => r[1]],
  [/^\+(\d+) (?:more|andere)$/, (r) => `+${r[1]}`],
  [new RegExp(`^(?:command from|commando uit) ${VARIABLE}$`), (r) => r[1]],
  [new RegExp(`^\\S+(?: -[A-Z])? (?:to|naar) ${VARIABLE}$`), (r) => r[1]],
  [/^MCP-server (\S+)$/, (r) => r[1]],
  [new RegExp(`^${literal(OWN_STATE)}$`), () => OWN_STATE],
];
const UNKNOWN_FORMS = new RegExp([
  '^(?:local → )?network via ', ' without a recognisable target$', ' with target from option/file$', '^tool .* \\(target not visible\\)$', '^command inside ', '^script .* that cannot be read$', `^${literal(UNKNOWN)}\\b`,
  ...Object.values(L).map((x) => `^${literal(x)}$`),
].join('|'));
const OLD_UNKNOWN_FORMS = /^(?:lokaal → )?netwerk via |zonder herkenbaar doel$|met doel uit optie\/bestand$|^naar buiten \(|^te diep genest|^niet te ontleden|^commando via env -S$|^ssh met eigen config|^onbekend/;
// → the name(s) a label stands for (comma separated), UNKNOWN for a label without a name, null if `x` is no label.
export function labelName(x) {
  x = String(x ?? '');
  for (const [re, name] of NAMED) { const r = re.exec(x); if (r) return name(r); }
  return UNKNOWN_FORMS.test(x) || OLD_UNKNOWN_FORMS.test(x) ? UNKNOWN : null;
}

// → true if `name` could be mistaken for a label.
export const looksLikeLabel = (name) => LABEL_RE.test(String(name ?? '')) || DUTCH_LABEL.test(String(name ?? '')) || labelName(name) !== null;
