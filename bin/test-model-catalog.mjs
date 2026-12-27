// The model catalog (lib/model-catalog.js): old ids are still labelled and ranked but not selectable, the choice lists come
// from it, rank/escalation/withoutOpus work on the family, and the start migration moves stored choices to the new ids
// (idempotent). Usage: node bin/test-model-catalog.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { counter } from './fixtures/harness.mjs';
import { currentOf, familyOf, rankOf, labelOfModel, currentId, SELECTABLE, catalogForBrowser } from '../lib/model-catalog.js';
import { MODELS } from '../lib/agent/models.js';
import { label, lighter, escalation, withoutOpus, pointChoice, nameOf } from '../lib/auto.js';
import { migrateNames, renameOldBody } from '../lib/migrations.js';
import { publicSettings } from '../lib/settings.js';
import { setting } from '../lib/db.js';

const { ok, done } = counter();
const OLD = { fable: 'claude-fable-5-1', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-4-5-20251001' };
const NEW = { fable: 'claude-fable-5-2', opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' };

// Selectable list and labels
ok(JSON.stringify(SELECTABLE) === JSON.stringify(Object.values(NEW)), 'selectable = the four newest models', SELECTABLE.join());
ok(MODELS.includes(NEW.opus) && !Object.values(OLD).some((id) => MODELS.includes(id)), 'MODELS offers the new ids and no old id');
ok(Object.entries(OLD).every(([f, id]) => currentOf(f) === NEW[f] && currentId(id) === NEW[f]), 'every old id maps to the current id of its family');
ok(label(OLD.opus, 'high') === 'Opus 5.5 · high' && label(NEW.opus, 'high') === 'Opus 5.6 · high', 'old id → its own label, new id → new label');
ok(labelOfModel(OLD.haiku) === 'Haiku 4.5' && labelOfModel('claude-sonnet-5-6[1m]') === 'Sonnet 5.6' && labelOfModel('claude-sonnet-5-6-20270101') === 'Sonnet 5.6', 'old, suffixed and dated ids are labelled');
ok(nameOf('') === undefined && nameOf('nope') === undefined, 'no name for empty and unknown ids');
ok(catalogForBrowser().filter((m) => m.selectable).length === 4 && catalogForBrowser().length === 8, 'the browser gets all 8 entries, 4 selectable');
ok(publicSettings().site.models.length === 8, 'GET /api/settings carries the catalog in site.models');

// Family, not exact id
ok(familyOf('claude-opus-9-9') === 'opus' && rankOf('claude-haiku-9') === 1 && rankOf('claude-fable-7') === 4, 'a future id of a known family keeps its family and rank');
ok(lighter({ model: OLD.haiku }, { model: NEW.sonnet }) && !lighter({ model: NEW.opus }, { model: OLD.sonnet }), 'lighter() compares families across old and new ids');
ok(escalation(OLD.haiku)?.model === NEW.sonnet && escalation(OLD.sonnet)?.model === NEW.opus && escalation(OLD.opus) === null && escalation(NEW.fable) === null, 'escalation works on the family');
ok(withoutOpus({ model: OLD.opus, effort: 'xhigh', why: 'x' }).model === NEW.sonnet, 'withoutOpus also catches an old Opus id');
ok(pointChoice({ text: 'security review of the login', kind: 'large' }).model === NEW.opus, 'the auto choice uses the current Opus id');

// Migration
const dir = process.env.STEWARD_DATA;
const mem = new Database(path.join(dir, 'm306.db'));
mem.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE conversations (id TEXT PRIMARY KEY, level TEXT, turn TEXT, rules TEXT, switches TEXT, model_choice TEXT, auto_model TEXT, model TEXT);
  CREATE TABLE plannings (id INTEGER PRIMARY KEY, kind TEXT, level TEXT, model TEXT);
  CREATE TABLE chat_profiles (id INTEGER PRIMARY KEY, model TEXT);
  CREATE TABLE messages (id INTEGER PRIMARY KEY, role TEXT, model TEXT)`);
mem.prepare('INSERT INTO settings VALUES (?, ?)').run('default_model', JSON.stringify(OLD.sonnet));
const conv = mem.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
conv.run('a', 'ask', null, '{}', JSON.stringify({ workplanChoice: { model: OLD.opus, effort: 'high' } }), OLD.fable, OLD.haiku, OLD.sonnet);
conv.run('b', 'ask', null, '{}', '{}', 'auto', OLD.opus, OLD.opus);
conv.run('c', 'ask', null, '{}', '{}', NEW.opus, NEW.opus, NEW.opus);
conv.run('d', 'ask', null, '{}', '{}', 'lokaal-qwen4', null, null);
mem.prepare('INSERT INTO plannings VALUES (?, ?, ?, ?)').run(1, 'daily', 'read', OLD.sonnet);
mem.prepare('INSERT INTO chat_profiles VALUES (?, ?)').run(1, OLD.haiku);
mem.prepare('INSERT INTO messages VALUES (?, ?, ?)').run(1, 'assistant', OLD.opus);
const tables = ['settings', 'conversations', 'plannings', 'chat_profiles', 'messages'];
const backup = path.join(dir, 'm306-before.db');
const first = migrateNames(mem, tables, { backupTo: backup });
const one = (sql) => Object.values(mem.prepare(sql).get())[0];
ok(fs.existsSync(backup), 'a database copy is made before the first change');
ok(JSON.parse(one("SELECT value FROM settings WHERE key = 'default_model'")) === NEW.sonnet, 'settings default_model migrated');
ok(one("SELECT model_choice FROM conversations WHERE id = 'a'") === NEW.fable && one("SELECT auto_model FROM conversations WHERE id = 'a'") === NEW.haiku, 'chat choice and last automatic choice migrated');
ok(JSON.parse(one("SELECT switches FROM conversations WHERE id = 'a'")).workplanChoice.model === NEW.opus, 'the model of a work plan item choice migrated');
ok(one("SELECT model_choice FROM conversations WHERE id = 'b'") === 'auto' && one("SELECT model_choice FROM conversations WHERE id = 'd'") === 'lokaal-qwen4' && one("SELECT model_choice FROM conversations WHERE id = 'c'") === NEW.opus, 'auto, the local model and new ids stay');
ok(one('SELECT model FROM plannings') === NEW.sonnet && one('SELECT model FROM chat_profiles') === NEW.haiku, 'scheduled tasks and chat profiles migrated');
ok(one("SELECT model FROM conversations WHERE id = 'a'") === OLD.sonnet && one('SELECT model FROM messages') === OLD.opus, 'history (the model that ran, answer labels) keeps the old id');
ok(Object.keys(first).length > 0, 'the first run reports what it converted', JSON.stringify(first));
ok(Object.keys(migrateNames(mem, tables, { backupTo: backup })).length === 0, 'a second run changes nothing (idempotent)');
const body = renameOldBody({ model: OLD.opus, default_model: OLD.haiku, effort: 'low' });
ok(body.model === NEW.opus && body.default_model === NEW.haiku, 'a request from an old browser tab with an old id is translated');
ok(setting('default_model') === NEW.sonnet, 'the default model of a new chat is the current Sonnet');
done();
