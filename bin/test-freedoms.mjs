#!/usr/bin/env node
// Everything free and unattended work plans are off on a new installation and stay on where there were users before the
// settings existed. Off means refused by the server, by every route to the level, and chats that had it go back.
// Usage: node bin/test-freedoms.mjs   (throwaway databases)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { chatApp, counter, makeUser, tempData } from './fixtures/harness.mjs';

const { ok, done } = counter();
const dbUrl = new URL('../lib/db.js', import.meta.url).href;
const start = (dir) => spawnSync(process.execPath, ['--input-type=module', '-e', `const { setting } = await import(${JSON.stringify(dbUrl)}); console.log([setting('everything_free'), setting('unattended_plans')].join())`],
  { env: { ...process.env, STEWARD_DATA: dir }, encoding: 'utf8' }).stdout.trim().split('\n').at(-1); // log lines come first
const addUser = (dir) => { const d = new DatabaseSync(path.join(dir, 'steward.db')); d.prepare('INSERT INTO users (name, password, created) VALUES (?, ?, ?)').run('someone', 'h', 1); d.close(); };

const fresh = tempData('freedoms-new', { freedoms: false });
ok(start(fresh) === 'false,false', 'a new installation starts with both off', start(fresh));
addUser(fresh);
ok(start(fresh) === 'false,false', 'they stay off after the first user is made');
const old = tempData('freedoms-old', { freedoms: false });
start(old); addUser(old);
{ const d = new DatabaseSync(path.join(old, 'steward.db')); d.exec("DELETE FROM settings WHERE key IN ('everything_free', 'unattended_plans')"); d.close(); }
ok(start(old) === 'true,true', 'an installation that already had users keeps both on');

const tmp = tempData('freedoms', { freedoms: false });
process.env.STEWARD_WORKPLANS = path.join(tmp, 'plans');
fs.mkdirSync(process.env.STEWARD_WORKPLANS);
const { app, db, agent } = await chatApp();
const { routes } = await import('../lib/settings.js');
const { setting } = await import('../lib/db.js');
const { levelOf } = await import('../lib/agent/rules.js');
const { runsAlone } = await import('../lib/workplan/unattended.js');
const { newSub } = await import('../lib/agent/subchats.js');
const { default: Fastify } = await import('fastify');
const settingsApp = Fastify(); routes(settingsApp); await settingsApp.ready();
const boss = makeUser(db, 'boss', 'admin'), guest = makeUser(db, 'guest', 'user');
const call = (on, method, url, payload, who = boss) => on.inject({ method, url, payload, headers: { cookie: who.cookie }, remoteAddress: '127.0.0.1' });
const change = (payload, who) => call(settingsApp, 'PATCH', '/api/settings', payload, who);
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const chat = agent.fresh('read', 'auto', '');
let r = await call(app, 'PATCH', `/api/conversations/${chat}`, { level: 'all' });
ok(r.statusCode === 400 && /is off/.test(r.json().error) && levelOf(chat) === 'read', 'off: the level of a chat is refused', r.body);
r = await call(app, 'PATCH', `/api/conversations/${chat}`, { level: 'all', rules: {}, workplanAccess: 'step' });
ok(r.statusCode === 400 && levelOf(chat) === 'read', 'off: the start window of a work plan is refused', r.body);
ok(levelOf(agent.fresh('all', 'auto', '')) === 'ask', 'off: a new chat starts on Strict instead');
ok(levelOf(newSub(chat, 1, 'x', null, { access: { level: 'all', rules: {} } })) === 'read', 'off: an item never gets it from its plan');
ok(!runsAlone({ unattended: true }), 'off: a plan with "Unattended: yes" is a normal plan');

ok((await change({ everything_free: true }, guest)).statusCode === 403 && setting('everything_free') === false, 'only an admin turns it on');
ok((await change({ everything_free: 'yes' })).statusCode === 400, 'only yes or no');
r = await change({ everything_free: true, unattended_plans: true });
ok(r.json().settings?.everything_free === true && r.json().settings?.unattended_plans === true, 'an admin turns both on', r.body.slice(0, 80));
ok((await call(app, 'PATCH', `/api/conversations/${chat}`, { level: 'all' })).statusCode === 200 && levelOf(chat) === 'all', 'on: the level can be chosen');
ok(runsAlone({ unattended: true }) && !runsAlone({ unattended: false }), 'on: only a plan that asks for it runs unattended');

await change({ everything_free: false });
ok(levelOf(chat) === 'read', 'turned off again: a chat on that level goes back to Reading free', levelOf(chat));
ok(/is off/.test(throws(() => agent.setLevel(chat, 'all'))), 'and cannot get it back');
await app.close(); await settingsApp.close();
done();
