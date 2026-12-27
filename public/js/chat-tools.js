// A tool call and its result as ONE row (#134): status glyph, tool icon, caption, result summary and duration in the
// summary line; the output sits inside the same <details>. Live messages and a reloaded chat both go through
// placeMessage(), so they give the same DOM.
import { t } from './language.js';
import { stripAnsi } from './ansi.js';
import { hitsView, isSearchTool } from './chat-hits.js';
import { cutNote, highlightNow, outputWell, parseNumbered, readView } from './chat-output.js';
import { shownAttachments } from './chat-attachments.js';
import { bashEditDiffView } from './bash-edit-diff.js';

const ICONS = { Read: '📖', Grep: '🔎', Glob: '🔎', Bash: '⌨', Edit: '✏️', MultiEdit: '✏️', Write: '📝', NotebookEdit: '📝', WebFetch: '🌐', WebSearch: '🌐', Agent: '🤖', Task: '🤖' };
const SUMMARY_MAX = 60;
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

export function formatDuration(ms) {
  if (!(ms >= 0)) return '';
  // Round first, then choose the unit: 999.6 ms is "1.0 s" and 59960 ms is "1:00" (#842).
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`;
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)} s`;
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const firstLine = (text) => { const l = stripAnsi(text).split('\n').find((x) => x.trim() !== '') || ''; return l.length > SUMMARY_MAX ? `${l.slice(0, SUMMARY_MAX - 1)}…` : l; };
const countLines = (text) => { const l = String(text).split('\n'); while (l.length && l[l.length - 1].trim() === '') l.pop(); return l.length; };

// One short sentence about a result, per tool kind. cut = the server cut the output: a count is then 'at least' (#428).
export function resultSummary(tool, text, error, cut = false) {
  if (error) return firstLine(text) || t('failed');
  const plus = (n) => (cut ? `${n}+` : n);
  if (tool === 'Read') { const n = countLines(text); return n === 1 && !cut ? t('1 line') : t('{n} lines', { n: plus(n) }); }
  if (tool === 'Grep' || tool === 'Glob') {
    const n = String(text).split('\n').filter((l) => l.trim() !== '').length;
    return !n || /^no (files|matches)/i.test(text.trim()) ? t('no hits') : n === 1 && !cut ? t('1 hit') : t('{n} hits', { n: plus(n) });
  }
  if (EDIT_TOOLS.has(tool)) return ''; // the +/- count of the diff already says it
  return firstLine(text) || t('no output');
}

const span = (className, text) => Object.assign(document.createElement('span'), { className, textContent: text });

// Called by actionMessage once its summary line is built: glyph and icon in front, result summary and duration behind.
export function toolRow(b, d, summary) {
  d.classList.add('tool-row');
  if (b.details?.tool_use_id) d.dataset.toolUseId = b.details.tool_use_id;
  if (b.time) d.dataset.started = String(b.time);
  d.dataset.tool = b.details?.tool || '';
  d.toolInput = b.details?.input || {};
  const glyph = span('tool-state running', ''); glyph.title = t('running'); glyph.setAttribute('role', 'img'); glyph.setAttribute('aria-label', t('running'));
  const icon = span('tool-icon', ICONS[b.details?.tool] || '🔧'); icon.setAttribute('aria-hidden', 'true');
  summary.prepend(glyph, icon);
  summary.append(span('tool-sum', ''), span('tool-dur', ''));
}

export const escapeId = (id) => (window.CSS?.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&'));

export function findAction(container, b) {
  const id = b.details?.tool_use_id;
  if (id) return container.querySelector(`.message.action[data-tool-use-id="${escapeId(id)}"]`);
  // Old chats have no tool_use_id: the result belongs to the first unpaired action that follows the last paired one.
  const actions = [...container.querySelectorAll('.message.action')];
  let from = 0;
  actions.forEach((a, i) => { if (a.dataset.resultId) from = i + 1; });
  return actions.slice(from).find((a) => !a.dataset.resultId && !a.dataset.toolUseId) || null;
}

// Fills the row of an action with its result.
export function attach(action, b) {
  action.dataset.resultId = String(b.id);
  const tool = action.dataset.tool, error = !!b.details?.error;
  const glyph = action.querySelector('.tool-state');
  glyph.className = `tool-state ${error ? 'err' : 'ok'}`; glyph.textContent = error ? '✗' : '✓';
  glyph.title = glyph.ariaLabel = error ? t('failed') : t('done');
  action.classList.toggle('tool-error', error);
  const sum = resultSummary(tool, b.text || '', error, !!b.details?.shortened);
  action.querySelector('.tool-sum').textContent = sum;
  const ms = b.time && action.dataset.started ? b.time - Number(action.dataset.started) : NaN;
  action.querySelector('.tool-dur').textContent = formatDuration(ms);
  const input = action.toolInput || {};
  const body = action.querySelector(':scope > details');
  let view = null;
  const text = b.text || '';
  if (!error && isSearchTool(tool, input)) view = hitsView(text, tool, input);
  if (!view && !error && tool === 'Read') { const p = parseNumbered(text, !!b.details?.shortened); if (p) view = readView(p, input.file_path || input.path); }
  if (!view) view = outputWell(text, { error, shortened: !!b.details?.shortened });
  if (b.details?.shortened && !view.classList.contains('well')) view.append(cutNote());
  body.append(view);
  body.addEventListener('toggle', () => { if (body.open) highlightNow(body); });
  if (body.open) highlightNow(body);
  // A result joins the row of its call, so what resultMessage() adds to a separate result row goes here: browser
  // screenshots (#129) and the file edits of a Bash command (#111), shown under the row also in the normal view.
  if (b.details?.attachments?.length) action.append(shownAttachments(b.details.attachments));
  const edits = bashEditDiffView(b.details?.bashEditDiff, b.details?.bashEditMore);
  if (edits) { action.classList.add('has-bash-edit'); action.append(edits); }
}

// An action whose result never came (turn ended or chat reloaded idle) stops showing as running.
export function settleTools(container) {
  for (const g of container.querySelectorAll('.tool-state.running')) { g.className = 'tool-state stopped'; g.textContent = '–'; g.title = g.ariaLabel = t('no result'); }
}
