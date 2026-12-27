// AskUserQuestion (#89): Claude's multiple-choice question as a card in the chat. The tool is only offered to interactive
// main chats, where a person is looking at the screen; everywhere else it stays off (the CLI is not even told about it) and
// a request that arrives anyway is refused (approvals.js), so an unattended run can never hang on a question nobody answers.
import { switchesOf } from './switches.js';
import { isLocal } from './models.js';

export const ASK_TOOL = 'AskUserQuestion';
const MAX_QUESTIONS = 8, MAX_OPTIONS = 12, TEXT_MAX = 2000, LABEL_MAX = 300;

// May this chat ask questions? g = the conversations row. False for: work plan subchats (parent / plan point), scheduled
// tasks (planning), a work plan's unattended main chat (fullSelf), and the local model (its own fixed tool list).
// Side questions, handoffs and /compact never ask either: they are single turns without a person at the card (the callers
// list the tool in disallowedTools unconditionally).
export function askAllowed(g, switches = null) {
  if (!g) return false;
  if (g.parent || g.plan_point != null || g.planning) return false;
  if (isLocal(g.model_choice)) return false;
  let sw = switches;
  if (!sw) { try { sw = switchesOf(g.id); } catch { sw = {}; } }
  return !sw?.fullSelf;
}

// The tools the CLI must not offer in this chat (the process key includes this list, so it must depend on the chat only).
// The runner of a work plan cannot wait for the CLI's alarm clock: an item sub-chat that sets one and ends its turn is
// judged at once (#684). Background commands and Monitor it does know.
const ITEM_OFF = ['ScheduleWakeup', 'CronCreate'];
export const disallowedFor = (g, more = []) => [...(askAllowed(g) ? [] : [ASK_TOOL]), ...(g?.plan_point != null ? ITEM_OFF : []), ...more];
// The same for a chat as it is now: a code item has no internet either.
export const toolsOff = (g) => disallowedFor(g, switchesOf(g.id).kind === 'code' ? ['WebSearch', 'WebFetch'] : []);

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// The questions of a request in a shape the card can trust (the input comes from the model).
export function questionsOf(input) {
  const list = Array.isArray(input?.questions) ? input.questions.slice(0, MAX_QUESTIONS) : [];
  return list.map((q) => ({
    question: text(q?.question, TEXT_MAX), header: text(q?.header, 40), multiSelect: q?.multiSelect === true,
    options: (Array.isArray(q?.options) ? q.options : []).slice(0, MAX_OPTIONS).map((o) => ({ label: text(o?.label, LABEL_MAX), description: text(o?.description, TEXT_MAX) })).filter((o) => o.label),
  })).filter((q) => q.question);
}

// The user's answers → the input the CLI expects back: the original input plus answers { question text: answer }, several
// choices of a multi-select joined by ", ". answers = { [question text]: string | string[] }; every question must be
// answered; an answer that is no option is the free "Other" text. Throws (the card stays open) on anything else.
export function withAnswers(input, answers) {
  const qs = questionsOf(input);
  if (!qs.length) throw new Error('This question has nothing to answer.');
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new Error('Answer every question first.');
  const out = {};
  for (const q of qs) {
    const raw = answers[q.question];
    const picks = (Array.isArray(raw) ? raw : [raw]).map((x) => text(x, TEXT_MAX)).filter(Boolean);
    if (!picks.length) throw new Error(`Answer every question first: ${q.question.slice(0, 60)}`);
    if (picks.length > 1 && !q.multiSelect) throw new Error('This question takes one answer.');
    out[q.question] = picks.join(', ');
  }
  return { ...input, answers: out };
}

// One line for the chat history.
export const answerLine = (answers) => Object.values(answers || {}).join(' · ').slice(0, 200);
