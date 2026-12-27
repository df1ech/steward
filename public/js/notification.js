// a monitoring alert (Checkmk) as a diagnosis chat. The link /nieuw?melding=<base64url-JSON> is
// checked here, both by the server (route /nieuw) and in the browser (chat.js). No DOM, so that Node can load it too.
// Invalid = null. Nothing is ever sent automatically: the user taps send.
export const MAX_LENGTH = 2800; // characters base64url (~2 KB JSON)
const FIELDS = { source: 40, host: 100, service: 150, state: 20, output: 1000 };

function decode(b64) {
  const s = b64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function readNotification(b64) {
  if (typeof b64 !== 'string' || b64.length > MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(b64)) return null;
  let o;
  try { o = JSON.parse(decode(b64)); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const m = {};
  for (const [k, v] of Object.entries(o)) {
    if (!Object.hasOwn(FIELDS, k) || typeof v !== 'string' || v.length > FIELDS[k]) return null;
    m[k] = v.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim(); // flatten line breaks and control characters
  }
  if (!m.host || !m.state) return null;
  m.source ||= 'Checkmk'; m.service ||= ''; m.output ||= '';
  return m;
}
