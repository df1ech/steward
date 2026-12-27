// Buttons for the numbered choices of a TUI (Claude Code's "1. Yes / 2. No" prompts) in the terminal tab.
// On a phone, typing a digit means opening the keyboard over half the screen; one tap on a button is quicker.
// Detection is a pure function (findChoices) so that it can be tested without a browser.
import { t } from './language.js';
import { arming } from './arming.js';

// How far up we look: a prompt is always near the bottom of the screen; older numbered lists (a plan Claude
// printed earlier) must not produce buttons.
export const SCAN_LINES = 20;
const MIN_CHOICES = 2, MAX_CHOICES = 9, LABEL_MAX = 40, TRAILING_MAX = 3;
// "❯ 1. Yes", "  2) No", "│ 3. No, and tell Claude what to do (esc) │": an optional frame/cursor, one digit, a dot or bracket.
const CHOICE = /^[\s│|]*(?:[❯›>▶]\s*)?([1-9])[.)]\s+(\S.*?)[\s│|]*$/u;

// lines: the bottom lines of the screen, top to bottom. → [{ n, label }] of the LAST run of consecutive numbered lines
// that starts at 1 and counts up by one (2–9 options), or [] when there is no such prompt.
export function findChoices(lines) {
  const tail = (Array.isArray(lines) ? lines : []).slice(-SCAN_LINES);
  let run = [], after = 0;
  for (const raw of tail) {
    const line = String(raw ?? '');
    const m = CHOICE.exec(line);
    const n = m ? Number(m[1]) : 0;
    if (n === 1) { run = [{ n, label: m[2].slice(0, LABEL_MAX) }]; after = 0; }
    else if (m && n === run.length + 1) { run.push({ n, label: m[2].slice(0, LABEL_MAX) }); after = 0; } // a wrapped option in between is fine
    else if (m) run = [];
    // Below the options Claude Code prints at most a hint line or two ("Esc to cancel"); more text means the list
    // was output from earlier (a numbered plan), not a question that waits now.
    else if (line.trim() !== '' && run.length && ++after > TRAILING_MAX) run = [];
  }
  return run.length >= MIN_CHOICES && run.length <= MAX_CHOICES ? run : [];
}

// The lines of the active buffer up to the cursor: a prompt written after clearing the screen sits near the top, with
// empty rows below it, so the bottom of the screen alone would miss it.
export function bottomLines(term) {
  const b = term.buffer.active, out = [];
  const end = b.baseY + b.cursorY + 1;
  for (let i = Math.max(0, end - SCAN_LINES); i < end; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
  return out;
}

// Shows the bar above `before` and keeps it in step with the screen. send(text) types into the terminal.
// Only the digit is sent: Claude Code's selection lists pick and confirm on the digit, and an extra Enter would
// land in the prompt that comes next. One tap answers one question (#714): the bar empties at once, and new buttons only
// work once they have been on screen for a moment, so a double tap cannot answer the next question too.
export function linkPrompts(term, send, before) {
  const bar = document.createElement('div');
  bar.className = 'keys hidden';
  bar.id = 'term-choices';
  bar.setAttribute('aria-label', t('Choices on the screen'));
  before.parentNode.insertBefore(bar, before);
  const arm = arming();
  let shown = '', timer = null;
  const refresh = () => {
    timer = null;
    const choices = findChoices(bottomLines(term));
    const key = JSON.stringify(choices);
    if (key === shown) return;
    shown = key;
    bar.replaceChildren(...choices.map((c) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'small'; b.dataset.choice = String(c.n);
      b.textContent = `${c.n}. ${c.label}`;
      arm.watch(b);
      return b;
    }));
    bar.classList.toggle('hidden', !choices.length);
    arm.show(choices.length ? key : null, /** @type {HTMLButtonElement[]} */ ([...bar.children]));
  };
  // Output comes in many small pieces; look once the screen is quiet for a moment.
  term.onWriteParsed(() => { clearTimeout(timer); timer = setTimeout(refresh, 120); });
  bar.addEventListener('click', (e) => {
    const n = /** @type {HTMLElement} */ (e.target).closest('button')?.dataset.choice;
    if (!n || !arm.ok(e, { keyboard: true })) return;
    send(n);
    shown = ''; arm.show(null, []); bar.replaceChildren(); bar.classList.add('hidden'); // the next output draws it again
    term.focus();
  });
  return { refresh };
}
