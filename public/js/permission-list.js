// The open permission questions of this page (st.permissions), kept equal to what the server still has open (#420):
// a question that was answered elsewhere, or that a restart of Steward ended, must not stay on screen.
import { st } from './chat-core.js';

const GONE_KEEP = 200;
const gone = new Set(); // ids the server closed; a late answer of an older request must not bring them back

export function addRequest(a) {
  if (!gone.has(a.id) && !st.permissions.some((x) => x.id === a.id)) st.permissions.push(a);
}
export function closeRequest(id) {
  gone.add(id);
  if (gone.size > GONE_KEEP) gone.delete(gone.values().next().value);
  st.permissions = st.permissions.filter((a) => a.id !== id);
}
export const takeRequest = (a) => { st.permissions = st.permissions.filter((x) => x !== a); };
// Answering failed. 404 = the question no longer exists; otherwise it is still open on the server and comes back in front.
export function answerFailed(a, e) {
  if (e?.status === 404) closeRequest(a.id);
  else if (!gone.has(a.id) && !st.permissions.some((x) => x.id === a.id)) st.permissions.unshift(a);
}
// The server's list is leading. known = the ids this page had before it asked for that list: one of those that is not
// in the list is over. A question that came in over the stream in the meantime is not in known and stays.
export const knownRequests = (conversation = null) => new Set(st.permissions.filter((a) => conversation === null || a.conversation === conversation).map((a) => a.id));
export function dropClosed(known, open) {
  const ids = new Set(open);
  st.permissions = st.permissions.filter((a) => !known.has(a.id) || ids.has(a.id));
}
