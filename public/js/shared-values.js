// Values that the server and the pages must agree on, written once: lib/ imports this file too. No imports, no DOM.

// The effort levels, light to heavy, with their name in the interface (translated by the page).
export const EFFORT_NAMES = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'maximum' };
export const EFFORTS = Object.keys(EFFORT_NAMES);
// The model choice of a chat for the local model. The name is stored in the database; which model runs is up to lib/local.js.
export const LOCAL = 'lokaal-qwen4';
export const MESSAGE_PAGE = 300; // messages of a chat per request
export const STREAM_RETRY_MS = 2000; // the event stream connects again after this long
export const SCREENSHOT_MAX_MB = 5; // of an issue
// Use of a limit in percent from which it is shown as high and as critical.
export const HIGH_PCT = 70;
export const CRITICAL_PCT = 90;
// The tools of the CLI that write a file.
export const EDIT_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];
