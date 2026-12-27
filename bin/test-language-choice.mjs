// The language of a person with role user: chosen on a page it stays, whatever the site's setting is (#460). An admin
// follows the setting, because there the choice is the setting. Usage: node bin/test-language-choice.mjs
import './fixtures/env.mjs';
import { tempData, counter, makeUser, routeApp } from './fixtures/harness.mjs';

tempData('language-choice');
const { ok, done } = counter();

const store = new Map();
Object.assign(globalThis, { localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, document: { documentElement: {}, querySelectorAll: () => [] } });
const L = await import('../public/js/language.js');

ok(L.applySiteLanguage({ language: 'en', role: 'user' }) && L.language() === 'en', 'a user without a choice gets the language of the site');
ok(L.applySiteLanguage({ language: 'nl', role: 'user' }) && L.language() === 'nl', 'and follows when the site changes');
L.chooseLanguage('en');
ok(!L.applySiteLanguage({ language: 'nl', role: 'user' }) && L.language() === 'en' && store.get('steward-taal') === 'en', 'the own choice of a user stays, also for the next page');
ok(L.applySiteLanguage({ language: 'nl', role: 'admin' }) && L.language() === 'nl', 'an admin follows the setting');

const { app, db } = await routeApp((await import('../lib/settings.js')).routes);
for (const role of ['user', 'admin']) {
  const r = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: makeUser(db, `l-${role}`, role).cookie }, remoteAddress: '127.0.0.1' });
  ok(r.statusCode === 200 && r.json().role === role && ['nl', 'en'].includes(r.json().language), `GET /api/settings names the role (${role})`, String(r.statusCode));
}
await app.close();
done();
