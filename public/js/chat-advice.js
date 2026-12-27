// Cost advice at the input field.
import { t } from './language.js';
import { DEFAULT_K, advice as costAdvice, ALWAYS_NEW, NEW_START } from './cost-advice.js';
import { $, k, st } from './chat-core.js';

// Cost advice at the input field: estimated tokens read for k calls appended or in a new chat (see
// cost-advice.js). For information only, blocks nothing; k is configurable (localStorage steward-advies-k).
const ADVICE_K = 'steward-advies-k';
const MAX_CALLS = 500;
const REFRESH_MS = 60_000;
const clampCalls = (n) => Math.max(1, Math.min(MAX_CALLS, n));
function adviceK() { try { return clampCalls(Number(localStorage.getItem(ADVICE_K)) || DEFAULT_K); } catch { return DEFAULT_K; } }
export function showAdvice() {
  const el = $('cost-advice'), ctx = st.usage?.context || 0;
  const on = !!(st.conversation && ctx);
  el.classList.toggle('hidden', !on);
  if (!on || el.contains(document.activeElement)) return;
  const a = costAdvice({ context: ctx, k: adviceK(), quietMs: st.lastCall ? Date.now() - st.lastCall : 0 });
  const field = document.createElement('input'); field.type = 'number'; field.min = '1'; field.max = String(MAX_CALLS); field.value = String(a.k);
  field.title = t('Number of calls you expect for the next task'); field.setAttribute('aria-label', field.title);
  field.addEventListener('change', () => { try { localStorage.setItem(ADVICE_K, String(clampCalls(Math.round(Number(field.value) || DEFAULT_K)))); } catch { /* no storage */ } field.blur(); showAdvice(); });
  const text = { short: t('continue here (only 1-2 calls)'), small: t('continue here (small context)'), full: t('new chat (context above {g})', { g: k(ALWAYS_NEW) }),
    limit: t('new chat, unless it must fetch more than ~{r} of knowledge from this chat', { r: k(a.limit) }),
    cold: t('new chat (cache expired), unless it must fetch more than ~{r} of knowledge', { r: k(a.limit) }) }[a.reason];
  const b = document.createElement('b'); b.textContent = text; if (a.choice !== 'continue') b.className = 'new';
  el.replaceChildren(document.createTextNode(t('Estimate for')), field, document.createTextNode(t('calls: continue ≈ {a} · new chat ≈ {n} + fetching{c} → ', { a: k(a.after), n: k(a.fresh), c: a.cold ? t(' (cache expired: first call ≈ 12×)') : '' })), b);
  el.title = t('Tokens read ≈ k × start context + 3000 × k²/2. Start context: this chat {c}, new chat ≈ {n}. Continuing pays off if (context − {n}) is smaller than the knowledge a new chat must fetch first. After 1 hour of silence the cache is gone.', { c: k(ctx), n: k(NEW_START) });
}
setInterval(() => { if (st.conversation) showAdvice(); }, REFRESH_MS);
