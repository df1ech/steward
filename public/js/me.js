// Who is signed in, asked once per page and shared. A part of a page that is for admins asks isAdmin() before it calls its
// route: a refused call is written in the history as role-denied, and real attempts drown between those of ordinary visits
// (#860; bin/test-role-pages.mjs counts them).
import { api } from './api.js';

let asked = null;
export const me = () => {
  asked ||= api('GET', '/api/me').catch((e) => { asked = null; throw e; }); // a failed one is asked again
  return asked;
};
// There are two roles (lib/users.js): whoever is not a user is an admin. Unknown (no answer) counts as no admin here.
export const isAdmin = () => me().then((x) => x.role !== 'user', () => false);
