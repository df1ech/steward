// Waiting list in the main chat (#12): the sub-chats of the running work plan that wait for a go. Shows the full description
// of each pending action and answers it through POST …/workplan/sub/:sub/answer, the same decision path as the dialog in the
// sub-chat itself. A go applies only to the action shown (the digest goes along).
import { t } from './language.js';
import { api } from './api.js';
import { $, act, onlyMouse, showError, st, tvs } from './chat-core.js';
import { arming } from './arming.js';
// @ts-expect-error -- a URL that server.js maps onto lib/shown-text.js; tsc cannot resolve it (see globals.d.ts)
import { visibleText } from '/static/shared/shown-text.js';

let seq = 0; // a late answer of an older fetch must not overwrite a newer list
// Like the permission dialog (#334): the buttons answer only once this list has been on screen for a moment, so a tap
// meant for the card that stood there before does not answer the next one. The keyboard never answers (#594).
const arm = arming();
let armed = { key: null, buttons: [] };
// The permission dialog was put away over this list: a second tap meant for it must not answer a card behind it.
export function rearmGo() { arm.show(null, []); arm.show(armed.key, armed.buttons); }

function card(w, parentId, reload, buttons) {
  const box = document.createElement('div'); box.className = 'go-card'; box.dataset.sub = w.sub;
  const head = document.createElement('div'); head.className = 'go-head';
  head.textContent = visibleText(`${t('Item {p}', { p: w.point })} · [${w.machine}] ${w.captionV ? tvs(w.captionV) : w.caption}`);
  box.append(head);
  const more = document.createElement('details'); more.className = 'go-more';
  const sum = document.createElement('summary'); sum.textContent = t('Full description');
  const body = document.createElement('pre'); body.className = 'go-body';
  body.textContent = visibleText([w.plan || '', w.questions?.length ? w.questions.map((q) => q.question).join('\n') : '', w.input || ''].filter(Boolean).join('\n\n'));
  more.append(sum, body);
  more.open = true;
  box.append(more);
  const row = document.createElement('div'); row.className = 'go-actions';
  const answer = async (action) => {
    for (const b of row.querySelectorAll('button')) b.disabled = true;
    try { await api('POST', `/api/conversations/${parentId}/workplan/sub/${w.sub}/answer`, { id: w.id, action, expect: w.digest }); } catch (e) { showError(e); }
    reload();
  };
  const isQuestion = w.tool === 'AskUserQuestion';
  const guarded = (b, action) => {
    onlyMouse(b, () => { if (arm.ready()) answer(action); });
    buttons.push(b);
  };
  // "Allow" only when the server says the whole action is here: not when it is cut off, and not when the full texts
  // could not be fetched (the compact list has no `whole`).
  if (!isQuestion && w.whole !== true) {
    const note = document.createElement('p'); note.className = 'go-cut'; note.textContent = t('Not shown in full here: open the chat to allow this.');
    box.append(note);
  }
  if (!isQuestion && w.whole === true) {
    const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'choice go-allow'; yes.textContent = t('Allow');
    guarded(yes, 'allow');
    row.append(yes);
  }
  const no = document.createElement('button'); no.type = 'button'; no.className = 'choice go-deny'; no.textContent = isQuestion ? t('Skip question') : t('Deny');
  guarded(no, 'deny');
  const open = document.createElement('a'); open.href = '#'; open.className = 'go-open'; open.textContent = t('Open sub-chat');
  open.addEventListener('click', (e) => { e.preventDefault(); act.open(w.sub); });
  row.append(no, open);
  box.append(row);
  return box;
}

// go = the compact list from the workplan state (SSE); the full texts are fetched when something waits.
export async function showGo(go) {
  const el = $('workplan-go');
  if (!el) return;
  const n = ++seq;
  if (!go?.length) { el.classList.add('hidden'); el.replaceChildren(); armed = { key: null, buttons: [] }; arm.show(null, []); document.dispatchEvent(new Event('steward:go-list')); return; }
  const parentId = st.conversation;
  let list = go;
  try { const r = await api('GET', `/api/conversations/${parentId}/workplan/waiting`); if (n !== seq) return; if (r.waiting) list = r.waiting; } catch { /* the compact list still shows */ }
  if (n !== seq || parentId !== st.conversation) return;
  if (!list.length) { el.classList.add('hidden'); el.replaceChildren(); arm.show(null, []); return; } // answered meanwhile (#852)
  const title = document.createElement('div'); title.className = 'go-title';
  title.textContent = t('⏸ {n} sub-chat(s) waiting for your go', { n: list.length });
  const buttons = [];
  el.replaceChildren(title, ...list.map((w) => card(w, parentId, () => showGo(st.workplan?.go), buttons)));
  armed = { key: list.map((w) => `${w.id} ${w.digest}`).join(), buttons };
  arm.show(armed.key, buttons);
  el.classList.remove('hidden');
  document.dispatchEvent(new Event('steward:go-list'));
}
