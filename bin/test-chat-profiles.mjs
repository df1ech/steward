// Proof script for #125: chat profiles (lib/chat-profiles.js): validation, export/import, applying never above the
// role of the user (no Everything free, no 'free' machine rule for the user role), owner checks on every route, and
// the profile instructions in the system prompt of that chat only. Usage: node bin/test-chat-profiles.mjs
import './fixtures/env.mjs';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';
tempData('chat-profiles');
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const { roleHook } = await import('../lib/roles.js');
const agent = await import('../lib/agent.js');
const { rulesOf } = await import('../lib/agent/rules.js');
const { instructions, instructionsLocal } = await import('../lib/agent/prompts.js');
const { localOptions } = await import('../lib/agent/local.js');
const profiles = await import('../lib/chat-profiles.js');
const { profilePromptOf, profileBlock } = await import('../lib/agent/profile-prompt.js');
const { default: Fastify } = await import('fastify');

const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const bob = makeUser(db, 'bob', 'user');
const BASE = { name: 'Ops', prompt: 'Always answer with a checklist.', model: 'claude-sonnet-5-6', effort: 'low', level: 'all', rules: { 'Proxmox-host': 'free', pfSense: 'read' } };

// ---- validation ----
const refused = (input, re, name) => { try { profiles.validate(input); ok(false, name); } catch (e) { ok(re.test(e.message), name, e.message); } };
refused(null, /object/, 'no object refused');
refused({ ...BASE, name: '' }, /name/, 'empty name refused');
refused({ ...BASE, name: 'x'.repeat(81) }, /name/, 'too long name refused');
refused({ ...BASE, prompt: 'x'.repeat(8001) }, /instructions/, 'too long instructions refused');
refused({ ...BASE, model: 'gpt-9' }, /model/, 'unknown model refused');
refused({ ...BASE, effort: 'turbo' }, /effort/, 'unknown effort refused');
refused({ ...BASE, level: 'root' }, /level/, 'unknown level refused');
refused({ ...BASE, rules: ['Proxmox-host'] }, /Rules/, 'rules as a list refused');
refused({ ...BASE, rules: { 'internet: evil.example.com': 'read' } }, /machine/, 'an uncertain target gets no rule');
refused({ ...BASE, rules: { 'Proxmox-host + pfSense': 'read' } }, /machine/, 'a combined target gets no rule');
refused({ ...BASE, rules: { pfSense: 'sudo' } }, /rule/, 'unknown rule kind refused');
const clean = profiles.validate({ ...BASE, id: 7, owner_user_id: 1, token: 'abc' });
ok(!('token' in clean) && !('id' in clean) && !('owner_user_id' in clean), 'unknown fields are dropped');

// ---- clamp ----
let c = profiles.clampFor(clean, false);
ok(c.level === 'read' && c.rules['Proxmox-host'] === 'read' && c.rules.pfSense === 'read' && c.clamped, 'user role: Everything free → read, free rule → read');
c = profiles.clampFor(clean, true);
ok(c.level === 'all' && c.rules['Proxmox-host'] === 'free' && !c.clamped, 'admin keeps what the profile says');

// ---- routes ----
const app = Fastify();
app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
profiles.routes(app);
await app.ready();
const call = (who, method, url, payload) => app.inject({ method, url, payload, headers: { ...(who ? { cookie: who.cookie } : {}), ...(payload ? { 'content-type': 'application/json' } : {}) } });

let res = await call(null, 'GET', '/api/chat-profiles');
ok(res.statusCode === 401 || res.statusCode === 403, 'no login: refused', String(res.statusCode));
res = await call(alice, 'POST', '/api/chat-profiles', BASE);
const aliceProfile = res.json();
ok(res.statusCode === 200 && aliceProfile.level === 'read' && aliceProfile.rules['Proxmox-host'] === 'read' && aliceProfile.clamped, 'a user saving an Everything-free profile stores it clamped', res.body.slice(0, 200));
res = await call(admin, 'POST', '/api/chat-profiles', BASE);
const adminProfile = res.json();
ok(res.statusCode === 200 && adminProfile.level === 'all', 'admin stores the profile as it is');
res = await call(alice, 'POST', '/api/chat-profiles', BASE);
ok(res.json().name === 'Ops (2)', 'a taken name gets a number', res.json().name);
res = await call(bob, 'GET', '/api/chat-profiles');
ok(res.statusCode === 200 && res.json().length === 0, 'bob does not see the profiles of alice');
for (const [method, url, body] of [['PUT', `/api/chat-profiles/${aliceProfile.id}`, BASE], ['DELETE', `/api/chat-profiles/${aliceProfile.id}`], ['POST', `/api/chat-profiles/${aliceProfile.id}/apply`, {}]]) {
  res = await call(bob, method, url, body);
  ok(res.statusCode === 403, `a foreign user: ${method} ${String(url).replace(/\d+/, ':id')} gives 403`, String(res.statusCode));
}
res = await call(bob, 'POST', `/api/chat-profiles/${adminProfile.id}/apply`, {});
ok(res.statusCode === 403 && db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n === 0, 'a user cannot apply the Everything-free profile of the admin; no chat made');
res = await call(alice, 'POST', '/api/chat-profiles/99999/apply', {});
ok(res.statusCode === 404, 'unknown profile gives 404');

