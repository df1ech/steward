#!/usr/bin/env node
// Terminal sessions (lib/sessions.js): only sessions typed in the terminal are listed (not Steward's own SDK sessions,
// not helper agents, not files with another name), a session that may still run is never imported (recently
// changed, or open in a process), the id must be a session id (no path), and an import makes one strict chat with
// the messages of the main line; importing again returns that same chat.
// Usage: node bin/test-sessions.mjs   (throwaway database and projects folder, one short-lived local process)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('sessions');
const PROJECTS = path.join(tmp, 'projects');
fs.mkdirSync(PROJECTS);
process.env.STEWARD_PROJECTS = PROJECTS;
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const sessions = await import('../lib/sessions.js');

const HOUR_AGO = (Date.now() - 3600e3) / 1000;
// Writes one transcript; old = mtime an hour ago (so it does not count as running).
function transcript(id, lines, { old = true, name = `${id}.jsonl` } = {}) {
  const f = path.join(PROJECTS, name);
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  if (old) fs.utimesSync(f, HOUR_AGO, HOUR_AGO);
  return f;
}
const t0 = new Date(Date.now() - 7200e3).toISOString();
const turn = (entrypoint, extra = {}) => [
  { type: 'user', entrypoint, uuid: 'u1', parentUuid: null, timestamp: t0, message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>hidden</system-reminder>' }, { type: 'text', text: 'Check the disks please' }] }, ...extra },
  { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: t0, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'df -h' } }] } },
  { type: 'user', uuid: 'u2', parentUuid: 'a1', timestamp: t0, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'sda 10%' }] } },
  { type: 'assistant', uuid: 'a2', parentUuid: 'u2', timestamp: t0, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'All fine.' }] } },
];

const cli = crypto.randomUUID();
const sdk = crypto.randomUUID();
const side = crypto.randomUUID();
const recent = crypto.randomUUID();
const busy = crypto.randomUUID();
transcript(cli, [...turn('cli'), { type: 'summary', customTitle: 'Disk check' }]);
transcript(sdk, turn('sdk-cli'));
transcript(side, turn('cli', { isSidechain: true }));
transcript(recent, turn('cli'), { old: false });
transcript(busy, turn('cli'));
transcript('x', turn('cli'), { name: 'not-a-session.jsonl' });
transcript('y', turn('cli'), { name: `${cli}.jsonl.bak` });

// A process with the session id on its command line, like `claude --resume <id>`.
const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', '--', '--resume', busy], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 200));

// /proc is read once per list, not once per session.
const readdir = fs.promises.readdir, readFile = fs.promises.readFile, readFileSync = fs.readFileSync, readdirSync = fs.readdirSync;
let procDirs = 0;
const cmdlines = [];
fs.promises.readdir = /** @type {typeof fs.promises.readdir} */ ((p, ...a) => { if (p === '/proc') procDirs++; return readdir(p, ...a); });
// nosemgrep: regex_dos — anchored constant pattern on a /proc path
fs.promises.readFile = /** @type {typeof fs.promises.readFile} */ ((p, ...a) => { if (/^\/proc\/\d+\/cmdline$/.test(String(p))) cmdlines.push(String(p)); return readFile(p, ...a); });
// nosemgrep: regex_dos — anchored constant pattern on a /proc path
fs.readFileSync = /** @type {typeof fs.readFileSync} */ ((p, ...a) => { if (/^\/proc\/\d+\/cmdline$/.test(String(p))) cmdlines.push(String(p)); return readFileSync(p, ...a); });
fs.readdirSync = /** @type {typeof fs.readdirSync} */ ((p, ...a) => { if (p === '/proc') procDirs++; return readdirSync(p, ...a); });
const list = await sessions.list();
fs.promises.readdir = readdir; fs.promises.readFile = readFile; fs.readFileSync = readFileSync; fs.readdirSync = readdirSync;
ok(procDirs === 1 && cmdlines.length > 0 && new Set(cmdlines).size === cmdlines.length, 'one pass over /proc for the whole list, every process read once', `readdir ${procDirs}, cmdlines ${cmdlines.length}, different ${new Set(cmdlines).size}`);
const byId = Object.fromEntries(list.map((s) => [s.id, s]));
ok(byId[cli] && byId[recent] && byId[busy], 'terminal sessions are listed');
ok(!byId[sdk], "Steward's own SDK sessions are not listed");
ok(!byId[side], 'helper agent transcripts (isSidechain) are not listed');
ok(list.length === 3, 'files that are not <uuid>.jsonl are ignored', list.map((s) => s.id).join(', '));
ok(byId[cli]?.title === 'Disk check', 'the own title wins over the first question', byId[cli]?.title);
ok(byId[cli]?.first === 'Check the disks please', 'system reminders are not part of the first question', byId[cli]?.first);
ok(byId[cli]?.runs === false, 'an old session that no process holds is not running');
ok(byId[recent]?.runs === true, 'a session changed in the last minutes counts as running');
ok(byId[busy]?.runs === true, 'a session open in a process counts as running');

for (const bad of ['../../etc/passwd', `${cli}/../x`, `${cli}.jsonl`, '', 'x'.repeat(36), `${cli}\n`]) {
  let msg = '';
  try { await sessions.doImport(bad); } catch (e) { msg = e.message; }
  ok(msg !== '' && db.prepare('SELECT COUNT(*) n FROM conversations').get().n === 0, `an id that is no session id is refused: ${JSON.stringify(bad).slice(0, 50)}`, msg);
}
{
  let msg = '';
  try { await sessions.doImport(crypto.randomUUID()); } catch (e) { msg = e.message; }
  ok(/does not exist/.test(msg), 'an unknown session id is refused', msg);
  for (const id of [recent, busy]) {
    msg = '';
    try { await sessions.doImport(id); } catch (e) { msg = e.message; }
    ok(/still running/.test(msg), `a running session is never imported (${id === busy ? 'open in a process' : 'recently changed'})`, msg);
  }
  ok(db.prepare('SELECT COUNT(*) n FROM conversations').get().n === 0, 'no refused import left a chat behind');
}
{
  const r = await sessions.doImport(cli);
  const chat = db.prepare('SELECT * FROM conversations WHERE id = ?').get(r.id);
  ok(!r.existed && chat?.sdk_session === cli, 'the import makes a chat linked to the session');
  ok(chat?.level === 'ask', 'an imported chat starts on the strict level');
  const msgs = db.prepare('SELECT role, text FROM messages WHERE conversation = ? ORDER BY id').all(r.id);
  const roles = msgs.map((m) => m.role).join(',');
  ok(roles === 'user,assistant,action,result,assistant,system', 'the main line becomes user, answer, action, result, answer and a closing system line', roles);
  ok(!msgs.some((m) => m.text.includes('hidden')), 'system reminders are not imported');
  const again = await sessions.doImport(cli);
  ok(again.existed && again.id === r.id, 'importing again returns the same chat');
  ok((await sessions.list()).find((s) => s.id === cli)?.conversation === r.id, 'the list shows the linked chat');
}
holder.kill();
done();
