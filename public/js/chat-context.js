// Context card: what fills the context window of this chat.
import { t, loc } from './language.js';
import { $, k, paragraph, st } from './chat-core.js';

// Series colours come from the theme (--series-N in style.css).
const COLORS = Array.from({ length: 10 }, (_, i) => `var(--series-${i + 1})`);
export function contextCard() {
  const el = $('context-content'); el.replaceChildren();
  const c = st.contextInfo;
  if (!c) {
    el.append(paragraph(st.usage ? t('Context now: {a} tokens. The breakdown appears after Claude\'s next answer.', { a: k(st.usage.context) }) : t('No chat yet.')));
  } else {
    const used = c.share.filter((d) => d.kind === 'used');
    const max = c.max || c.total || 1;
    el.append(paragraph(t('{a} of {b} tokens ({p}%) · model {m} · compact at {s}', { a: k(c.total), b: k(max), p: Math.round((c.total / max) * 100), m: c.model || '?', s: k(c.summarize) }), ''));
    const bar = document.createElement('div'); bar.className = 'context-bar';
    used.forEach((d, i) => { const s = document.createElement('span'); s.style.width = `${(d.tokens / max) * 100}%`; s.style.background = COLORS[i % COLORS.length]; s.title = `${t(d.name)}: ${k(d.tokens)}`; bar.append(s); });
    el.append(bar);
    const table = document.createElement('table'); table.className = 'context-table';
    const row = (color, name, tokens, sub = false) => {
      const tr = document.createElement('tr'); if (sub) tr.className = 'sub';
      const a = document.createElement('td'); if (color) { const b = document.createElement('span'); b.className = 'dot'; b.style.background = color; a.append(b); }
      const n = document.createElement('td'); n.textContent = name;
      const w = document.createElement('td'); w.className = 'number'; w.textContent = k(tokens);
      const pc = document.createElement('td'); pc.className = 'number'; pc.textContent = `${((tokens / max) * 100).toFixed(1)}%`;
      tr.append(a, n, w, pc); table.append(tr);
    };
    used.forEach((d, i) => {
      row(COLORS[i % COLORS.length], t(d.name), d.tokens);
      if (/^messages$/i.test(d.name) && c.messages) { // nosemgrep: regex_dos — anchored literal
        row(null, t('· actions and their output'), c.messages.actions, true); row(null, t('· Claude\'s answers'), c.messages.claude, true);
        row(null, t('· your messages'), c.messages.you, true); if (c.messages.attachments) row(null, t('· attachments'), c.messages.attachments, true);
      }
    });
    for (const d of c.share.filter((x) => x.kind !== 'used')) row(null, `${t(d.name)}${d.kind === 'deferred' ? t(' (not loaded)') : ''}`, d.tokens, true);
    el.append(table);
    if (c.messages?.perTool?.length) el.append(paragraph(t('Largest actions: {l}', { l: c.messages.perTool.map((x) => `${x.name} ${k(x.tokens)}`).join(', ') })));
    if (c.mcp?.length) el.append(paragraph(t('MCP servers: {l}', { l: c.mcp.map((x) => `${x.name} ${k(x.tokens)}`).join(', ') })));
    if (c.memory?.length) el.append(paragraph(t('Memory files: {l}', { l: c.memory.map((x) => `${x.filePath.split('/').pop()} ${k(x.tokens)}`).join(', ') })));
    el.append(paragraph(t('As of {t}.', { t: new Date(c.time).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' }) })));
  }
  $('context-card').classList.remove('hidden');
}
