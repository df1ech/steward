// What every page needs before it draws (#858): the site's names and models, its date format and its language, from
// GET /api/settings. And the retry of a part that could not be loaded (#856, #859).
import { api } from './api.js';
import { applySiteLanguage } from './language.js';
import { setSite } from './site.js';

export const RETRY_MS = 5000;
let started = null;
// → the settings, or null when they could not be had (the next call asks again).
export function siteReady() {
  started ||= api('GET', '/api/settings').then((i) => { setSite(i.site); applySiteLanguage(i); return i; }).catch(() => { started = null; return null; });
  return started;
}

const timers = new Map();
// One pending timer per `key`: a part that is asked for again meanwhile does not get a second chain.
export function later(key, fn) {
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(fn, RETRY_MS));
}
// A restart (502) or a dropped network passes; a refusal does not.
export const transient = (e) => !e?.status || e.status >= 500;
