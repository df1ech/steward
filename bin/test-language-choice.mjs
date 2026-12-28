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
ok(!L.applySiteLanguage({ language: 'nl' }) && L.language() === 'en' && store.get('steward-taal') === 'en', 'also when the settings arrive before the role is known');
ok(L.applySiteLanguage({ language: 'nl', role: 'admin' }) && L.language() === 'nl', 'an admin follows the setting');

const { app, db } = await routeApp((await import('../lib/settings.js')).routes);
for (const role of ['user', 'admin']) {
  const r = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: makeUser(db, `l-${role}`, role).cookie }, remoteAddress: '127.0.0.1' });
  ok(r.statusCode === 200 && r.json().role === role && ['nl', 'en'].includes(r.json().language), `GET /api/settings names the role (${role})`, String(r.statusCode));
}
await app.close();

// #881: a browser with nothing stored starts in the language of the page, which the server sets to that of the site.
let load = 0;
const fresh = (stored, pageLang) => {
  store.clear();
  if (stored) store.set('steward-taal', stored);
  Object.assign(globalThis, { document: { documentElement: { lang: pageLang }, querySelectorAll: () => [] } });
  return import(`../public/js/language.js?load=${++load}`);
};
for (const [stored, pageLang, want] of [[null, 'en', 'en'], [null, 'nl', 'nl'], [null, '', 'nl'], [null, 'de', 'nl'], ['nl', 'en', 'nl'], ['en', 'nl', 'en']]) {
  const got = (await fresh(stored, pageLang)).language();
  ok(got === want, `first load with ${stored ?? 'nothing'} stored and <html lang="${pageLang}">: ${want}`, got);
}
// #880: a name of every object is not a text of the dictionary.
const nl = await fresh('nl', 'nl');
for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf']) {
  let got;
  try { got = [nl.t(name), nl.t(name, { n: 1 }), nl.tIn('nl', name), nl.tv({ s: name })]; } catch (e) { got = [e.message]; }
  ok(got.every((x) => x === name) && got.length === 4, `t('${name}') is the text itself`, String(got).slice(0, 80));
}
ok(nl.t('Save') === 'Opslaan', 'a text of the dictionary is translated');

const { sendCached, setPageLanguage } = await import('../lib/static-cache.js');
const { default: Fastify } = await import('fastify');
const { appRoot } = await import('./fixtures/browser.mjs');
const pages = Fastify();
pages.get('/:page', (req, reply) => sendCached(req, reply, `${appRoot}/public/${/** @type {{ page: string }} */ (req.params).page}.html`, 'text/html'));
let site = 'nl';
setPageLanguage(() => site);
const names = (await import('node:fs')).readdirSync(`${appRoot}/public`).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5));
for (const language of ['nl', 'en', 'nl']) {
  site = language;
  const got = await Promise.all(names.map((p) => pages.inject({ url: `/${p}` })));
  const wrong = names.filter((_, i) => !got[i].body.includes(`<html lang="${language}">`));
  ok(names.length > 8 && !wrong.length, `every page comes with <html lang="${language}">`, wrong.join());
}
const first = await pages.inject({ url: '/login' });
site = 'en';
const again = await pages.inject({ url: '/login', headers: { 'if-none-match': first.headers.etag } });
ok(again.statusCode === 200, 'a change of the site language is not answered with 304', String(again.statusCode));
await pages.close();
done();
