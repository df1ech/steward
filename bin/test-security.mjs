// Tests of the fixes for the static-analysis findings (item 13 of the clean-up plan): regexes that backtracked
// quadratically, own-key lookups for names from a URL, and the warning for a Home Assistant token over http://.
// Each ReDoS test sends the crafted input through the public function (slow before the fix) and compares the new
// scan with the old regex on fixed and random inputs (same result). Usage: node bin/test-security.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STEWARD_RDNS = 'false';
const { config, loadConfig } = await import('../lib/config.js');
const { targetMachine, isUncertain } = await import('../lib/target.js');
const { ESC, DOMAIN_SUFFIX, SELF_HOSTS } = await import('../lib/target/machines.js');
const outbound = await import('../lib/target/outbound.js');
const { lintText } = await import('../lib/workplan.js');
const { planMachines } = await import('../lib/workplan/plan.js');
const text = await import('../lib/text.js');
const local = await import('../lib/local.js');
const mcp = await import('../lib/mcp.js');
const texts = await import('../lib/workplan/texts.js');
const { PLAN_LINE } = await import('../lib/agent/turn-finish.js');
const auto = await import('../lib/auto.js');
const { logCalls, LOG_CALL } = await import('../lib/changes.js');
const { noItems } = await import('../lib/workplan/plan.js');
const web = await import('../lib/web-mcp.mjs');

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
// Generous for a slow machine; the old forms took 0.5–3 s on these inputs, the new ones a few ms.
const BUDGET_MS = 250;
const SIZE = 100000;
const fast = (name, fn) => {
  const t = performance.now();
  fn();
  const ms = performance.now() - t;
  ok(ms < BUDGET_MS, `${name} < ${BUDGET_MS} ms`, `${ms.toFixed(0)} ms`);
};
// Deterministic random inputs from a vocabulary of the parts the patterns look at.
function random(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function corpus(words, count, seed, maxWords = 10) {
  const r = random(seed), out = [];
  for (let i = 0; i < count; i++) {
    let s = '';
    const n = 1 + Math.floor(r() * maxWords);
    for (let k = 0; k < n; k++) s += words[Math.floor(r() * words.length)];
    out.push(s);
  }
  return out;
}
const same = (name, inputs, a, b) => {
  const diff = inputs.find((s) => JSON.stringify(a(s)) !== JSON.stringify(b(s)));
  ok(diff === undefined, `${name}: same result as the old regex on ${inputs.length} inputs`, diff === undefined ? '' : `differs on ${JSON.stringify(diff)}`);
};

// The old forms, kept here only to prove the new scans give the same answers.
const FETCH_SELF = ['localhost', '127\\.', ...config.self.hostnames.map((h) => `${ESC(h)}${DOMAIN_SUFFIX}`), ...SELF_HOSTS].join('|');
const OLD = {
  networkCode: new RegExp(`${/\b(import|from)\s+[\w., ]*\b(paramiko|asyncssh|fabric|socket|requests|urllib\d?|httpx|aiohttp|http|ftplib|telnetlib|smtplib|pexpect)\b|\buse\s+(IO::Socket|Net::|LWP|HTTP::)|require\(\s*['"](node:)?(net|http|https|tls|dgram)['"]|from\s+['"](node:)?(net|http|https|tls|dgram)['"]|\bfetch\s*\(\s*['"`]https?:\/\//.source}(?!${FETCH_SELF})${/|['"](ssh|scp|rsync|sshpass|nc|curl|wget)['"]\s*[,\]]/.source}`),
  inlineCode: /(?<![\w.-])(python[\d.]*|perl|ruby|node|php)(\s+-\S+)*?(\s+(-\w*[cerE]\w*|-)(?=\s|$|['"<])|\s*<<)/,
  envSplit: /\benv(\s[^|;&\n]*)?\s(-\w*S|--split-string)/,
  readOnly: /\s*\((alleen\s+)?lezen\)\s*$/i,
  unwrap: /\s*\n\s*/g,
  commandName: /<command-name>(.*?)<\/command-name>/,
  bashInput: /<bash-input>([\s\S]*?)<\/bash-input>/,
  resultLine: /^\s*\**RESULT(?:AAT)?:?\**:?.*$/m,
  planLine: /^\s*(?:WORKPLAN|WERKPLAN)(-START)?:\s*([\w.-]+)\s*$/m,
  fileName: /[\w./-]+\.(?:m?js|py|md|sh|json|css|html|sql)\b/g,
  logCall: /(?:^|[;&|\n(`]\s*|\bsudo\s+)(?:\/usr\/local\/sbin\/)?(afsluit|wlog)[ \t]+/g,
  noItems: /^\s*(geen|niets|-|–|start)?\s*\.?\s*$/i,
  urlOrIp: /[a-z][\w+.-]*:\/\/\S+|\b\d+\.\d+\.\d+\.\d+\b/gi,
};

// 1. Network code in inline scripts (lib/target/outbound.js).
{
  const words = ['import', 'from', 'import ', 'from ', ' ', '  ', '\t', '\n', ',', '.', ', ', 'x', 'os', 'sys', 'socket', 'requests', 'paramiko', 'http', 'urllib2', 'urllib', 'httpx', 'important', 'xsocket', 'socketx', '(', ')', '"', "'", 'require(', "'net'", '"node:http"', 'fetch(', "fetch('https://", 'example.com', 'localhost', 'use ', 'IO::Socket', 'LWP', "['ssh', ", '"curl"]', 'ssh', ';'];
  const inputs = [...corpus(words, 40000, 1), 'from requests import get', 'import socket, sys', 'import os\nimport\nsocket', 'from x import (paramiko)', 'import important', "require('node:net')", "fetch('https://example.com/x')", "fetch('https://localhost/x')", "['ssh', 'host']"];
  same('networkCode', inputs, (s) => outbound.networkCode(s), (s) => OLD.networkCode.test(s));
  ok(outbound.networkCode('from requests import get') && outbound.networkCode('import socket, sys') && !outbound.networkCode('import important'), 'networkCode: known positives and negatives');
  fast('networkCode on "import" + 100 000 blanks', () => outbound.networkCode(`import${' '.repeat(SIZE)}`));
  fast('networkCode on "import a, " repeated', () => outbound.networkCode('import a, '.repeat(SIZE / 10)));
}
{
  const words = ['python', 'python3', 'python3.11', 'node', 'perl', 'ruby', 'php', 'xnode', ' ', '  ', '\t', '\n', '-', '-c', '-e', '-E', '-r', '-a', '-W', '-X', '-ac', '-x=', '=', 'dev', '<<', "<<'EOF'", "'", '"', '<', 'print(1)', '-a<<x', '-<<', ';'];
  const inputs = [...corpus(words, 40000, 2), 'python3 -c "print(1)"', 'python - <<EOF', 'node -e x', 'perl -W -e 1', 'python -m http.server', 'python3.11<<EOF', 'python -a<<x'];
  same('inlineCode', inputs, (s) => outbound.inlineCode(s), (s) => OLD.inlineCode.exec(s)?.[1] ?? null);
  fast('inlineCode on "python -a=" repeated', () => outbound.inlineCode('python -a='.repeat(SIZE / 10)));
}
{
  const words = ['env', 'env ', ' ', '\t', '\n', '-S', '-iS', '-i', '-u', 'X=1', '--split-string', '--split', '|', ';', '&', 'printenv', 'environment', 'x', 'S', '-'];
  const inputs = [...corpus(words, 40000, 3, 12), 'env -S "a b"', 'env X=1 -iS cmd', 'env\n-S', 'env x | -S', 'printenv -S'];
  same('envSplit', inputs, (s) => outbound.envSplit(s), (s) => OLD.envSplit.test(s));
  fast('envSplit on "env " repeated', () => outbound.envSplit('env '.repeat(SIZE / 4)));
}
{
  const words = ['a', 'B', '1', '_', '+', '.', '-', '://', ':', '/', ' ', '\n', 'http', '1.2.3.4', '192.0.2.10', 'x', 'é', '@', '[', ']'];
  const all = (re) => (s) => [...s.matchAll(re)].map((m) => [m.index, m[0]]);
  same('URL_OR_IP', corpus(words, 40000, 10, 12), all(outbound.URL_OR_IP), all(OLD.urlOrIp));
  fast('URL_OR_IP on 100 000 letters', () => [...'a'.repeat(SIZE).matchAll(outbound.URL_OR_IP)]);
  fast('URL_OR_IP on 100 000 underscores', () => [...'_'.repeat(SIZE).matchAll(outbound.URL_OR_IP)]);
}
// The same inputs through the public entry point (also reaches the nested-command check).
for (const [name, command] of [
  ['import + blanks', `python3 -c "import${' '.repeat(SIZE)}"`],
  ['python -a= repeated', 'python -a='.repeat(SIZE / 10)],
  ['env repeated', 'env '.repeat(SIZE / 4)],
  ['curl in bash -c with a long word', `bash -c "curl ${'a'.repeat(SIZE)}"`],
]) fast(`targetMachine: ${name}`, () => targetMachine('Bash', { command }));
// Work that multiplies: launchers in launchers, expansions that never close, heredocs on every line. A budget stops the
// analysis, so these may use more time than the scans above, but the event loop never stands still for seconds.
const WORK_BUDGET_MS = 1000;
const numbered = (n) => Array.from({ length: n }, (_, i) => `w${i}`);
for (const [name, command] of [
  ['watch in watch, 22 deep', 'watch '.repeat(22)],
  ['su in su, 23 deep', 'su '.repeat(23)],
  ['$( never closed, 16 000 times', '$('.repeat(16000)],
  ['$(\\) never closed, 16 000 times', '$(\\)'.repeat(16000)],
  ['${ never closed, 20 000 times', '${'.repeat(20000)],
  ['"${x: never closed, 20 000 times', `"${'${x:-'.repeat(20000)}`],
  ['$(( never closed, 16 000 times', '$(('.repeat(16000)],
  ['(( never closed, 16 000 times', '(('.repeat(16000)],
  ['(( as groups, 5000 times', '((a);b)\n'.repeat(5000)],
  ['tmux with 4000 words', `tmux ${numbered(4000).join(' ')}`],
  ['10 000 heredocs without an end', 'cat <<A x\n'.repeat(10000)],
  ['8000 heredocs on one line', `cat ${'<<A '.repeat(8000)}\n${'A\n'.repeat(8000)}`],
  ['20 000 different commands', numbered(20000).join(';')],
  ['sshpass in sshpass', 'sshpass '.repeat(10000)],
  ['20 000 commands joined with &&', `${'a && '.repeat(20000)}b`],
  ['cd, 10 000 times', 'cd /usr; '.repeat(10000)],
  ['8000 variables', numbered(8000).map((x) => `${x}=1; echo $${x}`).join('; ')],
  ['a loop over 30 values with 1500 commands', `for i in ${numbered(30).join(' ')}; do ${'x $i; '.repeat(1500)} done`],
  ['cat in a pipe, 5000 times, and a shell', `${'cat | '.repeat(5000)}sh`],
  ['sed with 30 000 open brackets', `sed 's/${'['.repeat(30000)}/x/' f`],
  ['awk with 5000 rules', `awk '${'/a/ {print $1 "x" | "cat"} '.repeat(5000)}' f`],
  ['5000 scripts that are not there', numbered(5000).map((x) => `bash /none/${x}.sh`).join(';')],
]) {
  const t = performance.now();
  let target;
  try { target = targetMachine('Bash', { command }); } catch (e) { target = `throws ${e.message}`; }
  const ms = performance.now() - t;
  ok(ms < WORK_BUDGET_MS && !target.startsWith('throws'), `targetMachine: ${name} < ${WORK_BUDGET_MS} ms`, `${ms.toFixed(0)} ms, ${target}`);
}
for (const command of [`${'watch '.repeat(40)}ssh pve reboot`, `tmux ${numbered(4000).join(' ')} ssh pve reboot`]) {
  ok(isUncertain(targetMachine('Bash', { command })), `out of budget is uncertain, never a plain target: ${command.slice(0, 20)}…`);
}

// 2. Read-only mark in a plan's Machines line (lib/workplan/plan.js).
{
  const machinesOf = (line) => planMachines({ context: `Machines: ${line}`, points: [] }).machines.map((m) => [m.name, m.needed]);
  const oldMachinesOf = (line) => {
    const out = new Map();
    for (let t of line.split(',')) {
      t = t.trim().replace(/\.$/, '').trim();
      if (!t || /^(geen|-|–)$/i.test(t)) continue;
      const name = t.replace(OLD.readOnly, '').trim();
      if (!out.has(name)) out.set(name, OLD.readOnly.test(t) ? 'read' : 'write');
    }
    return [...out];
  };
  const words = ['a', 'b c', ' ', '  ', '\t', '(lezen)', '(LEZEN)', '(alleen lezen)', '(alleen  lezen)', '(alleen\tlezen)', '(lezen', 'lezen)', ',', '.', 'geen', '-', 'x (lezen).'];
  same('read-only mark', corpus(words, 20000, 4), machinesOf, oldMachinesOf);
  fast('lintText on a Machines line with 100 000 blanks', () => lintText(`# W\n- [ ] a\n  Na: geen\n  Last: middel (~1 M) · subchat\n  Machines: a${' '.repeat(SIZE)}b\n`));
}

// 3. Text helpers (lib/text.js): plan context paragraphs, tags in session transcripts.
{
  const words = ['a', ' ', '  ', '\t', '\n', '\n\n', ' \n ', '\r', '\u00a0', 'b c'];
  same('unwrapLines', corpus(words, 20000, 5, 12), text.unwrapLines, (s) => s.replace(OLD.unwrap, ' '));
  fast('unwrapLines on 100 000 tabs', () => text.unwrapLines(`a${'\t'.repeat(SIZE)}b`));
  const tags = ['<command-name>', '</command-name>', '<bash-input>', '</bash-input>', 'x', ' ', '\r', '\u2028', '<', '>'];
  const tagInputs = corpus(tags, 20000, 6, 8);
  same('betweenOnLine', tagInputs, (s) => text.betweenOnLine(s, '<command-name>', '</command-name>'), (s) => OLD.commandName.exec(s)?.[1] ?? null);
  same('between', tagInputs, (s) => text.between(s, '<bash-input>', '</bash-input>'), (s) => OLD.bashInput.exec(s)?.[1] ?? null);
  fast('betweenOnLine on "<command-name>" repeated', () => text.betweenOnLine('<command-name>'.repeat(SIZE / 14), '<command-name>', '</command-name>'));
}

// 3b. Line patterns that may follow blank lines (sub-chat results, plan start, effort marks), trailing characters,
// file names in a message.
{
  const words = ['RESULT:', 'RESULTAAT', 'RESULTAAT:', '**RESULTAAT:**', '*', '**', ':', ' ', '  ', '\t', '\n', '\n\n', '\r\n', '\r', '\u2028', 'x', 'ok', 'WERKPLAN:', 'WERKPLAN-START:', 'plan-1', 'a.b', 'Effort: xhigh — ', 'effort:  XHIGH -- ', '—', 'why'];
  const inputs = corpus(words, 30000, 7, 12);
  const groups = (m) => (m ? [...m] : null);
  const LINE = /^[^\S\n\r\u2028\u2029]*\**RESULT(?:AAT)?:?\**:?.*$/m; // the shape withoutLine() is written for
  same('withoutLine (result line)', inputs, (s) => text.withoutLine(s, LINE), (s) => s.replace(OLD.resultLine, ''));
  // Reference: line by line, the last line with a colon and a value.
  const slowResult = (s) => s.split(/[\n\r\u2028\u2029]/).map((l) => /^\**RESULT(?:AAT)?\**:\**(.*)$/.exec(l.trim())?.[1].trim().replace(/\*+$/, '').trim()).filter(Boolean).at(-1) || '';
  same('resultLine', inputs, texts.resultLine, slowResult);
  same('PLAN_LINE groups', inputs, (s) => groups(s.match(PLAN_LINE))?.slice(1) ?? null, (s) => groups(s.match(OLD.planLine))?.slice(1) ?? null);
  const blanks = `${'\n'.repeat(SIZE)}x`;
  fast('resultLine after 100 000 blank lines', () => texts.resultLine(blanks));
  fast('withoutLine after 100 000 blank lines', () => text.withoutLine(blanks, LINE));
  fast('PLAN_LINE after 100 000 blank lines', () => blanks.match(PLAN_LINE));
  fast('pointChoice after 100 000 blank lines', () => auto.pointChoice({ text: blanks }));
  fast('Model line with 100 000 blanks', () => auto.pointChoice({ text: `Model: fable${' '.repeat(SIZE)}high${' '.repeat(SIZE)}- x` }));
  const chars = ['.', ',', ':', ';', '*', 'a', ' ', '/'];
  same('trimTrailing', corpus(chars, 20000, 8, 12), (s) => text.trimTrailing(s, '.,:;'), (s) => s.replace(/[.,:;]+$/, ''));
  fast('trimTrailing on 100 000 dots and a letter', () => text.trimTrailing(`/${'.'.repeat(SIZE)}a`, '.,:;'));
  const names = ['a', 'lib', '/', '.', '-', '_', 'x.js', '.mjs', '.md', '.json', 'html', ' ', '\n', 'é', '(', '.jsx', 'js'];
  same('fileCount', corpus(names, 30000, 9, 12), auto.fileCount, (s) => new Set(s.match(OLD.fileName) || []).size);
  fast('fileCount on 100 000 name characters', () => auto.fileCount('a'.repeat(SIZE)));
}

{
  const words = ['geen', 'GEEN', 'niets', '-', '–', 'start', '.', ' ', '  ', '\t', '\u00a0', '2', '1-3', 'x', 'geen.'];
  same('noItems', corpus(words, 20000, 11, 6), noItems, (s) => OLD.noItems.test(s));
  fast('noItems on 100 000 blanks and a word', () => noItems(`${' '.repeat(SIZE)}import`));
  fast('lintText on "Na: geen" + 100 000 blanks + a word', () => lintText(`# W\n- [ ] a\n  Na: geen${' '.repeat(SIZE)}x\n  Last: middel (~1 M) · subchat\n  Machines: a\n`));
  const calls = ['afsluit', 'wlog', ' ', '\t', '\n', '\n\n', ';', '&&', '|', '(', '`', 'sudo ', '/usr/local/sbin/', '"s" "w" "u"', ' -n', ' --geen-push', 'x', 'echo '];
  const ends = (re) => (s) => { const r = new RegExp(re), out = []; for (let m = r.exec(s); m; m = r.exec(s)) out.push([m.index + m[0].length, m[1]]); return out; };
  same('LOG_CALL (end and name of each call)', corpus(calls, 30000, 12, 10), ends(LOG_CALL), ends(OLD.logCall));
  fast('logCalls on 100 000 line breaks', () => logCalls('\n'.repeat(SIZE)));
}

// 3c. HTML of a fetched page (lib/web-mcp.mjs): the old chain of regexes as reference.
{
  const oldHtmlToText = (html) => {
    const title = web.entities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '').replace(/\s+/g, ' ').trim());
    let t = html.replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|template|svg|head|iframe|object|canvas|select|math)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<(td|th)\b[^>]*>/gi, ' | ')
      .replace(/<\/?(p|div|section|article|header|footer|main|aside|nav|ul|ol|tr|table|h[1-6]|pre|blockquote|dd|dt|dl|figure|figcaption|form|hr|address|details|summary)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, '');
    t = web.entities(t).replace(/[ \t\f\v\u00a0\u200b]+/g, ' ').split('\n').map((r) => r.trim()).filter((r, i, a) => r || a[i - 1]).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { title, text: t };
  };
  const tags = ['<', '>', '<!--', '-->', '--', '<script>', '</script>', '</script >', '</SCRIPT>', '<Script x>', '<style>', '</style>', '<svg', '</svg>', '<head>', '</head>', '<header>', '<title>', '</title>', '<TITLE a>', '<li>', '<li', '<lix>', '<td>', '<th>', '<p>', '</p>', '<pre>', '<div class=x>', '<br>', '<br/>', '<br />', 'a', 'b c', ' ', '\n', '&amp;', '&lt;', '&#65;', '<select>', '</select>', '<math>', '</math>', '<noscript>', '</noscript>', '"', '=', '/'];
  same('htmlToText', corpus(tags, 30000, 13, 14), web.htmlToText, oldHtmlToText);
  for (const [name, html] of [['"<"', '<'], ['"<!--"', '<!--'], ['"<script "', '<script '], ['"<li "', '<li '], ['"<title>"', '<title>']]) {
    fast(`htmlToText on 2 MB of ${name}`, () => web.htmlToText(html.repeat(Math.ceil(2 * 1024 * 1024 / html.length))));
  }
}

// 4. Masking of the local model's log (lib/local.js).
{
  const line = 'llama: api_key=abc123 token: xyz sk-ABCDEFGH12345 password = hunter2 plain text';
  ok(local.withoutSecrets(line) === 'llama: api_key=*** token: *** *** password = *** plain text', 'withoutSecrets: same masking on a normal line', local.withoutSecrets(line));
  ok(!local.withoutSecrets(`${'x'.repeat(600)} token=secret1`).includes('secret1'), 'withoutSecrets: a long line is cut, nothing of it leaks'); // nosemgrep: node_secret — test value
  fast('withoutSecrets on 20 lines of "token" repeated', () => local.withoutSecrets(Array(20).fill('token'.repeat(SIZE / 20)).join('\n')));
}

// 5. MCP server names from the URL are own keys only (lib/mcp.js).
for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
  const test = await mcp.test(name).then(() => 'ran', (e) => e.message);
  let on;
  try { mcp.setOn(name, false, 'test'); on = 'stored'; } catch (e) { on = e.message; }
  ok(test === 'Unknown MCP server.' && on === 'Unknown MCP server.', `MCP server "${name}" is unknown for test and on/off`, `${test} / ${on}`);
}

// 6. Home Assistant token over http:// gives a warning unless allow_insecure says it is intended.
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-security-'));
  const warned = (ha) => {
    const d = fs.mkdtempSync(path.join(root, 'c'));
    fs.writeFileSync(path.join(d, 'steward.toml'), `schema = 1\n[auth]\nrp_id = "steward.example.lan"\n[server]\ntls.cert_dir = "/nonexistent"\n[notify.ha]\nscript = "s"\n${ha}\n`);
    const r = loadConfig({ dir: d, env: {} });
    return { warning: r.problems.some((p) => p.level === 'warning' && p.key === 'notify.ha.url'), errors: r.problems.filter((p) => p.level !== 'warning').length };
  };
  const plain = warned('url = "http://192.0.2.70:8123"');
  ok(plain.warning && plain.errors === 0, 'http:// url: warning, still starts');
  ok(!warned('url = "http://192.0.2.70:8123"\nallow_insecure = true').warning, 'http:// with allow_insecure = true: no warning');
  ok(!warned('url = "https://ha.example.lan"').warning, 'https:// url: no warning');
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
