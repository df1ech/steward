// Model 'auto': per message the lightest model that suffices, and the model per work plan item.
import { config } from './config.js';
import { once } from './cli.js';
import { EFFORTS, EFFORT_NAMES, LOCAL } from '../public/js/shared-values.js';
import { choiceOf, currentOf, familyLabel, familyOf, rankOf, labelOfModel, modelEntry } from './model-catalog.js';
import { forceOfText, withoutForceLines } from './workplan/force.js';
import { recordAside } from './usage-report.js';

// First fixed rules (free, predictable); only when in doubt a small call without tools (by default Sonnet: Haiku classified badly).
// Heavier applies immediately, lighter only after two messages in a row (a model switch costs the prompt cache). Auto
// never chooses the local model, and Fable only when the configuration ([models.auto]) names it.
const OPUS = currentOf('opus'), SONNET = currentOf('sonnet'), HAIKU = currentOf('haiku');
const NAME = { [LOCAL]: 'Local model (test)' };
// Display name of a model id (also an old one); undefined for '' and unknown ids.
export const nameOf = (m) => NAME[m] || modelEntry(m)?.label;
// Label "Sonnet 5.6 · medium" and "is a lighter than b?" (a, b = { model, effort }): first the model family (Haiku <
// Sonnet < Opus < Fable, from the catalog), with the same family the effort. Unknown (local) model or unknown effort = not lighter.
const rank = rankOf;
export const label = (model, effort) => `${NAME[model] || labelOfModel(model)}${effort ? ` · ${EFFORT_NAMES[effort] || effort}` : ''}`;
export function lighter(a, b) {
  const ra = rank(a?.model), rb = rank(b?.model);
  if (!ra || !rb) return false;
  if (ra !== rb) return ra < rb;
  const ea = EFFORTS.indexOf(a.effort), eb = EFFORTS.indexOf(b.effort);
  return ea >= 0 && eb >= 0 && ea < eb;
}
const nameOfFamily = (k) => familyLabel(familyOf(k.model));
const AUTO = config.models.auto;
// 0 light: status, check, short question · 1 medium: questions, explanation, advice · 2 heavy: building, changing, bug hunting
export const MODEL_TIERS = [AUTO.light, AUTO.medium, AUTO.heavy].map(choiceOf);
const KIND = ['light', 'medium', 'heavy'];
const OLD_KIND = ['licht', 'middel', 'zwaar'];
const ESTIMATOR = choiceOf(AUTO.estimator);
export const ESTIMATOR_NAME = nameOfFamily(ESTIMATOR);
const ESTIMATOR_TIMEOUT_MS = 25_000;
const PREVIOUS_CHARS = 600, MESSAGE_CHARS = 2000;
const LONG_MESSAGE = 1500, SHORT_CHECK = 160;
const REASON_MAX = 100;

const HEAVY = /\b(voer\s+(\w+\s+){0,3}uit|uitvoeren|bouw\w*|implementeer\w*|installeer\w*|wijzig\w*|aanpass\w*|pas\s+.{0,60}\baan|herstart\w*|reboot|verwijder\w*|migreer\w*|migratie|repareer\w*|herstel\w*|fix\w*|debug\w*|foutzoek\w*|refactor\w*|configureer\w*|upgrade\w*|maak\s+.{0,60}\b(aan|klaar)|zet\s+.{0,60}\b(aan|uit|op|om)|schrijf\s+.{0,30}\b(script|code|regel)|implement|build|install|deploy|change|remove|delete|migrate)\b/i;
const KEEP = /^(ja|jep|ok(é|e|ay)?|go|doe\s+maar|prima|goed|akkoord|top|super|bedankt|dank\s*je(wel)?|thx|thanks|nee|neen|stop|ga\s+(maar\s+)?(verder|door))\b[\s.!]*$/i;
const LIGHT = /^(status|check|controleer|kijk\s+(even\s+|eens\s+)?(na|of)|is\s+.{0,60}\b(aan|uit|online|offline|bereikbaar|up|down)\b|ping|hoe\s+laat|welke\s+versie|op\s+welke\s+versie)/i;
const MEDIUM = /(\?\s*$|^(wat|waarom|hoe|wie|welke?|wanneer|waar|kun|kan|kunnen|moet|mag|is|zijn|heb|hebben|leg\s+uit|uitleg|advies|vergelijk|analyseer|denk|wat\s+vind)|\b(leg\s+.{0,30}\buit|uitleggen|in\s+een\s+tabel)\b)/i;

