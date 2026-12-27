// While a chat is being fetched, the events of the stream about it wait (chat-open.js holds, chat-stream.js queues):
// shown at once they would land in the empty list, above the history that arrives later.
let held = null, heldFor = null;

export function holdEvents(conversation) {
  if (heldFor !== conversation) held = [];
  held ??= [];
  heldFor = conversation;
}
/** Runs fn now, or keeps it until the chat is there. seq = the number of its event. */
export function inOrder(conversation, seq, fn) {
  if (held && conversation === heldFor) held.push([seq, fn]); else fn();
}
// The chat is shown: what the server's answer already includes (up to `upto`) is skipped, the rest runs in order.
export function releaseEvents(upto = 0) {
  const waiting = held || [];
  held = null; heldFor = null;
  for (const [seq, fn] of waiting) if (!(seq <= upto)) fn();
}
export const dropEvents = () => { held = null; heldFor = null; };
