// Item verifier (#298): ticket numbers named in an item's report must exist and have a body. Read-only (getIssue).
// Only explicit references count: "<repo> #<n>", "<org>/<repo>#<n>" or an issue URL; the repository must be one of
// config.forgejo.repos (a short name is matched against the part after the "/"). Prose such as "issue #5" is ignored.
// Forgejo off or unreachable, or the verifier itself failing = skipped with a warning, never a red item.
import { config } from '../config.js';
import { enabled, getIssue } from '../forgejo.js';
import { MINUTE } from '../time.js';
import { tk as tt } from '../text.js';
import { gateCheck } from './check-cmd.js';

const NAME = '[A-Za-z0-9][\\w.-]*';
const REF = new RegExp(`(?<![\\w/.-])(?:https?://[^\\s/]+/)?((?:${NAME}/)?${NAME})(?:/issues/|\\s*#)(\\d{1,7})\\b`, 'g');
const TIMEOUT_MS = MINUTE;

// → [{ repo, number }] unique, only for repositories in config.forgejo.repos.
export function findRefs(text, repos = config.forgejo.repos) {
  const out = new Map();
  for (const m of String(text || '').matchAll(REF)) {
    const name = m[1];
    const full = repos.find((r) => r === name) || (name.includes('/') ? null : repos.find((r) => r.split('/').pop() === name));
    if (full) out.set(`${full}#${m[2]}`, { repo: full, number: Number(m[2]) });
  }
  return [...out.values()];
}

// → { status: 'ok' | 'red' | 'skipped', reason, warning? }. get is injectable for tests. since = the start of the item: a
// ticket without text that already existed then is only named by the item, not made by it, and gives a warning (#910).
/** @param {string} text @param {{ get?: Function, on?: () => boolean, timeoutMs?: number, since?: number }} [options] */
export async function verifyRefs(text, { get = getIssue, on = enabled, timeoutMs = TIMEOUT_MS, since = 0 } = {}) {
  try {
    const refs = findRefs(text);
    if (!refs.length) return { status: 'ok', reason: '' };
    if (!on()) return { status: 'skipped', reason: 'Forgejo is off, ticket references not verified' };
    const bad = [], old = [];
    let timer;
    const work = Promise.all(refs.map(async (r) => {
      try { const i = await get(r.repo, r.number); if (!String(i.body || '').trim()) (since && Date.parse(i.created) < since ? old : bad).push(`${r.repo} #${r.number} has no body`); }
      catch (e) { if (/\b404\b|not found/i.test(String(e.message))) bad.push(`${r.repo} #${r.number} does not exist`); else throw e; }
    }));
    await Promise.race([work, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('time-out')), timeoutMs); })]).finally(() => clearTimeout(timer));
    if (bad.length) return { status: 'red', reason: `ticket check: ${bad.join('; ')}` };
    return { status: 'ok', reason: '', ...(old.length ? { warning: `ticket check: ${old.join('; ')} (older than this item)` } : {}) };
  } catch (e) {
    return { status: 'skipped', reason: `ticket references not verified: ${e.message}` };
  }
}

// Gate in assess(), beside the "Check:" gate: first the ticket references of the answer, then the check. slot.refsDone = the
// number of the item that was checked: a bundled item in the same slot gets a check of its own.
// true = it took over closing the item (asynchronously).
export function gateItem(h, run, slot, point, answer) {
  const number = slot.current;
  if (slot.refsDone === number || !findRefs(answer).length) return gateCheck(h, run, slot, point, answer);
  if (slot.refsBusy) return true;
  slot.refsBusy = true;
  const goOn = (/** @type {string} */ skipped, warning = '') => {
    slot.refsBusy = false;
    if (!run.slots.includes(slot) || slot.current !== number) return; // closed meanwhile (stop button)
    slot.refsDone = number;
    const said = skipped || warning, note = said ? `${answer}\n\n(${said})` : answer;
    const notRun = skipped ? tt('tickets NOT checked: {r}', { r: tt(skipped) }) : warning;
    if (!gateCheck(h, run, slot, point, note, notRun)) h.closePoint(run, slot, 'done', note, '', { notRun });
  };
  // Over all attempts of this item: a ticket made by an earlier one is still made by the item.
  const since = Math.min(slot.pointStart || Date.now(), ...(run.results || []).filter((r) => r.number === number && r.started).map((r) => r.started));
  verifyRefs(answer, { since }).then((r) => {
    if (r.status !== 'red') return goOn(r.status === 'skipped' ? r.reason : '', r.warning);
    slot.refsBusy = false;
    if (!run.slots.includes(slot) || slot.current !== number) return;
    slot.refsDone = number;
    return h.closePoint(run, slot, 'failed', `${answer}\n\n${r.reason}`, r.reason);
  }).catch((e) => goOn(`ticket verifier failed: ${e.message}`));
  return true;
}