// Fixed rules: { step, reason }, { keep: true, reason } (short approval: leave the model as it is) or null (doubt).
function rules(text, g, attachments) {
  const t = text.trim();
  if (!t || t.startsWith('/')) return { keep: true, reason: 'command' };
  if (KEEP.test(t)) return { keep: true, reason: 'short reply' };
  if (HEAVY.test(t)) return { step: 2, reason: 'order to build or change' };
  if (t.length > LONG_MESSAGE) return { step: 2, reason: 'long message' };
  if (g.planning) return { step: 0, reason: 'scheduled task' };
  if (t.length <= SHORT_CHECK && LIGHT.test(t)) return { step: 0, reason: 'short check' };
  if (attachments?.length || MEDIUM.test(t)) return { step: 1, reason: attachments?.length ? 'attachment' : 'question or explanation' };
  return null;
}

// Doubt: the estimator reads the message (with the end of the previous answer as context) and says light, medium or heavy.
// If MCP servers are off (mcpOff), the same call also says in a second line which are needed ("mcp: proxmox, unifi"
// or "mcp: none"); no second call. Only names from mcpOff count.
// Per MCP server its configured description ([mcp_server.<name>] description); a server without one is never asked about.
export const MCP_EXPLANATION = Object.fromEntries(Object.entries(config.mcp_server).filter(([, s]) => s.description).map(([n, s]) => [n, s.description]));
export function estimatorPrompt(text, previous, mcpOff = []) {
  const questionMcp = mcpOff.filter((n) => MCP_EXPLANATION[n]);
  return `Previous answer of the assistant (end):
"""${previous.slice(-PREVIOUS_CHARS)}"""

New message from the user:
"""${text.slice(0, MESSAGE_CHARS)}"""

How heavy is the task for an AI assistant that ${AUTO.estimator_context}? Answer${questionMcp.length ? ' on the first line' : ''} with exactly one word:
light = query status, short check, look up something simple
medium = question, explanation, advice, comparison, small analysis
heavy = build, change, install, configure, troubleshoot something, large design${(questionMcp.length ? `

Put on the second line "mcp: " with the systems whose tools the assistant needs to do or check this (comma-separated), or "mcp: none". When in doubt, name the system.
${questionMcp.map((n) => `${n} = ${MCP_EXPLANATION[n]}`).join('\n')}` : '')}`;
}
// Parses the answer of the estimator: { step, mcp } (step -1 = unreadable). Only names from mcpOff.
export function parseEstimator(stdout, mcpOff = []) {
  const t = String(stdout || '');
  const m = t.match(/\bmcp\s*:\s*([^\n]*)/i);
  const head = m ? t.slice(0, m.index) : t;
  const step = KIND.findIndex((s, i) => new RegExp(`\\b(?:${s}|${OLD_KIND[i]})\\b`, 'i').test(head)); // the old Dutch words still count
  const mcp = m ? mcpOff.filter((n) => new RegExp(`\\b${n}\\b`, 'i').test(m[1])) : [];
  return { step, mcp };
}
async function questionEstimator(text, previous, mcpOff = [], chat = null) {
  const abort = new AbortController();
  const clock = setTimeout(() => abort.abort(), ESTIMATOR_TIMEOUT_MS);
  const withMcp = mcpOff.some((n) => MCP_EXPLANATION[n]);
  try {
    const q = once(estimatorPrompt(text, previous, mcpOff),
      { cwd: '/tmp', model: ESTIMATOR.model, effort: ESTIMATOR.effort, tools: [], maxTurns: 1, persistSession: false,
        systemPrompt: withMcp ? 'You are a classifier. Answer with two lines: light, medium or heavy; then "mcp: <names or none>".'
          : 'You are a classifier. Answer only with light, medium or heavy.' },
      { signal: abort.signal });
    let stdout = '';
    for await (const m of q) {
      if (m.type !== 'result') continue;
      if (chat) recordAside(chat, m, ESTIMATOR.model);
      if (m.subtype === 'success') stdout = m.result || '';
    }
    const { step: i, mcp } = parseEstimator(stdout, mcpOff);
    return i < 0 ? (mcp.length ? { step: 1, reason: `doubt (${ESTIMATOR_NAME} gave no weight)`, mcp } : null) : { step: i, reason: `${ESTIMATOR_NAME}'s estimate: ${KIND[i]}`, mcp };
  } catch { return null; } finally { clearTimeout(clock); }
}

