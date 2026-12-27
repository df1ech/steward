// Optional git worktree per work plan item (#114): header line "Worktree: <absolute repo path>".
// Steward does not run git itself: the sub-chat gets exact instructions (fixed branch and path per item) and does the git
// work through its normal, permission-checked Bash calls, so no level or machine rule is bypassed. A plan without the
// line is unchanged.
import { readWorktree } from './plan.js';

const SAFE = /^[\w.-]+$/;

// Where item n of plan `name` works. null = this plan has no (valid) Worktree line.
export function worktreeOf(run, number) {
  const repo = readWorktree(String(run.context || '').split('\n'));
  // nosemgrep: regex_dos — one anchored character class, linear in the (short) plan name
  if (!repo || repo === 'invalid' || !SAFE.test(String(run.name)) || !Number.isInteger(number)) return null;
  const leaf = `${run.name}-${number}`;
  return { repo, branch: `wp/${leaf}`, path: `${repo}-wp/${leaf}` };
}

// The text added to the task of an item (empty without a Worktree line).
export function worktreeNote(run, number) {
  const w = worktreeOf(run, number);
  if (!w) return '';
  return `

# Git worktree for this item
This plan isolates every item in its own git worktree of ${w.repo}. Work ONLY in ${w.path}, never in ${w.repo} itself.
1. Create it first (skip when it already exists, e.g. after a restart): \`git -C ${w.repo} worktree add ${w.path} -b ${w.branch}\` (if the branch exists: \`git -C ${w.repo} worktree add ${w.path} ${w.branch}\`).
2. Commit your work on branch ${w.branch}.
3. Guarded merge at the end, only if ${w.repo} has a clean working tree (\`git -C ${w.repo} status --porcelain\` prints nothing): \`git -C ${w.repo} merge --no-ff ${w.branch}\`. On a conflict or a dirty tree run \`git -C ${w.repo} merge --abort\` (if a merge started), do not force anything, and report branch ${w.branch} and path ${w.path} in your RESULT line instead.
4. After a clean merge remove the worktree (\`git -C ${w.repo} worktree remove ${w.path}\`) and keep the branch.`;
}
