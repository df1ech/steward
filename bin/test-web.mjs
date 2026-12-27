// Standalone tests for lib/web-mcp.mjs.
// Local test servers on 127.0.0.1 (reachable only via the test option testAllowed, not via MCP), plus a few
// SearXNG stub; real internet only with STEWARD_TEST_INTERNET=1. Usage: node bin/test-web.mjs   (no restart of Steward needed)
import './fixtures/env.mjs';
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { blocked, webFetch, webSearch, LIMITS, _path } from '../lib/web-mcp.mjs';

let good = 0, error = 0;
const ok = (c, name, extra = '') => { if (c) good++; else error++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const denies = async (p, name, pattern) => {
  try { const r = await p; ok(false, name, `not refused (${r.url})`); }
  catch (e) { ok(!pattern || pattern.test(e.message), name, e.message); }
};

// 1. IP list
const intern = ['127.0.0.1', '10.1.2.3', '172.16.5.5', '192.168.77.65', '192.168.77.252', '169.254.169.254', '100.64.0.1', '0.0.0.0',
  '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd00::1', 'fd00:ec2::254', 'fe80::1', 'ff02::1', '64:ff9b::a00:1', '2002:c0a8:101::1', 'geen-ip'];
const publicSettings = ['8.8.8.8', '1.1.1.1', '93.184.215.14', '2a00:1450:4001::200e', '2606:4700::1111'];
ok(intern.every(blocked), 'interne/gereserveerde adressen geblokkeerd', intern.filter((i) => !blocked(i)).join(' '));
ok(!publicSettings.some(blocked), 'public addresses allowed', publicSettings.filter(blocked).join(' '));

// 2. URLs without test exception
for (const u of ['http://127.0.0.1/', 'http://localhost:3000/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://2130706433/',
  'http://0x7f.1/', 'http://192.168.1.1/', 'http://192.168.77.65:8080/search?q=x', 'http://pihole.example.lan/', 'http://[::ffff:127.0.0.1]/'])
  await denies(webFetch(u), `weigert ${u}`, /internal|reserved|not found/);
await denies(webFetch('file:///etc/passwd'), 'weigert file://', /only http/);
await denies(webFetch('ftp://ftp.debian.org/'), 'weigert ftp://', /only http/);
await denies(webFetch('http://user:pw@example.com/'), 'weigert inloggegevens', /credentials/);
await denies(webFetch('http://localtest.me/'), 'refuses a public name that points to 127.0.0.1', /internal|not found/);

// 3. Local test server
const seen = [];
const srv = http.createServer((req, res) => {
  seen.push({ url: req.url, cookie: req.headers.cookie, ua: req.headers['user-agent'] });
  const u = new URL(req.url, 'http://x');
  const r = (s, h, b) => { res.writeHead(s, h); res.end(b); };
  switch (u.pathname) {
    case '/html': return r(200, { 'Content-Type': 'text/html; charset=utf-8' }, '<html><head><title>Test &amp; titel</title><style>body{x}</style></head><body><script>geheim()</script><h1>Kop</h1><p>Caf&eacute; &#8364;5 &lt;ok&gt;</p><ul><li>een</li><li>twee</li></ul><!-- weg --></body></html>');
    case '/to-lan': return r(302, { Location: 'http://192.168.1.1/' });
    case '/to-meta': return r(301, { Location: 'http://169.254.169.254/latest/meta-data/' });
    case '/to-file': return r(302, { Location: 'file:///etc/shadow' });
    case '/chain': { const n = Number(u.searchParams.get('n')); return n > 0 ? r(302, { Location: `/chain?n=${n - 1}` }) : r(200, { 'Content-Type': 'text/plain' }, 'einde keten'); }
    case '/signed': return r(302, { Location: `/plain?X-Amz-Signature=${'0a1b2c3d'.repeat(8)}` });
    case '/cookie': return r(302, { 'Set-Cookie': 'sessie=abc; Path=/', Location: '/html' });
    case '/large': { res.writeHead(200, { 'Content-Type': 'text/plain' }); const block = 'woord '.repeat(10000); let i = 0; const write = () => { while (i < 100) { i++; if (!res.write(block)) return res.once('drain', write); } res.end(); }; write(); res.on('error', () => {}); return; }
    case '/bomb': return r(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' }, zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024, 'a')));
    case '/bin': return r(200, { 'Content-Type': 'application/octet-stream' }, Buffer.from([0, 1, 2, 3]));
    case '/png': return r(200, { 'Content-Type': 'image/png' }, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
    case '/zero': return r(200, { 'Content-Type': 'text/plain' }, Buffer.from('tekst\0met nul'));
    case '/no-kind': return r(200, {}, Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0]));
    case '/slow': return; // never answer
    case '/404': return r(404, { 'Content-Type': 'text/plain' }, 'weg');
    case '/search': return r(200, { 'Content-Type': 'application/json' }, JSON.stringify({ results: [
      { title: 'Debian trixie released', url: 'https://www.debian.org/News/2025/trixie', content: 'Debian 13 trixie' },
      { title: 'Release notes', url: 'https://www.debian.org/releases/trixie/', content: 'notes' }] }));
    default: return r(200, { 'Content-Type': 'text/plain' }, 'hallo');
  }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(undefined)));
// SearXNG: a local stub with the SearXNG JSON shape; STEWARD_TEST_SEARXNG=<url> tests a real instance instead.
const SEARXNG = process.env.STEWARD_TEST_SEARXNG || `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (srv.address()).port}`;
const B = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (srv.address()).port}`;
const T = { testAllowed: new Set(['127.0.0.1']) };

await denies(webFetch(`${B}/`), 'refuses own test server without test exception', /internal/);
const h = await webFetch(`${B}/html`, T);
ok(h.title === 'Test & titel' && /Kop/.test(h.text) && /Café €5 <ok>/.test(h.text) && /- een\n- twee/.test(h.text) && !/geheim|body\{|weg/.test(h.text), 'HTML to plain text', JSON.stringify(h.text));
await denies(webFetch(`${B}/to-lan`, T), 'redirect to LAN refused', /internal/);
await denies(webFetch(`${B}/to-meta`, T), 'redirect to metadata refused', /internal/);
await denies(webFetch(`${B}/to-file`, T), 'redirect to file:// refused', /only http/);
ok((await webFetch(`${B}/chain?n=3`, T)).text === 'einde keten', '3 redirects allowed');
await denies(webFetch(`${B}/chain?n=4`, T), '4 redirects refused', /redirects/);
seen.length = 0;
await webFetch(`${B}/cookie`, T);
ok(seen.length === 2 && seen.every((g) => !g.cookie) && seen.every((g) => g.ua === 'Mozilla/5.0 (compatible; StewardWeb/1.0)'), 'no cookies, fixed User-Agent', JSON.stringify(seen));
const g = await webFetch(`${B}/large`, T);
ok(g.truncated && g.bytes === LIMITS.maxBytes && g.text.length < LIMITS.maxText + 100 && /cut:/.test(g.text), 'large page (6 MB) cut at 2 MB and ~3000 tokens', `bytes ${g.bytes}, tekst ${g.text.length}`);
const bomb = await webFetch(`${B}/bomb`, T);
ok(bomb.truncated && bomb.bytes === LIMITS.maxBytes, 'gzip bomb (50 MB) cut at 2 MB', `bytes ${bomb.bytes}`);
await denies(webFetch(`${B}/bin`, T), 'octet-stream refused', /not a text page/);
await denies(webFetch(`${B}/png`, T), 'image/png refused', /not a text page/);
await denies(webFetch(`${B}/zero`, T), 'text with null bytes refused', /binary/);
await denies(webFetch(`${B}/no-kind`, T), 'refused without Content-Type and binary', /binary/);
await denies(webFetch(`${B}/404`, T), 'HTTP 404 reported', /404/);
const t0 = Date.now();
await denies(webFetch(`${B}/slow`, { ...T, timeoutMs: 1500 }), 'time-out', /timeout/);
ok(Date.now() - t0 < 3000, 'timeout on time', `${Date.now() - t0} ms`);

// 4. SearXNG (a local stub unless STEWARD_TEST_SEARXNG is set), and the real internet only on request: the suite must be
// green without a network (#727). Redirects are tested against the local server above.
if (process.env.STEWARD_TEST_INTERNET === '1') {
  try { const e = await webFetch('https://example.com/'); ok(/Example Domain/.test(e.title + e.text), 'https://example.com opgehaald', `${e.bytes} B`); }
  catch (e) { ok(false, 'https://example.com opgehaald', e.message); }
  // External redirect service (third party; if it gives an HTTP error itself, skip: locally it is already tested).
  { let done = false;
    for (const d of ['https://httpbingo.org/redirect-to?url=http%3A%2F%2F127.0.0.1%2F', 'https://httpbin.org/redirect-to?url=http%3A%2F%2F127.0.0.1%2F']) {
      try { const r = await webFetch(d); ok(false, 'external redirect to 127.0.0.1 refused', `not refused (${r.url})`); done = true; break; }
      catch (e) { if (/^HTTP \d/.test(e.message) || /timeout/.test(e.message)) continue; ok(/address 127\.0\.0\.1/.test(e.message), 'external redirect to 127.0.0.1 refused', `${new URL(d).host}: ${e.message}`); done = true; break; }
    }
    if (!done) console.log('SKIP external redirect test: services refuse the request themselves (tested locally)'); }
} else console.log('not run: internet checks (set STEWARD_TEST_INTERNET=1)');
try {
  const z = await webSearch('debian trixie release', { searxng: SEARXNG });
  ok(z.lines.length > 0 && z.lines.length <= 8 && z.lines.every((r) => r.length < 450 && !r.includes('\n')), 'zoeken: 1-8 compacte regels', `${z.lines.length} regels, langste ${Math.max(...z.lines.map((r) => r.length))}`);
  console.log(`     ${z.lines[0]}`);
} catch (e) { ok(false, 'zoeken via SearXNG', e.message); }

// 4b. A secret never leaves in an address or a question (#823): refused before anything is sent, and masked in the log.
// All values are made up.
const GH = `gh${'p'}_${'aB3dE5fG7hJ9'.repeat(3)}`, PWD = 'hunter2secret1';
const asks = [`${B}/x?q=${GH}`, `${B}/${GH}`, `${B}/x?token=${PWD}`, `${B}/x?a=1&api_key=${PWD}`, `${B}/x?q=${encodeURIComponent(`password=${PWD}`)}`, `${B}/x?q=${encodeURIComponent(encodeURIComponent(`password: ${PWD}`))}`, `${B}/x?q=Authorization:+Bearer+${'aB3dE5fG7hJ9'.repeat(2)}`,
  `${B}/x?q=%E0%A4%A&t=password%3D${PWD}`, `${B}/x?q=${encodeURIComponent(`https://u:${PWD}@h.example/`)}`, `${B}/x#${GH}`, `http://${GH}.example.com/`];