// A work plan subchat: model and effort per item come from the load line plus a risk signal, never from the main
// chat. LAST is the base without a signal: small = bounded diff, medium/large = tricky or several files.
export const LAST = { small: choiceOf(AUTO.item_small), medium: choiceOf(AUTO.item_medium), large: choiceOf(AUTO.item_large) };
// Signal words, Dutch and English. "author" is not authentication, and a standing rule like "never show secrets" is no
// security work.
const SIG_SECURITY = /beveilig|security|\bauth(?!or(?:s|ed|ing|ship)?\b)\w*|passkey|webauthn|wachtwoord|password|\blogin|(?<!\b(?:nooit|never|geen)\b[^.;:\n]{0,30})\b(?:geheimen|secrets?)\b|injecti|\bxss\b|\bcsrf\b|kwetsba|vulnerab|toestemmings(niveau|systeem|logica|controle)/i;
const SIG_RISK = /\bpars(er|ers|en|ing)\b|ontleed|crypto|versleutel|signatuur|concurren|gelijktijdig|race[\s-]?condition|\bdeadlock|\bmutex|\block(s|ing)?\b/i;
const SIG_SONNET_ERROR = /(eerdere?|vorige|earlier|previous)\s+(sonnet[\s-]?)?(poging|attempt)|sonnet\b.{0,40}\b(mislukt|faalde|fout\w*|fail\w*)/i;
const SIG_DIFFICULT = /lastig|subtiel|meerdere\s+bestanden|refactor/i;
// Writing work, never the smallest model. The English verbs as whole words, so "address" is not "add".
const SIG_WRITE = /wijzig|bouw|\bma(?:ak|ken\b)|aanmak|voeg|gooi|schakel|pas\s+\S+\s+aan|\baanpass|aanscherp|schrijf|vervang|herstel|\bfix|\bedit|verwijder|opschon|opruim|bijwerk|\bsluit|\bzet\b|installe|commit|herstart|implement|migrat|\b(?:(?:chang|delet|remov|creat|updat|writ|rewrit|replac|mov|renam)(?:e|es|ed|ing)|(?:add|build|deploy|restart|clean|stop|disabl|enabl|kill|purg|prun|reset|revok)(?:s|e|es|ed|ing|ped|ping)?|written|wrote|built)\b/i;
const SIG_EXTERNAL = /forgejo|\bissues?\b|ticket|\bapi\b|\bpush\b|telegram|notif|webhook/i; // writes to an external system: never the smallest model
// Haiku only for an item that says itself that nothing changes; a list of verbs never holds every verb for writing (#680).
// "read-only" counts as a remark of its own, not as a word in a sentence ("check why the disk is read-only").
const READ_ONLY = /(?:^|[.;:,(\n–—-])\s*(?:read[- ]only|alleen[- ]lezen)\s*(?=$|[.;:,)!\n])|\bniets\s+(?:te\s+)?(?:wijzigen|veranderen|aanpassen)\b|\b(?:wijzig|verander)\s+niets\b|\bzonder\s+(?:iets\s+)?te\s+(?:wijzigen|veranderen)\b|\b(?:change|modify)\s+nothing\b|\bwithout\s+changing\s+anything\b|\b(?:do\s+not|don['’]?t)\s+change\s+anything\b/gi;
const MACHINES_LINE = /^\s*(?:Machines?):\s*(.+)$/im;
function saysReadOnly(text) {
  const machines = MACHINES_LINE.exec(text)?.[1];
  return text.search(READ_ONLY) >= 0 || (Boolean(machines) && machines.split(',').every((m) => /\((?:read|lezen)\)\s*$/i.test(m)));
}
// "change nothing" is no writing work.
const writes = (text) => SIG_WRITE.test(text.replace(READ_ONLY, '\n'));
const SIG_READ = /\b(zoek|lees|grep|controleer|tel|inventaris|bekijk|check|vergelijk|meet|overzicht)/i;
// Distinct file names: per run of name characters the longest prefix that ends in a known extension. Same matches as
// /[\w./-]+\.(?:m?js|…)\b/g, without its quadratic search on a long run without an extension.
const NAME_RUN = /[\w./-]+/g;
const FILE_PREFIX = /^.+\.(?:m?js|py|md|sh|json|css|html|sql)\b/;
export const fileCount = (t) => new Set((t.match(NAME_RUN) || []).map((r) => FILE_PREFIX.exec(r)?.[0]).filter(Boolean)).size;
const notOpusLow = (k) => (familyOf(k.model) === 'opus' && k.effort === 'low' ? { ...k, effort: 'medium' } : k);
// The rules for a work plan item, in order: [test({ text, kind, sonnetFailed }), choice]. First match wins.
const POINT_RULES = [
  [({ text }) => SIG_SECURITY.test(text), () => ({ model: OPUS, effort: 'high', why: 'security signal' })],
  [({ text }) => SIG_RISK.test(text), () => ({ model: OPUS, effort: 'medium', why: 'parser/crypto/concurrency signal' })],
  [({ text, sonnetFailed }) => sonnetFailed || SIG_SONNET_ERROR.test(text), () => ({ model: OPUS, effort: 'medium', why: 'earlier Sonnet attempt failed' })],
  [({ text }) => SIG_DIFFICULT.test(text) || fileCount(text) >= 3, () => ({ model: SONNET, effort: 'medium', why: 'difficult or several files' })],
  [({ kind }) => LAST[kind] && kind !== 'small', ({ kind }) => ({ ...LAST[kind], why: `load line: ${kind}` })],
  [({ text, kind }) => kind !== 'medium' && kind !== 'large' && SIG_READ.test(text) && !writes(text) && !SIG_EXTERNAL.test(text), ({ text }) => (saysReadOnly(text)
    ? { model: HAIKU, effort: 'low', why: 'pure reading and searching' } : { model: SONNET, effort: 'low', why: 'reading and searching, not marked read-only' })],
  [({ kind }) => kind === 'small', () => ({ ...LAST.small, why: 'load line: small (bounded diff)' })],
];
// The heavier of two efforts ('' or unknown counts as the lightest).
export const heavierEffort = (a, b) => (EFFORTS.indexOf(a) >= EFFORTS.indexOf(b) ? a : b);
const TOP_EFFORT = ['xhigh', 'max'];
// A forced choice (item line "Model:"/"Effort:" or the start popup, lib/workplan/force.js) over the auto choice `base`.
// A forced model without an effort takes the auto effort (at least medium on Opus/Fable); an effort alone keeps the
// auto model, except that xhigh/max alone is a request for heavy work: a model lighter than Opus becomes Opus (every
// current model has these levels, so a "Model:" line can name a lighter one with them). forced: never lowered afterwards.
function forcedChoice(f, base) {
  let model = f.model || base.model;
  if (!f.model && TOP_EFFORT.includes(f.effort) && rank(model) < rank(OPUS)) model = OPUS;
  const effort = f.effort || (f.model && rank(model) >= rank(OPUS) ? heavierEffort(base.effort, 'medium') : base.effort);
  const what = f.model ? label(model, f.effort) : `effort ${EFFORT_NAMES[f.effort] || f.effort}`;
  return { model, effort, why: `item forces ${what}${f.why ? `: ${String(f.why).slice(0, REASON_MAX)}` : ''}`, forced: true };
}
// { text, kind (load or null), sonnetFailed, force } → { model, effort, why, forced? }. force = { model, effort, why }
// from the runner (null = none); without it the Model/Effort lines of the text count.
/** @typedef {{ model: string, effort: string, why?: string }} Force */
/** @param {{ text?: string, kind?: string | null, sonnetFailed?: boolean, force?: Force | null }} [item] */
export function pointChoice({ text = '', kind = null, sonnetFailed = false, force } = {}) {
  // The rules judge the item without its Model/Effort lines: the reason of a proposal would otherwise steer auto (#923).
  const item = { text: withoutForceLines(text), kind, sonnetFailed };
  const rule = POINT_RULES.find(([test]) => test(item));
  const base = notOpusLow(rule ? rule[1](item) : { model: SONNET, effort: 'medium', why: 'no load line or signal' });
  const f = force === undefined ? forceOfText(text) : force;
  return f ? forcedChoice(f, base) : base;
}
// Ahead of the weekly schedule: an Opus choice (or Fable from the configuration) becomes Sonnet with the same effort (Sonnet has the same effort levels).
// A forced choice stays (the usage limits themselves still hold the item back, lib/limit.js).
export function withoutOpus(k) {
  const family = familyOf(k.model);
  if (family !== 'opus' && (family !== 'fable' || k.forced)) return k;
  if (k.forced) return { ...k, why: `${k.why} (week ahead of schedule: forced choice kept)` };
  return { model: SONNET, effort: k.effort, why: `${k.why} (week ahead of schedule: Sonnet instead of ${familyLabel(family)})` };
}
// One step higher after a failed work plan item: Haiku → Sonnet/medium, Sonnet (or unknown) → Opus/medium.
// Opus or Fable = already the top: no escalation (null). floor = the choice of the failed attempt: its effort never goes down.
/** @param {string} [model] @param {{ effort: string, forced?: boolean } | null} [floor] @returns {{ model: string, effort: string, forced?: boolean } | null} */
export function escalation(model = '', floor = null) {
  if (['opus', 'fable'].includes(familyOf(model))) return null;
  const k = familyOf(model) === 'haiku' ? { model: SONNET, effort: 'medium' } : { model: OPUS, effort: 'medium' };
  return floor ? { ...k, effort: heavierEffort(k.effort, floor.effort), ...(floor.forced ? { forced: true } : {}) } : k;
}
// choice = switches.workplanChoice of the subchat; older subchats without a choice: the base from LAST.
export function lastChoice(g, kind, choice = null) {
  const k = choice?.model ? choice : { ...LAST[kind], why: `load line: ${kind}` };
  // only an effort that the user set in the subchat itself counts (a new subchat has '')
  const { effort } = k.forced ? { effort: g.effort || k.effort } : notOpusLow({ model: k.model, effort: g.effort || k.effort });
  return { model: k.model, effort, reason: k.why, switched: k.model !== g.auto_model, candidate: null, mcp: [] };
}

// g = row from conversations (with auto_model and auto_candidate). Steps can have the same model (0 and 1 are both Sonnet by
// default); the effort tells them apart. With an own effort (g.effort) they are equal: then the heaviest step with that model. A model outside
// MODEL_TIERS gives -1 = no choice yet.
function stepOf(g) {
  const i = MODEL_TIERS.findIndex((x) => x.model === g.auto_model && x.effort === g.auto_effort);
  return i >= 0 && !g.effort ? i : MODEL_TIERS.map((x) => x.model).lastIndexOf(g.auto_model);
}
// → { model, effort, reason, switched, candidate, mcp }; mcpOff = servers that are off in this chat, mcp = the ones the
// estimator found necessary (empty with fixed rules).
export async function choose(g, text, { attachments = [], intern = false, previous = '', mcpOff = [] } = {}) {
  const current = stepOf(g);
  let estimate = intern ? { keep: true, reason: 'intern' } : rules(String(text || ''), g, attachments);
  if (!estimate) estimate = (await questionEstimator(String(text), previous, mcpOff, g.id)) || { step: 1, reason: `doubt (${ESTIMATOR_NAME} gave no answer)` };
  let { step, candidate, reason } = nextStep(g, estimate, current);
  // Floor: with 'Everything free' or attachments at least step 1.
  if ((g.level === 'all' || attachments.length) && step < 1) { step = 1; reason += g.level === 'all' ? ` · at least ${nameOfFamily(MODEL_TIERS[1])} ${MODEL_TIERS[1].effort} (everything free)` : ''; }
  const { model, effort: e } = MODEL_TIERS[step];
  const effort = g.effort || e;
  // An effort switch (low ↔ medium) also counts as a switch, so that the chat shows the line 'Auto: …'.
  return { model, effort, reason, switched: model !== g.auto_model || effort !== g.auto_effort, candidate, mcp: estimate.mcp || [] };
}
// Heavier: immediately. Lighter: only at the second message in a row that is lighter (the heavier of the two).
function nextStep(g, estimate, current) {
  if (estimate.keep) return current < 0 ? { step: 1, candidate: null, reason: estimate.reason } : { step: current, candidate: null, reason: g.auto_reason || estimate.reason };
  if (current < 0 || estimate.step > current) return { step: estimate.step, candidate: null, reason: estimate.reason };
  if (estimate.step === current) return { step: current, candidate: null, reason: estimate.reason };
  if (g.auto_candidate !== null && g.auto_candidate !== undefined && g.auto_candidate < current) return { step: Math.max(estimate.step, g.auto_candidate), candidate: null, reason: estimate.reason };
  return { step: current, candidate: estimate.step, reason: `${g.auto_reason || estimate.reason} (${KIND[estimate.step]} more at the next message: then lighter)` };
}
