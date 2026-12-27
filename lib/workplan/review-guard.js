// Which plans have a Gemini review series running now (in this process). A work plan run refuses to start on such a
// plan (workplan.start), and a review refuses to start while the plan runs (lib/gemini-review.js checks workplan_runs).
// After a restart the set is empty, which matches: a series that a restart broke off is marked "interrupted".
const busy = new Set();
export const planBase = (name) => String(name || '').replace(/\.md$/, '');
export const markReview = (name, on) => (on ? busy.add(planBase(name)) : busy.delete(planBase(name)));
export const reviewRunning = (name) => busy.has(planBase(name));
