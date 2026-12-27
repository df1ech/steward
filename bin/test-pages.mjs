// Paging of the chat list and of the messages of a chat (GET /api/conversations?view=…, GET /api/conversations/:id?limit=…),
// for an admin and for a user (own chats only), plus the indexes the queries use. Usage: node bin/test-pages.mjs
import './fixtures/env.mjs';
import path from 'node:path';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';
const tmp = tempData('pages');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();
const { app, db, agent } = await chatApp();
const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const get = async (who, url) => { const r = await app.inject({ method: 'GET', url, headers: { cookie: who.cookie } }); return { code: r.statusCode, body: r.json() }; };

// 3 active and 250 archived chats of the admin, 2 active and 3 archived of alice; updated = distinct, increasing.
let t = 1_000_000;
const mk = (owner, archived) => { const id = agent.fresh('ask', 'sonnet', 'low', { owner }); db.prepare('UPDATE conversations SET archived = ?, updated = ? WHERE id = ?').run(archived, ++t, id); return id; };
for (let i = 0; i < 3; i++) mk(admin.id, 0);
const archivedIds = [];
for (let i = 0; i < 250; i++) archivedIds.push(mk(admin.id, 1));
for (let i = 0; i < 2; i++) mk(alice.id, 0);
for (let i = 0; i < 3; i++) mk(alice.id, 1);

let r = await get(admin, '/api/conversations');
ok(Array.isArray(r.body) && r.body.length === 258, 'without view: the whole list as before', `${r.body.length}`);
r = await get(admin, '/api/conversations?view=active');
ok(r.body.conversations.length === 5 && r.body.conversations.every((g) => !g.archived) && r.body.archived === 253 && r.body.more === false, 'view=active: only chats that are not archived, plus the archive count');
r = await get(admin, '/api/conversations?view=archive');
const first = r.body.conversations;
ok(first.length === 100 && r.body.more === true && first.every((g) => g.archived) && first[0].updated > first[99].updated, 'view=archive: first page of 100, newest first, more = true');
r = await get(admin, `/api/conversations?view=archive&before=${first[99].updated}&limit=200`);
ok(r.body.conversations.length === 153 && r.body.more === false && r.body.conversations[0].updated < first[99].updated, 'view=archive&before: the rest after the cursor, more = false');
// #785: chats with the same time on the edge of a page.
{
  const all = first.concat(r.body.conversations).map((g) => g.id);
  const times = db.prepare('SELECT id, updated FROM conversations').all();
  const setTime = db.prepare('UPDATE conversations SET updated = ? WHERE id = ?');
  const walk = async (who, limit) => {
    const seen = [];
    for (let last = null, n = 0; n < 400; n++) {
      const { conversations, more } = (await get(who, `/api/conversations?view=archive&limit=${limit}${last ? `&before=${last.updated}&beforeId=${last.id}` : ''}`)).body;
      seen.push(...conversations.map((g) => g.id));
      last = conversations.at(-1);
      if (!more) break;
    }
    return seen;
  };
  for (const [name, time] of /** @type {[string, (i: number) => number][]} */ ([['all the same time', () => 5000], ['pairs', (i) => 5000 + Math.floor(i / 2)], ['groups of seven', (i) => 5000 + Math.floor(i / 7)]])) {
    all.forEach((id, i) => { setTime.run(time(i), id); });
    for (const limit of [2, 50]) {
      const seen = await walk(admin, limit);
      ok(seen.length === all.length && new Set(seen).size === all.length, `#785 ${name}, pages of ${limit}: every archived chat once`, `${seen.length} of ${all.length}`);
    }
    const own = await walk(alice, 1), wanted = (await get(alice, '/api/conversations?view=archive&limit=500')).body.conversations;
    ok(own.length === wanted.length && new Set(own).size === own.length, `#785 ${name}: the same for the chats of one user`, `${own.length} of ${wanted.length}`);
  }
  for (const t of times) setTime.run(t.updated, t.id);
}
r = await get(admin, '/api/conversations?view=archive&limit=99999');
ok(r.body.conversations.length === 253, 'limit is capped (500) and still returns everything there is');
r = await get(admin, '/api/conversations?view=archive&limit=x&before=-5');
ok(r.code === 200 && r.body.conversations.length === 100, 'malformed limit/before fall back to the defaults');
r = await get(alice, '/api/conversations?view=active');
ok(r.body.conversations.length === 2 && r.body.archived === 3, 'a user: own active chats and own archive count');
r = await get(alice, '/api/conversations?view=archive&limit=2');
ok(r.body.conversations.length === 2 && r.body.more === true && r.body.conversations.every((g) => g.owner_user_id === alice.id), 'a user: archive pages hold only own chats');

