// The one place with the options and environment for running git in a folder Steward does not trust: the repo's own
// .git/config and attributes can name programs, and whoever can write two small files there must not get them started.
// Used by the git view (lib/repo-view.js) and the code review (lib/code-review/source.js).
import { spawn } from 'node:child_process';
import { run } from './exec.js';

// In front of the sub command. An option given with -c wins from every config file.
export const GIT_SAFE_OPTIONS = Object.freeze(['--no-pager', ...[
  'core.fsmonitor=false', 'core.hooksPath=/dev/null', 'core.pager=cat', 'diff.external=',
  'diff.submodule=short', 'status.submoduleSummary=false', // both can start a git inside a submodule, with that repo's config
  'log.showSignature=false', // starts gpg.program
].flatMap((o) => ['-c', o])]);

// No pager, no question on a terminal, and no download of missing objects of a partial clone (that starts the transport
// program the config names).
export const GIT_SAFE_ENV = Object.freeze({ GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_EXTERNAL_DIFF: '',
  GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' });

// Environment without anything from the service's own environment or config files that could steer git.
const CLOSED_ENV = Object.freeze({ PATH: process.env.PATH || '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', ...GIT_SAFE_ENV });

const CONFIG_MAX = 1024 * 1024;
const FILTER_KEYS = '^filter\\..*\\.(clean|smudge|process|required)$';

/** @param {string} cwd @param {string[]} args @param {{ timeoutMs: number, outMax: number, errMax: number, env?: object }} limits */
export function safeGit(cwd, args, { env = {}, ...limits }) {
  const spawner = (cmd, a, o) => spawn(cmd, a, { ...o, cwd, env: { ...CLOSED_ENV, ...env } });
  return run('git', [...GIT_SAFE_OPTIONS, ...args], { ...limits, spawner });
}

// Environment that switches off every filter driver the repo's config defines, for the commands that read the work tree:
// status and diff run filter.<name>.clean on changed files. There is no option for "no filters", so each name is set to
// empty. Passed as GIT_CONFIG_* and not with -c, because -c splits at the first '=' and a name may contain one. The
// config is read without a scope: --local would miss .git/config.worktree. → env, or null when the config is unreadable.
export async function filtersOff(cwd, timeoutMs) {
  const r = await safeGit(cwd, ['config', '--includes', '--name-only', '-z', '--get-regexp', FILTER_KEYS], { timeoutMs, outMax: CONFIG_MAX, errMax: 4000 });
  if (r.code === 1) return {}; // no match
  if (r.code !== 0 || r.truncated) return null;
  const keys = [...new Set(r.stdout.split('\0').filter(Boolean))];
  return Object.fromEntries([['GIT_CONFIG_COUNT', String(keys.length)],
    ...keys.flatMap((k, i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, k.endsWith('.required') ? 'false' : '']])]);
}
