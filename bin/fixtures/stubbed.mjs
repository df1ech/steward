// The start of a browser test against a stub API that answers per request: a launched browser, the check list, and a
// wait for answers that have to be slow. Import after ./env.mjs.
import { loadChromium, listingReporter } from './browser.mjs';

const chromium = await loadChromium();
export const { ok, finish } = listingReporter(300);
export const browser = await chromium.launch();
export const now = Date.now();
export const later = (ms) => new Promise((r) => { setTimeout(r, ms); });