// Messages: newest page, older page, all.
const chat = mk(admin.id, 0);
const insert = db.prepare("INSERT INTO messages (conversation, time, role, text) VALUES (?, ?, 'user', ?)");
for (let i = 0; i < 700; i++) insert.run(chat, i, `m${i}`);
r = await get(admin, `/api/conversations/${chat}?limit=300`);
const page = r.body.messages;
ok(page.length === 300 && r.body.older === true && page[0].text === 'm400' && page.at(-1).text === 'm699', 'limit: the newest 300, old to new, older = true');
r = await get(admin, `/api/conversations/${chat}?limit=300&before=${page[0].id}`);
ok(r.body.messages.length === 300 && r.body.messages.at(-1).text === 'm399' && r.body.older === true, 'before: the 300 before the first loaded one');
r = await get(admin, `/api/conversations/${chat}?limit=300&before=${r.body.messages[0].id}`);
ok(r.body.messages.length === 100 && r.body.messages[0].text === 'm0' && r.body.older === false, 'the last page: the rest, older = false');
r = await get(admin, `/api/conversations/${chat}`);
ok(r.body.messages.length === 700 && r.body.older === false, 'without limit: all messages as before');
db.prepare("UPDATE messages SET details = '{broken' WHERE conversation = ? AND text = 'm699'").run(chat);
r = await get(admin, `/api/conversations/${chat}?limit=1`);
ok(r.code === 200 && r.body.messages[0].details === null, 'damaged details JSON does not break the chat');

// The queries use indexes.
const plan = (sql, ...a) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...a).map((x) => x.detail).join(' | ');
ok(/conversations_archived_updated/.test(plan('SELECT id FROM conversations WHERE archived = 1 AND updated < ? ORDER BY updated DESC LIMIT 10', 5)), 'archive page uses the (archived, updated) index');
ok(/conversations_parent/.test(plan('SELECT id FROM conversations WHERE parent = ?', 'x')), 'sub-chat lookup uses the parent index');
ok(/messages_conversation/.test(plan('SELECT id FROM messages WHERE conversation = ? AND id < ? ORDER BY id DESC LIMIT 10', 'x', 5)), 'message page uses the (conversation, id) index');
ok(archivedIds.length === 250, 'fixture size');
// The HTML pages: English source text only. A text node without data-t is never translated, so it must not be Dutch,
// and every <title> is English (translatable with data-t where Dutch differs). offline.html loads no JavaScript on
// purpose; its body is static NL + EN text, only its title is checked.
const fs = await import('node:fs');
const PUBLIC = new URL('../public/', import.meta.url);
const DUTCH = new Set(('het een niet naar naast elkaar geen verbinding geheugen gebruikers gebruiker werkplannen werkplan gesprek gesprekken '
  + 'bijgewerkt gemaakt naam opslaan annuleren sluiten wijzigen verwijderen nieuwe nieuw alleen lezen toestemming instellingen afmelden '
  + 'uitloggen inloggen wachtwoord herstellen zoeken terug opnieuw wordt zijn mijn deze voor maar ook nog als bij uit nu dit van').split(' '));
function dutchIn(text) {
  return String(text).toLowerCase().match(/[a-zà-ÿ]+/g)?.filter((w) => DUTCH.has(w)) ?? [];
}
function htmlLanguageProblems(name, html) {
  const found = [];
  const title = /<title(\s[^>]*)?>([^<]*)<\/title>/.exec(html);
  if (!title) found.push(`${name}: no <title>`);
  else if (dutchIn(title[2]).length) found.push(`${name}: Dutch <title> "${title[2]}"`);
  let body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<title[\s\S]*?<\/title>/, '');
  if (name === 'offline.html') body = body.replace(/<body[\s\S]*$/, '');
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>([^<]*)/g)) {
    const [, close, , attrs, text] = m;
    if (text.trim() && !(close === '' && /\sdata-t(\s|=|$)/.test(attrs)) && dutchIn(text).length) found.push(`${name}: untranslated Dutch "${text.trim().slice(0, 50)}"`);
    for (const a of attrs.matchAll(/\s(title|placeholder|aria-label)="([^"]*)"/g)) if (dutchIn(a[2]).length) found.push(`${name}: Dutch ${a[1]} "${a[2].slice(0, 50)}"`);
  }
  return found;
}
const pages = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html'));
ok(pages.length >= 8, 'found the HTML pages', pages.join(' '));
const problems = pages.flatMap((f) => htmlLanguageProblems(f, fs.readFileSync(new URL(f, PUBLIC), 'utf8')));
ok(problems.length === 0, 'no Dutch text without data-t and no Dutch <title> in the HTML pages', problems.join('; '));
ok(htmlLanguageProblems('x.html', '<title>Geheugen · Steward</title><button id="a">⧉ Naast elkaar (2 of 3 chats)</button>').length === 2, 'the HTML check finds a Dutch title and an untranslated Dutch button');
ok(htmlLanguageProblems('offline.html', '<title>No connection · Steward</title><body><p>Geen verbinding</p></body>').length === 0, 'offline.html: only its title is checked');
// Every part of the Dutch translations (language-nl-<n>.js), not one fixed file: a page may keep its keys in its own part.
const nl = fs.readdirSync(new URL('js/', PUBLIC)).filter((f) => /^language-nl-\d+\.js$/.test(f)).map((f) => fs.readFileSync(new URL(`js/${f}`, PUBLIC), 'utf8')).join('\n');
for (const f of pages) {
  const t = /<title data-t>([^<]*)<\/title>/.exec(fs.readFileSync(new URL(f, PUBLIC), 'utf8'));
  if (t) ok(nl.includes(`'${t[1]}':`), `${f}: the title has a Dutch translation`);
}
done();
