// #111 Bash edit diffs: shape check, caps, secret filtering, local Bash action only; and #112 comment text (fence).
// Usage: node bin/test-bash-edit-diff.mjs
import './fixtures/env.mjs';
import { tempData, counter } from './fixtures/harness.mjs';

tempData('bash-edit-diff');
const { ok, done } = counter();
const { sanitizeBashEditDiff, bashEditDetails } = await import('../lib/bash-edit-diff.js');
await import('../lib/agent.js'); // creates the chat tables
const { db } = await import('../lib/db.js');
const { config } = await import('../lib/config.js');
const { buildNotesMessage, fenceFor } = await import('../public/js/diff-notes-text.js');

const good = { filePath: '/tmp/x.txt', oldString: 'a', newString: 'b' };
ok(sanitizeBashEditDiff(good)[0]?.file_path === '/tmp/x.txt', 'one entry, camelCase names accepted');
ok(sanitizeBashEditDiff([{ file_path: '/a', old_string: '1', new_string: '2' }]).length === 1, 'list with snake_case names accepted');
ok(sanitizeBashEditDiff(null).length === 0 && sanitizeBashEditDiff('x').length === 0 && sanitizeBashEditDiff(42).length === 0, 'no object = nothing');
ok(sanitizeBashEditDiff({ filePath: 'relative.txt', oldString: 'a', newString: 'b' }).length === 0, 'a relative path is dropped');
ok(sanitizeBashEditDiff({ filePath: '/x', oldString: 1, newString: 'b' }).length === 0, 'non-string text is dropped');
ok(sanitizeBashEditDiff({ filePath: '/home/u/.ssh/id_ed25519', oldString: 'a', newString: 'b' }).length === 0, 'a secret path is dropped');
ok(sanitizeBashEditDiff({ filePath: '/x', oldString: 'password: hunter2hunter2', newString: 'ok' })[0].old_string.includes('***'), 'secrets in the text are masked');
ok(sanitizeBashEditDiff({ filePath: '/x', oldString: 'a'.repeat(50000), newString: 'b' })[0].old_string.length === 20000, 'text is capped');
ok(sanitizeBashEditDiff(Array.from({ length: 50 }, () => good)).length === 10, 'entries are capped');

const conv = 'c1';
db.prepare("INSERT INTO conversations (id, title, created, updated, level, switches) VALUES (?, 't', ?, ?, 'ask', '{}')").run(conv, Date.now(), Date.now());
const act = (tool, machine, id) => db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, 'action', 'x', ?)").run(conv, Date.now(), JSON.stringify({ tool, machine, tool_use_id: id }));
act('Bash', config.self.name, 'local1'); act('Bash', 'elsewhere', 'remote1'); act('Read', config.self.name, 'read1');
const res = { bashEditDiff: good };
ok(bashEditDetails(conv, { tool_use_id: 'local1' }, res).bashEditDiff?.length === 1, 'a local Bash action keeps the diff');
ok(!bashEditDetails(conv, { tool_use_id: 'remote1' }, res).bashEditDiff, 'a Bash action on another machine does not');
ok(!bashEditDetails(conv, { tool_use_id: 'read1' }, res).bashEditDiff, 'a non-Bash action does not');
ok(!bashEditDetails(conv, { tool_use_id: 'unknown' }, res).bashEditDiff, 'an unknown action does not');
ok(!bashEditDetails(conv, { tool_use_id: 'local1', is_error: true }, res).bashEditDiff, 'a failed command does not');
ok(!bashEditDetails(conv, { tool_use_id: 'local1' }, {}).bashEditDiff && !bashEditDetails(conv, { tool_use_id: 'local1' }, undefined).bashEditDiff, 'no bashEditDiff = no details');

// #112
ok(fenceFor(['a']) === '```' && fenceFor(['x ```` y']) === '`````' && fenceFor(['`']) === '```', 'the fence is longer than any backtick run');
const notes = [{ file: '/a.js', kind: '+', line: 'const x = "```";', text: 'why?' }, { file: '/a.js', kind: '-', line: 'old', text: 'fine' }, { file: '/b.js', kind: ' ', line: 'z', text: 'and here' }];
const msg = buildNotesMessage(notes, 'Comments (3):');
ok(msg.startsWith('Comments (3):') && msg.split('\n').filter((l) => l === '/a.js').length === 1, 'grouped by file, heading first');
ok(msg.includes('````diff\n+const x = "```";\n````\nwhy?'), 'a quoted line with backticks gets a longer fence');
ok(msg.includes('/b.js') && msg.includes('and here'), 'every note is in the one message');
done();
