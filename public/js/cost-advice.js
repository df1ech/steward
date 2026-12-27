// Cost advice "new chat or append". Pure calculation without DOM: the chat (line at the
// input field) and the work plan runner (bundling small items) use the same numbers.
// Model: a task with k calls reads ≈ k × start context + GROEI × k²/2 tokens. A new chat starts with ≈ NIEUW_START;
// an existing chat with its current context. Appending pays off if (context − NIEUW_START) < R, where R is the knowledge that
// a new chat has to fetch first. If the cache has expired (> 1 hour quiet), the first call costs ≈ 12× as much.
export const NEW_START = 40_000;
export const GROWTH = 3_000;
export const ALWAYS_NEW = 80_000;
export const CACHE_MS = 60 * 60_000;
export const CACHE_FACTOR = 12;
export const DEFAULT_K = 20;

export const readTokens = (k, start) => k * start + GROWTH * k * k / 2;

// context = current context of the chat; stilMs = time since the last call (0 = unknown or just active).
// Returns both estimates, the limit for R and the advice ('continue' | 'new' | 'depends').
export function advice({ context = 0, k = DEFAULT_K, quietMs = 0 } = {}) {
  k = Math.max(1, Math.round(Number(k) || DEFAULT_K));
  const cold = quietMs > CACHE_MS;
  const extraCold = cold ? (CACHE_FACTOR - 1) * context : 0; // first call without cache
  const after = readTokens(k, context) + extraCold;
  const fresh = readTokens(k, NEW_START);
  // R limit: a new chat is cheaper as long as it has to fetch less than this much knowledge (it carries that R along k times).
  const limit = Math.max(0, Math.round((after - fresh) / k));
  let choice, reason;
  if (k <= 2 && !cold) { choice = 'continue'; reason = 'short'; }
  else if (context > ALWAYS_NEW) { choice = 'new'; reason = 'full'; }
  else if (limit < 5_000) { choice = 'continue'; reason = 'small'; }
  else { choice = 'depends'; reason = cold ? 'cold' : 'limit'; }
  return { k, context, cold, after, fresh, limit, choice, reason };
}
