// The "Collapse turns" preference (#138): on unless it was switched off. In localStorage so the chat reads it
// synchronously, and the settings page (another document) only has to write it; the chat follows via the storage event.
export const COLLAPSE_KEY = 'steward-collapse-turns';
export function collapseTurns() {
  try { return localStorage.getItem(COLLAPSE_KEY) !== '0'; } catch { return true; }
}
export function setCollapseTurns(on) {
  try { localStorage.setItem(COLLAPSE_KEY, on ? '1' : '0'); } catch { /* no storage: the choice lasts until reload */ }
}
