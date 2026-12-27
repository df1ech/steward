// Live Markdown while an answer streams: text up to the last blank line outside an open ``` fence is "frozen" (rendered
// once with markdown(), never touched again); only the tail after it is re-rendered, at most once per animation frame.
// Every step goes through markdown() (safe-html.js). The finished message is rendered from the full text by the normal
// message code, so the end result is identical to markdown(fullText) whatever the tail looked like while streaming.
import { markdown } from './chat-markdown.js';
import { frozenEnd } from './live-split.js';

// The live answer: a frozen part (one block per freeze) and a tail, inside `el`.
export function liveMarkdown(el) {
  const frozen = document.createElement('div'); frozen.className = 'live-frozen';
  const tail = document.createElement('div'); tail.className = 'live-tail';
  el.append(frozen, tail);
  let text = '', done = 0, frame = 0;
  const render = () => {
    frame = 0;
    const end = frozenEnd(text);
    if (end > done) {
      const part = document.createElement('div'); markdown(part, text.slice(done, end));
      frozen.append(part); done = end;
    }
    markdown(tail, text.slice(done), { highlight: false }); // the finished message gets the colours
  };
  return {
    set(next) { text = next; if (!frame) frame = requestAnimationFrame(render); },
    flush() { if (frame) { cancelAnimationFrame(frame); render(); } },
    stop() { if (frame) cancelAnimationFrame(frame); frame = 0; },
  };
}
