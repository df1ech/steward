// The answer that is still being written: one element at the bottom of the chat.
import { $, st } from './chat-core.js';
import { kick } from './chat-follow.js';
import { liveMarkdown } from './live-markdown.js';

export function delta(text) {
  if (!st.live) {
    st.live = document.createElement('div'); st.live.className = 'message assistant live';
    const i = document.createElement('div'); i.className = 'content'; st.live.append(i);
    st.liveMd = liveMarkdown(i);
    $('messages').append(st.live);
  }
  st.liveText += text;
  st.liveMd.set(st.liveText);
  kick();
}
export const dropLive = () => { st.liveMd?.stop(); st.live?.remove(); st.live = null; st.liveText = ''; };
