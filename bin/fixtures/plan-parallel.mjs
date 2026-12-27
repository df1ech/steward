// A fixture work plan with two parallel items (never a real plan): the plan panel answer for the live board, in the
// stages of a run. `stage` 1 = items 2 and 3 busy in parallel, 2 = item 2 done and item 3 busy, 3 = both done.
// An old-style point (no model/tokens/since) is included on purpose: the board must still show it.
export function parallelPlan(stage = 1) {
  const state = (n) => (n === 1 ? 'done' : n === 4 ? 'open' : stage >= 3 ? 'done' : n === 2 && stage >= 2 ? 'done' : 'busy');
  const extra = (n) => (state(n) === 'busy' ? { sub: `sub-${n}`, model: 'claude-sonnet-5-6', tokens: 1200 * n, since: Date.now() - 125_000, peak: 40_000 } : n === 3 ? { sub: 'sub-3', model: 'claude-sonnet-5-6', tokens: 3600 } : {});
  const points = [1, 2, 3, 4].map((n) => ({ number: n, ready: n === 1, title: `${n}. parallel item ${n}`, state: state(n), outcome: null, rule: '', sub: n === 1 ? 'sub-1' : null, ...extra(n) }));
  const text = '# Work plan: Parallel fixture\n\n' + points.map((p) => `- [${p.ready ? 'x' : ' '}] ${p.title}`).join('\n') + '\n';
  return { name: 'plan-par.md', title: 'Parallel fixture', text, masked: false, changed: Date.now(), points, status: stage >= 3 ? 'done' : 'busy', runStatus: 'running', parent: 'c1', started: Date.now() - 300_000, versions: [], lint: [] };
}
