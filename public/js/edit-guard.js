// Asks before the browser's Back/Forward (a hashchange) throws away typed text (#333, #440). Call it before the page adds
// its own hashchange listener: a refusal stops the other listeners and puts the address back.
// → { sync() }: call after history.replaceState, which changes the address without a hashchange.
import { t } from './language.js';

// The same question for the pages' own buttons.
export const leaveOk = (dirty) => !dirty || confirm(t('Your changes will be lost. Continue anyway?'));

export function guardEdits(isDirty, discard) {
  let at = location.hash;
  addEventListener('hashchange', (e) => {
    if (isDirty()) {
      if (!leaveOk(true)) {
        e.stopImmediatePropagation();
        history.pushState(null, '', at || location.pathname);
        return;
      }
      discard();
    }
    at = location.hash;
  });
  return { sync: () => { at = location.hash; } };
}
