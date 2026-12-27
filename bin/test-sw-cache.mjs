#!/usr/bin/env node
// The service worker after an upgrade or a rollback: install takes over at once (skipWaiting), activate deletes every
// cache with another name and claims the open pages, so no old asset is served after a version change. Runs
// public/sw.js in a vm with a fake self/caches; the cache name must differ per build (the integration sets it).
import './fixtures/env.mjs';
import fs from 'node:fs';
import vm from 'node:vm';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${!c && extra ? ` — ${extra}` : ''}`); };
const src = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const name = src.match(/const CACHE = '([^']+)'/)?.[1];
ok(!!name && /^steward-offline-/.test(name), 'sw.js names its cache', String(name));

const store = new Map([['steward-offline-7', []], ['steward-offline-ui-202601010000', []], ['other-app', []]]);
const calls = [];
const listeners = {};
const self = {
  location: new URL('https://steward.test/sw.js'),
  addEventListener: (type, fn) => { listeners[type] = fn; },
  skipWaiting: () => { calls.push('skipWaiting'); return Promise.resolve(); },
  clients: { claim: () => { calls.push('claim'); return Promise.resolve(); } },
  registration: { showNotification: () => Promise.resolve() },
};
const caches = {
  open: async (n) => { if (!store.has(n)) store.set(n, []); return { addAll: async (list) => { store.get(n).push(...list); } }; },
  keys: async () => [...store.keys()],
  delete: async (n) => store.delete(n),
  match: async () => undefined,
};
vm.runInNewContext(src, { self, URL, caches, fetch: () => Promise.reject(new Error('offline')), Response: { error: () => null }, console });

const run = async (type) => { let p; listeners[type]({ waitUntil: (x) => { p = x; } }); await p; };
await run('install');
ok(calls.includes('skipWaiting'), 'install: the new worker does not wait for old tabs (skipWaiting)');
ok(store.has(name) && store.get(name).includes('/static/offline.html'), 'install: the offline page is in the new cache');
await run('activate');
ok([...store.keys()].join() === name, 'activate: every cache with another name is deleted (old version and rollback)', [...store.keys()].join());
ok(calls.includes('claim'), 'activate: the worker takes over the open pages (clients.claim)');
const nav = src.match(/addEventListener\('fetch'[\s\S]*?\n\}\);/)?.[0] || '';
// #452: what the offline page needs comes out of the cache when the network fails; everything else is left alone.
const answered = async (url, mode) => {
  let p = null;
  listeners.fetch({ request: { url, mode }, respondWith: (x) => { p = x; } });
  if (!p) return null;
  await p; return asked.at(-1);
};
const asked = [];
caches.match = async (key) => { asked.push(key); return { key }; };
ok(await answered('https://steward.test/memory', 'navigate') === '/static/offline.html', 'fetch: a page that cannot be reached gets the offline page');
const listed = store.get(name);
let all = listed.length >= 4;
for (const a of listed) all = all && await answered(`https://steward.test${a}`, 'no-cors') === a;
ok(all && listed.includes('/static/js/theme-boot.js'), 'fetch: every file of the cache list is answered from the cache', listed.join());
ok(await answered('https://steward.test/static/js/chat.js', 'cors') === null && await answered('https://other.test/static/style.css', 'no-cors') === null, 'fetch: other requests go untouched to the network');
ok(nav.includes('fetch(e.request).catch'), 'fetch: the network comes first');

console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
