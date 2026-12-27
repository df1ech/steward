// "Send again" under an own message that got no answer (#179): a restart, an outage or an error broke the turn off
// before Claude did anything. Shown under the last own message when the chat is idle and nothing from Claude
// (answer, thinking, action) came after it. A tap sends the same text and attachments once more.
import { t } from './language.js';
import { fetchFile } from './api.js';
import { $, barButton, showError, st } from './chat-core.js';
import { sendText } from './chat-send.js';

const box = $('messages');
const messages = new WeakMap(); // message element → message object (text, attachments)
const CLAUDE_SEL = ['assistant', 'subagent', 'thinking', 'action', 'result'].map((r) => `.message.${r}`).join(', ');
const IDLE = ['done', 'error'];

export function rememberUser(el, b) { messages.set(el, b); }
export const messageOf = (el) => messages.get(el);

const base64 = (blob) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => fail(r.error);
  r.readAsDataURL(blob);
});
async function attachmentsOf(b, chat) {
  const out = [];
  for (const a of b.details?.attachments || []) {
    const f = await fetchFile(`/api/attachments/${chat}/${encodeURIComponent(a.file)}`);
    const blob = await (await fetch(f.url)).blob(); URL.revokeObjectURL(f.url);
    out.push({ name: a.name, type: a.type, data: await base64(blob) });
  }
  return out;
}

function unanswered() {
  if (!IDLE.includes(st.status) || st.forkOnlyRead) return null; // a read-only fork subchat cannot send (#206)
  const list = box.querySelectorAll(':scope > .message.user');
  const last = list[list.length - 1];
  if (!last || !messages.has(last)) return null;
  const b = messages.get(last);
  if (String(b.text || '').trim().startsWith('/')) return null; // a slash command answers with a notice, not with Claude
  for (let n = last.nextElementSibling; n; n = n.nextElementSibling) if (n.matches(CLAUDE_SEL) || n.querySelector(CLAUDE_SEL)) return null; // also inside a grouped work block
  return last;
}

function update() {
  const el = unanswered(), now = box.querySelector('.resend-bar');
  if (now && now.parentNode === el) return;
  now?.remove();
  if (!el) return;
  const b = messages.get(el);
  const bar = document.createElement('div'); bar.className = 'bar resend-bar';
  const button = barButton(t('↻ Send again'), t('This message got no answer (restart, outage, …): send it once more'), async () => {
    button.disabled = true;
    const target = st.conversation;
    try { await sendText(b.text || '', await attachmentsOf(b, target), { target }); bar.remove(); } catch (e) { button.disabled = false; showError(e); }
  });
  bar.append(button); el.append(bar);
}

let queued = false;
const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; update(); }); } };
new MutationObserver(later).observe(box, { childList: true });
new MutationObserver(later).observe($('status-short'), { attributes: true, attributeFilter: ['class'] });
