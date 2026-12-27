// A write to Forgejo with its line in the history (#826). On Forgejo everything stands under the account of Steward, so only
// this line says who did it: user, action, repository and number, never the text. A failed write has a line as well: after
// a timeout it can have arrived all the same.
import { event } from './db.js';

const ACTIONS = { create: ['created', 'creating an issue in'], attach: ['attached a screenshot to', 'attaching a screenshot to'], comment: ['commented on', 'commenting on'], close: ['closed', 'closing'] };

/**
 * @template T
 * @param {{ by: string, action: 'create' | 'attach' | 'comment' | 'close', repo: string, number?: number | null }} what
 * @param {() => Promise<T>} write @returns {Promise<T>} the answer of write(); its error is thrown on
 */
export async function logged({ by, action, repo, number = null }, write) {
  const [done, doing] = ACTIONS[action];
  const line = (text, n, more) => event('forgejo', text, { user: by, action, repo, ...(n ? { number: n } : {}), ...more });
  let r;
  try { r = await write(); } catch (e) {
    line(`${by}: ${doing} ${repo}${number ? `#${number}` : ''} failed: ${e.message}`, number, { failed: true });
    throw e;
  }
  const n = number ?? /** @type {any} */ (r)?.number;
  line(`${by} ${done} issue ${repo}#${n}`, n, {});
  return r;
}
