import { config } from './config.js';

// The address the browser uses (scheme, name and port), for everything that compares or prints it: auth.origin, else that of
// server.public_url, else https://<rp_id>. A public_url that no passkey of this rp_id works on (another name, no https)
// says nothing about the login page. Without a certificate it is http://localhost (lib/config-rules.js plainHttpProblems).
export function siteOrigin({ auth, server } = /** @type {any} */ (config)) {
  if (auth.origin) return auth.origin;
  if (server.tls?.mode === 'none') return new URL(server.public_url || `http://localhost:${server.port}`).origin;
  if (URL.canParse(server.public_url)) {
    const u = new URL(server.public_url);
    if (u.protocol === 'https:' && (u.hostname === auth.rp_id || u.hostname.endsWith(`.${auth.rp_id}`))) return u.origin;
  }
  return auth.rp_id ? `https://${auth.rp_id}` : '';
}
