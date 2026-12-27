#!/usr/bin/env node
// Undoing changes without damaging files (#675 #811), for Edit and MultiEdit with replace_all, and editors that refuse
// a file that is not UTF-8. Usage: node bin/test-target-place.mjs   (throwaway database and folders)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';
tempData('place');
const { ok, done } = counter();

const { chatApp } = await import('./fixtures/harness.mjs');
const { db, agent } = await chatApp();
const changes = await import('../lib/changes.js');
const { editContext, previousContent, keep } = await import('../lib/agent/messages.js');
const { readVersioned, writeVersioned } = await import('../lib/versioned-file.js');
const { config } = await import('../lib/config.js');

// restorable() only allows the configured roots; the fixture's home is one of them.
const dir = fs.mkdtempSync(path.join(os.homedir(), '.steward-test-place-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const chat = agent.fresh('ask', 'sonnet', 'low');
let n = 0;
// Runs the edit the way Claude would, with the action line recorded before it.
/** @param {string} before @param {string} tool @param {any} input @param {any} [options] */
function edited(before, tool, input, { counted = true, after = (x) => x } = {}) {
  const file_path = path.join(dir, `f${++n}.txt`);
  fs.writeFileSync(file_path, before);
  const full = { file_path, ...input };
  keep(chat, 'action', 'x', { tool, input: full, machine: config.self.name, ...(counted ? { context: editContext(tool, full) } : {}) });
  const id = db.prepare("SELECT max(id) n FROM messages WHERE role = 'action'").get().n;
  let text = before;
  for (const e of tool === 'Edit' ? [input] : input.edits) text = e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, e.new_string);
  fs.writeFileSync(file_path, after(text));
  return { id, file_path, expected: fs.readFileSync(file_path, 'utf8') };
}
const all = { old_string: 'sum', new_string: 'total', replace_all: true };
const attempt = (a, options = {}) => { try { return { plan: changes.restore(a.id, { conversation: chat, ...options }) }; } catch (e) { return { error: e }; } };

// [name, file before, tool, input, options, outcome]
const cases = [
  ['replace_all, new text nowhere else', 'sum = sum + 1\n', 'Edit', all, {}, 'restored'],
  ['replace_all, new text already there', 'total = 0\nsum = 1\n', 'Edit', all, {}, 'refused'],
  ['replace_all, one more added by hand', 'sum\n', 'Edit', all, { after: (x) => `${x}total\n` }, 'refused'],
  ['MultiEdit with replace_all, new text already there', 'total a\nsum b\n', 'MultiEdit', { edits: [{ old_string: 'b', new_string: 'c' }, all] }, {}, 'refused'],
  ['MultiEdit with replace_all', 'sum b sum\n', 'MultiEdit', { edits: [{ old_string: 'b', new_string: 'c' }, all] }, {}, 'restored'],
  ['replace_all without a count', 'total\nsum\n', 'Edit', all, { counted: false }, 'ask'],
];
for (const [name, before, tool, input, options, outcome] of /** @type {[string, string, string, any, any, string][]} */ (cases)) {
  const a = edited(before, tool, input, options);
  const r = attempt(a);
  const now = fs.readFileSync(a.file_path, 'utf8');
  if (outcome === 'restored') ok(!r.error && now === before, `#675 ${name}: back as before`, r.error?.message || JSON.stringify(now));
  else if (outcome === 'refused') ok(r.error && !r.error.changed && now === a.expected && attempt(a, { force: true }).error, `#675 ${name}: refused, file untouched`, r.error?.message);
  else {
    ok(r.error?.changed && now === a.expected && attempt(a, { test: true }).plan.unsure, `#675 ${name}: asks to confirm first`, r.error?.message);
    ok(!attempt(a, { force: true }).error, `#675 ${name}: and restores after the confirmation`);
  }
}

// #811: every editor that reads text to write it back refuses other bytes
const latin = Buffer.from('caf\xe9\n', 'latin1');
const f = path.join(dir, 'latin.md'); fs.writeFileSync(f, latin);
const status = (fn) => { try { fn(); return 0; } catch (e) { return e.statusCode || e.message; } };
ok(status(() => readVersioned(f, dir)) === 415, '#811: a versioned file is not read for editing');
ok(status(() => writeVersioned(f, 'x', { root: dir, expected: 'x', backupDir: path.join(dir, 'keep') })) === 415 && fs.readFileSync(f).equals(latin), '#811: nor written over');
ok(previousContent('Write', { file_path: f }) === undefined, '#811: a Write over it records no content to restore');
const e = edited('a\n', 'Edit', { old_string: 'a', new_string: 'b' }, { after: () => latin });
fs.writeFileSync(e.file_path, latin);
ok(/UTF-8/.test(attempt(e, { force: true }).error?.message) && fs.readFileSync(e.file_path).equals(latin), '#811: undoing an Edit leaves it alone');
done();