// The stored row tampered with directly (old data, manual edit): applying still clamps for a user.
db.prepare("UPDATE chat_profiles SET level = 'all', rules = ? WHERE id = ?").run(JSON.stringify({ 'Proxmox-host': 'free' }), aliceProfile.id);
res = await call(alice, 'POST', `/api/chat-profiles/${aliceProfile.id}/apply`, {});
const chat = res.json().id;
const row = db.prepare('SELECT level, model_choice, effort, owner_user_id, title FROM conversations WHERE id = ?').get(chat);
ok(res.statusCode === 200 && row.level === 'read' && rulesOf(chat)['Proxmox-host'] === 'read', 'applying an Everything-free profile as a user gives read and read-only rules', JSON.stringify(row));
ok(row.model_choice === 'claude-sonnet-5-6' && row.effort === 'low' && row.owner_user_id === alice.id && row.title === 'Ops', 'model, effort, owner and title come from the profile');
ok(instructions(chat).includes('Always answer with a checklist.') && profilePromptOf(chat) === 'Always answer with a checklist.', 'the profile instructions are in the system prompt of the new chat');
ok(profileBlock(null) === '' && profilePromptOf('no-such-chat') === '', 'no chat or an unknown chat gives no profile block');
const other = agent.fresh('ask', '', '', { owner: alice.id });
ok(!instructions(other).includes('Always answer with a checklist.') && !instructions(null).includes('Chat profile'), 'other chats do not get them');
// #782: the local model gets them too, also in a chat that is switched to it later and for a side question.
{
  const PROFILE = 'Chat profile (instructions of the user for this chat)\nAlways answer with a checklist.';
  ok(instructionsLocal(chat).includes(PROFILE) && !instructionsLocal(other).includes('Chat profile') && !instructionsLocal().includes('Chat profile'), '#782 the prompt of the local model holds the profile of that chat only');
  ok(localOptions({}, {}, chat).systemPrompt.includes(PROFILE) && !localOptions({}, {}, other).systemPrompt.includes('Chat profile') && !localOptions({}, {}).systemPrompt.includes('Chat profile'), '#782 and so do the options its process starts with');
}
res = await call(admin, 'POST', `/api/chat-profiles/${adminProfile.id}/apply`, {});
ok(res.statusCode === 200 && db.prepare('SELECT level FROM conversations WHERE id = ?').get(res.json().id).level === 'all', 'admin applying keeps Everything free');

// ---- export / import ----
res = await call(alice, 'GET', '/api/chat-profiles/export');
const doc = res.json();
ok(doc.format === 'steward-chat-profiles' && doc.version === 1 && doc.profiles.length === 2 && !JSON.stringify(doc).includes('"id"') && !JSON.stringify(doc).includes('owner'), 'export has the profiles without ids or owner');
res = await call(bob, 'POST', '/api/chat-profiles/import', { format: 'other', version: 1, profiles: [] });
ok(res.statusCode === 400, 'import of a foreign format refused');
res = await call(bob, 'POST', '/api/chat-profiles/import', { ...doc, profiles: [doc.profiles[0], { ...BASE, level: 'root' }] });
ok(res.statusCode === 400 && /Profile 2/.test(res.json().error) && (await call(bob, 'GET', '/api/chat-profiles')).json().length === 0, 'one bad profile: nothing imported, the error names it');
const adminDoc = (await call(admin, 'GET', '/api/chat-profiles/export')).json();
res = await call(bob, 'POST', '/api/chat-profiles/import', adminDoc);
const bobs = (await call(bob, 'GET', '/api/chat-profiles')).json();
ok(res.statusCode === 200 && res.json().imported === 1 && res.json().clamped === 1 && bobs[0].level === 'read' && bobs[0].rules['Proxmox-host'] === 'read', 'a user importing the admin export gets it clamped', JSON.stringify(res.json()));
res = await call(bob, 'DELETE', `/api/chat-profiles/${bobs[0].id}`);
ok(res.statusCode === 200 && (await call(bob, 'GET', '/api/chat-profiles')).json().length === 0, 'the owner can delete');
done();