const before = seen.length;
for (const u of asks) await denies(webFetch(u, T), `an address with a secret is refused: ${u.slice(B.length, B.length + 24)}…`, /looks like a secret/);
for (const q of [`what is ${GH}`, `my password is ${PWD} why`, `${'x '.repeat(160)} token=${PWD}`]) await denies(webSearch(q, { searxng: SEARXNG }), 'a question with a secret is refused', /looks like a secret/);
ok(seen.length === before, 'and nothing was sent', `${seen.length - before}`);
for (const u of [`${B}/html?page=12&sort=token`, `${B}/html?q=how+to+rotate+an+API+key+2026`, `${B}/html?id=8b7a5a50-1c1c-4a8e-9c55-0a1b2c3d4e5f`]) ok(!!(await webFetch(u, T)).url, 'an ordinary address still works');
ok((await webFetch(`${B}/signed`, T)).url.includes('X-Amz-Signature'), 'a redirect to a signed address of the site is followed');

// 5. MCP over stdio + log line
const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proef-web-')), 'web.log');
// The playground and the memory are reached over ssh: a stand-in answers, so that no test reaches a real machine.
const bin = path.join(path.dirname(log), 'bin');
fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\ncat >/dev/null\necho "{}"\n', { mode: 0o755 });
const kind = spawn(process.execPath, [_path], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STEWARD_CONVERSATION: 'proef-123', STEWARD_WEB_LOG: log, STEWARD_SEARXNG: SEARXNG }, stdio: ['pipe', 'pipe', 'inherit'] });
const answer = new Map(); let ub = '';
kind.stdout.on('data', (d) => { ub += d; let i; while ((i = ub.indexOf('\n')) >= 0) { const m = JSON.parse(ub.slice(0, i)); ub = ub.slice(i + 1); answer.set(m.id, m); } });
const emit = (m) => kind.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
emit({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
emit({ method: 'notifications/initialized' });
emit({ id: 2, method: 'tools/list' });
emit({ id: 3, method: 'tools/call', params: { name: 'web_fetch', arguments: { url: 'http://192.168.77.65:8080/' } } });
emit({ id: 4, method: 'tools/call', params: { name: 'web_search', arguments: { question: 'proxmox ve' } } });
const secretCalls = [['web_fetch', { url: `https://h.example/?q=${GH}` }], ['web_fetch', { url: `https://h.example/?q=password%3D${PWD}` }], ['web_search', { question: `x token=${PWD}` }], ['playground', { command: `curl -u me:${PWD} https://h.example/` }], ['remember', { text: `the password: ${PWD}`, title: 'x' }], ['web_search', { question: `${'y'.repeat(290)} token=${GH}` }]];
for (const [i, [name, args]] of secretCalls.entries()) emit({ id: 10 + i, method: 'tools/call', params: { name, arguments: args } });
kind.stdin.end();
await new Promise((r) => kind.on('exit', r));
ok(answer.get(1)?.result?.serverInfo?.name === 'web', 'MCP initialize');
ok(JSON.stringify(answer.get(2)?.result?.tools?.map((t) => t.name)) === '["web_search","web_fetch","playground","search_memory","remember","forget","link"]', 'MCP tools/list: web_zoek, web_haal');
ok(answer.get(3)?.result?.isError && /refused/.test(answer.get(3).result.content[0].text), 'MCP web_fetch to LAN refused', answer.get(3)?.result?.content?.[0]?.text);
ok(!answer.get(4)?.result?.isError && /Search results/.test(answer.get(4)?.result?.content?.[0]?.text || ''), 'MCP web_search gives resultaten');
const rules = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
ok(!/hunter2|aB3dE5fG/.test(rules.join('\n')) && rules.length === 2 + secretCalls.length, 'the log holds none of the secrets of six more calls', rules.slice(2).map((r) => r.split('\t').slice(2, 6).join(' | ')).join(' // '));
ok(rules.every((r) => r.split('\t').length === 6 && r.split('\t')[1] === 'proef-123'), 'logregels (tijd, chat-id, soort, tekst, bytes, uitkomst)', rules.map((r) => r.split('\t').slice(1, 6).join(' | ')).join(' // '));
ok((fs.statSync(log).mode & 0o777) === 0o600, 'log heeft modus 600');
fs.rmSync(path.dirname(log), { recursive: true });

console.log(`
${good} ok, ${error} failed`);
srv.closeAllConnections(); srv.close();
process.exit(error ? 1 : 0);
