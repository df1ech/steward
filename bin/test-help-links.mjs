#!/usr/bin/env node
// The table page, settings tab or window → section of the manual (public/js/help-links.js): every page of the menu, every
// page with a menu, every tab of Settings and every ? in a window has an entry, every entry is used, and every section
// exists in the built Help. The browser part is bin/test-help-links-browser.mjs.
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { appRoot, publicRoot } from './fixtures/browser.mjs';
import { counter } from './fixtures/harness.mjs';
import { HELP, NEW_TAB_PAGES } from '../public/js/help-links.js';
import { MENU_PAGES, MORE_PAGES } from '../public/js/pages.js';

const { ok, done } = counter();
const PAGE_OF_FILE = { app: '/' };
const NO_HELP_OF_ITS_OWN = '/help';
const matches = (text, re) => [...text.matchAll(re)].map((m) => m[1]);
const html = Object.fromEntries(fs.readdirSync(publicRoot).filter((f) => f.endsWith('.html')).map((f) => [f.slice(0, -'.html'.length), fs.readFileSync(path.join(publicRoot, f), 'utf8')]));

// ---------- what needs an entry ----------
const menu = [...MENU_PAGES, ...MORE_PAGES].map((p) => p.href);
const withMenu = Object.keys(html).filter((f) => html[f].includes('id="menu-list"')).map((f) => PAGE_OF_FILE[f] || `/${f}`);
const pages = [...new Set([...menu, ...withMenu])].filter((p) => p !== NO_HELP_OF_ITS_OWN);
const tabs = matches(html.settings, /role="tab"[^>]*data-tab="([^"]+)"/g).map((t) => `/settings#${t}`);
const marks = Object.values(html).flatMap((text) => matches(text, /data-help="([^"]+)"/g));
const inCode = matches(fs.readFileSync(path.join(publicRoot, 'js', 'chat-permission.js'), 'utf8'), /'(permission-plan)'/g); // the window has two forms
const needed = [...pages, ...tabs, ...marks, ...inCode];
const missing = (list, table) => list.filter((k) => !Object.hasOwn(table, k));
const unused = Object.keys(HELP).filter((k) => !needed.includes(k));

ok(pages.length >= 10 && tabs.length === 5, 'the pages and the tabs of Settings are read', `${pages.join()} ${tabs.join()}`);
ok(!missing(pages, HELP).length, 'every page of the menu and every page with a menu has its section', missing(pages, HELP).join());
ok(!missing(tabs, HELP).length, 'every tab of Settings has its section', missing(tabs, HELP).join());
ok(['permission', 'access', 'context'].every((m) => marks.includes(m)), 'the permission window, the access window and the context card have a ?', marks.join());
ok(!missing([...marks, ...inCode], HELP).length && inCode.length > 0, 'every ? is in the table', missing([...marks, ...inCode], HELP).join());
ok(!unused.length, 'the table has no entry that nothing uses', unused.join());
ok(NEW_TAB_PAGES.every((p) => pages.includes(p)) && ['/', '/split'].every((p) => NEW_TAB_PAGES.includes(p)), 'from the chat and side by side the Help opens in a new tab');

// ---------- the sections exist ----------
const built = path.join(appRoot, 'docs', 'manual', 'help');
const { chapters } = JSON.parse(fs.readFileSync(path.join(built, 'index.json'), 'utf8'));
const anchors = new Set(chapters.flatMap((c) => matches(fs.readFileSync(path.join(built, c.file), 'utf8'), /<h[2-4] id="([^"]+)"/g).map((id) => `${c.slug}#${id}`)));
const broken = (table) => Object.entries(table).filter(([, to]) => !anchors.has(to)).map(([k, to]) => `${k} → ${to}`);
ok(anchors.size > 100 && !broken(HELP).length, 'every section in the table exists in the manual', broken(HELP).join(' | '));

// ---------- the checks see a fault ----------
const { '/status': _, ...without } = HELP;
ok(missing(pages, without).join() === '/status' && broken({ ...HELP, '/users': 'settings#gone' }).length === 1, 'a missing page and a missing section are both found');
done();
