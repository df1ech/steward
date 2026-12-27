#!/usr/bin/env node
// Chat tags (lib/chat-tags.js): input is normalised (lower case, unique, letters/digits with - _ . inside, at most
// MAX_TAGS of at most MAX_TAG_LENGTH), anything else is refused whole; the list returns only the tags of chats the user
// may see; another user's chat cannot be tagged (404 before the handler); deleting a chat removes its tags.
// Usage: node bin/test-chat-tags.mjs   (throwaway database, fastify.inject)
import './fixtures/env.mjs';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';
tempData('chat-tags');
const { ok, done } = counter();
const { app, db, agent } = await chatApp();
const { normalizeTags, setTags, tagsOf, tagMap, MAX_TAGS, MAX_TAG_LENGTH } = await import('../lib/chat-tags.js');

const throws = (fn, message) => { try { fn(); return false; } catch (e) { return e.message === message; } };

// ---- normalising ----
ok(JSON.stringify(normalizeTags([' Infra ', 'dns', 'INFRA', '', 'ha.core', 'é-tag_2'])) === '["infra","dns","ha.core","é-tag_2"]', 'trimmed, lower case, unique, empty ones dropped');
ok(JSON.stringify(normalizeTags(['ＤＮＳ'])) === '["dns"]', 'full-width letters are folded (NFKC)');
for (const bad of ['<b>', 'a b', '-lead', '../x', 'a/b', 'x"y', '#tag', 'x'.repeat(MAX_TAG_LENGTH + 1)]) {
  ok(throws(() => normalizeTags([bad]), 'Invalid tag.'), `refused: ${JSON.stringify(bad).slice(0, 40)}`);
}
ok(throws(() => normalizeTags([1]), 'Invalid tag.') && throws(() => normalizeTags('infra'), 'Tags must be a list.') && throws(() => normalizeTags(null), 'Tags must be a list.'), 'not a list of strings is refused');
ok(throws(() => normalizeTags(Array.from({ length: MAX_TAGS + 1 }, (_, i) => `t${i}`)), 'Too many tags.'), `more than ${MAX_TAGS} tags is refused`);
ok(normalizeTags(Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`)).length === MAX_TAGS, `exactly ${MAX_TAGS} is fine`);

// ---- storing ----
const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const bob = makeUser(db, 'bob', 'user');
const aliceChat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const adminChat = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
const sub = agent.fresh('ask', 'sonnet', 'low', { owner: admin.id });
db.prepare('UPDATE conversations SET parent = ? WHERE id = ?').run(aliceChat, sub);

ok(JSON.stringify(setTags(aliceChat, ['infra', 'dns'])) === '["infra","dns"]' && JSON.stringify(tagsOf(aliceChat)) === '["infra","dns"]', 'tags are stored in order');
setTags(aliceChat, ['dns']);
ok(JSON.stringify(tagsOf(aliceChat)) === '["dns"]', 'setting replaces the whole list');
ok(throws(() => setTags(aliceChat, ['ok', '<x>']), 'Invalid tag.') && JSON.stringify(tagsOf(aliceChat)) === '["dns"]', 'a refused list changes nothing');
ok(throws(() => setTags('missing', ['x']), 'Unknown chat.'), 'an unknown chat is refused');
setTags(adminChat, ['adminonly']);
setTags(sub, ['work']);
ok(JSON.stringify(Object.keys(tagMap(alice.id)).sort()) === JSON.stringify([aliceChat, sub].sort()), 'alice sees the tags of her chat and its sub-chat only');
ok(Object.keys(tagMap(bob.id)).length === 0, 'bob sees no tags');
ok(Object.keys(tagMap(null)).length === 3, 'an admin sees all');

// ---- routes ----
const call = (who, method, url, payload) => app.inject({ method, url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json' } });
const list = await call(alice, 'GET', '/api/chat-tags');
ok(list.statusCode === 200 && list.json().tags[aliceChat]?.[0] === 'dns' && !list.body.includes('adminonly'), 'GET /api/chat-tags for alice: her tags, nothing of the admin', list.body.slice(0, 200));
const put = await call(alice, 'PUT', `/api/conversations/${aliceChat}/tags`, { tags: ['Home', 'dns'] });
ok(put.statusCode === 200 && JSON.stringify(put.json().tags) === '["home","dns"]', 'alice tags her own chat', put.body);
const putSub = await call(alice, 'PUT', `/api/conversations/${sub}/tags`, { tags: ['mine'] });
ok(putSub.statusCode === 200, 'alice tags the sub-chat below her chat', String(putSub.statusCode));
const bad = await call(alice, 'PUT', `/api/conversations/${aliceChat}/tags`, { tags: ['<script>'] });
ok(bad.statusCode === 400 && bad.json().error === 'Invalid tag.', 'an invalid tag is 400', bad.body);
const noList = await call(alice, 'PUT', `/api/conversations/${aliceChat}/tags`, {});
ok(noList.statusCode === 400, 'a body without a list is 400', String(noList.statusCode));
for (const target of [aliceChat, sub]) {
  const r = await call(bob, 'PUT', `/api/conversations/${target}/tags`, { tags: ['pwned'] });
  ok(r.statusCode === 404 && r.json().error === 'Unknown chat.' && !tagsOf(target).includes('pwned'), `bob cannot tag ${target === sub ? 'the sub-chat' : 'alice\'s chat'} (404, unchanged)`, String(r.statusCode));
}
const userOnAdmin = await call(alice, 'PUT', `/api/conversations/${adminChat}/tags`, { tags: ['x'] });
ok(userOnAdmin.statusCode === 404 && JSON.stringify(tagsOf(adminChat)) === '["adminonly"]', 'a user cannot tag an admin chat', String(userOnAdmin.statusCode));
const byAdmin = await call(admin, 'PUT', `/api/conversations/${aliceChat}/tags`, { tags: ['checked'] });
ok(byAdmin.statusCode === 200 && JSON.stringify(tagsOf(aliceChat)) === '["checked"]', 'an admin may tag any chat', String(byAdmin.statusCode));
const anon = await app.inject({ method: 'GET', url: '/api/chat-tags' });
ok(anon.statusCode === 401, 'without a login 401', String(anon.statusCode));

// ---- deleting a chat removes its tags (foreign key) ----
await agent.remove(adminChat);
ok(db.prepare('SELECT COUNT(*) AS n FROM chat_tags WHERE conversation = ?').get(adminChat).n === 0, 'tags go with a deleted chat');

await app.close();
done();
