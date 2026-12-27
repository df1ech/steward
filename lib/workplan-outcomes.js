// The results that count: an attempt before a re-run (#268) is kept, flagged `rerun`, but no longer counts (#397).
export const currentResults = (results) => (results || []).filter((r) => !r.rerun);

// Last outcome per item number: a retried item has two results (failed, then done) and only the last one counts (#166).
export function lastOutcomes(results) {
  const last = new Map();
  for (const r of currentResults(results)) last.set(r.number, r.outcome);
  const numbers = [...last.keys()].sort((a, b) => a - b);
  return { done: numbers.filter((n) => last.get(n) === 'done'), failed: numbers.filter((n) => last.get(n) !== 'done') };
}
