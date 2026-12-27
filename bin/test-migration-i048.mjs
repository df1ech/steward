// Migration step i048_clearBrakeSwitch: the stored emergencyBrake switch is removed, every other switch stays, and a
// second run changes nothing. Usage: node bin/test-migration-i048.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { counter } from './fixtures/harness.mjs';
import { migrateNames } from '../lib/migrations.js';

const { ok, done } = counter();
const dir = process.env.STEWARD_DATA; // the throwaway folder of fixtures/env.mjs
const db = new Database(path.join(dir, 'i048.db'));
db.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY, level TEXT, turn TEXT, rules TEXT, switches TEXT)');
const put = (id, switches) => db.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?)').run(id, 'all', null, '{}', switches);
put('on', JSON.stringify({ emergencyBrake: true, watch: true }));
put('off', JSON.stringify({ emergencyBrake: false }));
put('none', JSON.stringify({ watch: true }));
put('bad', 'not json');
const sw = (id) => db.prepare('SELECT switches FROM conversations WHERE id = ?').get(id).switches;

const backup = path.join(dir, 'before.db');
const first = migrateNames(db, ['conversations'], { backupTo: backup });
ok(first.i048_clearBrakeSwitch === 2, 'two chats with a stored brake switch are cleaned', JSON.stringify(first));
ok(sw('on') === '{"watch":true}', 'the brake switch goes, the other switches stay', sw('on'));
ok(sw('off') === '{}', 'a switch stored as false goes too', sw('off'));
ok(sw('none') === '{"watch":true}' && sw('bad') === 'not json', 'chats without the switch are untouched');
ok(fs.existsSync(backup), 'a copy of the database is made before the change');
ok(Object.keys(migrateNames(db, ['conversations'])).length === 0, 'a second run changes nothing');
ok(Object.keys(migrateNames(db, ['events'])).length === 0, 'the step only runs with its own table');

db.close();
fs.rmSync(path.join(dir, 'i048.db'), { force: true });
done();
