#!/usr/bin/env node
// The pure parts of the chat view fixes (#840-#843) and their server side: search commands, control codes, the Markdown guard, the files of a Bash edit and an answer that was cut off by a killed process.
import './fixtures/env.mjs';
import { counter, tempData } from './fixtures/harness.mjs';
import { marked } from '../node_modules/marked/lib/marked.esm.js';
import { ansiRuns, stripAnsi } from '../public/js/ansi.js';
import { bashPattern } from '../public/js/hits-parse.js';
import { tooSlow } from '../public/js/markdown-guard.js';

tempData('chat-view-rest'); // before lib/: it reads the data folder when it loads
const { db } = await import('../lib/db.js');
await import('../lib/agent.js'); // makes the chat tables
const { config } = await import('../lib/config.js');
const { bashEditDetails } = await import('../lib/bash-edit-diff.js');
const { keepCutAnswer } = await import('../lib/agent/stream.js');

const { ok, done } = counter();
const J = JSON.stringify;

// #842: search commands, [command, pattern]
for (const [command, pattern] of [
  ['grep -e foo file.txt', 'foo'], ['grep -rne foo .', 'foo'], ['grep -efoo file.txt', 'foo'], ['grep --regexp=foo f.txt', 'foo'], ['grep --regexp foo f.txt', 'foo'],
  ['rg -t js foo', 'foo'], ['rg -tjs foo', 'foo'], ['rg -T md foo', 'foo'], ['rg --type js foo src', 'foo'], ['rg --glob "*.js" foo', 'foo'], ['rg -g "*.js" foo', 'foo'],
  ['rg -r new foo', 'foo'], ['grep -r foo dir', 'foo'], ['grep -A 3 foo f', 'foo'], ['grep -A3 foo f', 'foo'], ['grep -m1 foo f', 'foo'], ['grep -d skip foo f', 'foo'],
  ['grep -- -x f', '-x'], ['rg -n "needle" /opt', 'needle'], ['grep -f patterns.txt f', null], ['grep --file=p f', null], ['cat x | grep y', null], ['ls -e foo', null],
]) ok(bashPattern(command) === pattern, `pattern of ${command}`, J(bashPattern(command)));

// #842: control sequences, also the private ones
const E = '\x1b';
for (const s of [`${E}[?25l`, `${E}[?25h`, `${E}[?1049h`, `${E}[>4;2m`, `${E}[=3h`, `${E}[<u`, `${E}[2 q`, `${E}[!p`, `${E}[1;31m`, `${E}[2K`]) {
  ok(stripAnsi(`a${s}b`) === 'ab', `control code ${J(s)} is taken out`, J(stripAnsi(`a${s}b`)));
}
ok(!ansiRuns(`${E}[>4;2mx`)[0].dim && ansiRuns(`${E}[1mx`)[0].bold, 'a private "m" sequence sets no colour or weight');

// #840: every mark that makes the parser slow, alone and mixed; what passes the guard parses fast
for (const unit of ['*a ', '_a ', '~a ', '~~a ', '*a _b ', '*a _b ~c ']) {
  ok(tooSlow(unit.repeat(4000)), `loose marks ${J(unit)} are shown as text`);
  const passes = unit.repeat(Math.floor(1000 / unit.replace(/[^*_~]/g, '').length));
  const from = performance.now(); marked.parse(passes, { gfm: true, breaks: true });
  const ms = Math.round(performance.now() - from);
  ok(!tooSlow(passes) && ms < 1500, `the most that passes of ${J(unit)} parses quickly`, `${ms} ms`);
}
ok(!tooSlow(`text\n\n~~~\n${'a_b ~ *\n'.repeat(3000)}~~~\n`) && !tooSlow('see ~/a_b and **bold** text. '.repeat(100)), 'code blocks and ordinary text are not');

// #842: more files than are kept
const now = Date.now();
db.prepare("INSERT INTO conversations (id, title, created, updated) VALUES ('v1', 't', ?, ?)").run(now, now);
db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES ('v1', ?, 'action', 'b', ?)").run(now, J({ tool: 'Bash', machine: config.self.name, tool_use_id: 'T1' }));
const entry = (i) => ({ file_path: `/srv/f${i}`, old_string: 'a', new_string: 'b' });
const details = (n) => bashEditDetails('v1', { tool_use_id: 'T1' }, { bashEditDiff: Array.from({ length: n }, (_, i) => entry(i)) });
ok(details(14).bashEditDiff?.length === 10 && details(14).bashEditMore === 4, 'the number of files left out is kept', J(details(14).bashEditMore));
ok(details(10).bashEditMore === undefined && details(1).bashEditMore === undefined, 'nothing is added when all files are kept');

// #843: what is left of a running answer when the turn was stopped
const answers = () => db.prepare("SELECT text FROM messages WHERE conversation = 'v1' AND role = 'assistant' ORDER BY id").all().map((r) => r.text);
for (const [s, kept] of /** @type {Array<[{ stopped: boolean, liveText?: string }, number]>} */ ([[{ stopped: true, liveText: 'half an answer' }, 1], [{ stopped: true, liveText: '' }, 0], [{ stopped: true, liveText: '  ' }, 0], [{ stopped: false, liveText: 'ended' }, 0], [{ stopped: true }, 0]])) {
  const before = answers().length;
  keepCutAnswer('v1', s);
  ok(answers().length - before === kept && s.liveText === '', `running text of ${J({ stopped: s.stopped })}: ${kept} message kept`, J(answers()));
}

done();
