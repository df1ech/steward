// Test #225: the Steward MCP tool offer_file (lib/offered-files.js) and the attachment route it relies on.
// Tool: copies regular files from the allowed folders only (no symlinks, no '..' or symlinked folders out, size limit,
// no secret-looking names or content), adds the download card to the chat, survives in the export and is removed with
// the chat. Route: owner only, Content-Disposition per RFC 5987 without header injection, nosniff, no symlinks out of
// the chat folder. Usage: node bin/test-offered-files.mjs   (throwaway data folder and config, no live state)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';

const tmp = tempData('offered');
const src = fs.mkdtempSync(path.join(os.tmpdir(), 'offered-src-')); // outside the data folder, as the working folder is live
const work = path.join(src, 'work'), extra = path.join(src, 'extra'), outside = fs.mkdtempSync(path.join(os.tmpdir(), 'offered-outside-'));
for (const d of [work, extra]) fs.mkdirSync(d, { recursive: true });
// Own config folder: the fixture config plus a drop-in with the two allowed roots and a 1 MB limit.
const cfgDir = path.join(tmp, 'config');
fs.cpSync(process.env.STEWARD_CONFIG_DIR, cfgDir, { recursive: true });
fs.mkdirSync(path.join(cfgDir, 'conf.d'), { recursive: true });
fs.writeFileSync(path.join(cfgDir, 'conf.d', '50-offer.toml'), `[offer_file]\nroots = ["${work}", "${extra}"]\nmax_mb = 1\n`);
process.env.STEWARD_CONFIG_DIR = cfgDir;
process.env.STEWARD_WORKDIR = work;
process.env.STEWARD_ATTACHMENTS = path.join(tmp, 'attachments');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { ok, done } = counter();

const { config } = await import('../lib/config.js');
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const offered = await import('../lib/offered-files.js');
const att = await import('../lib/attachments.js');
const { chatApp } = await import('./fixtures/harness.mjs');
const { instructions } = await import('../lib/agent/prompts.js');
const { HARMLESS_TOOLS } = await import('../lib/claude-config-check.js');

ok(config.offer_file.max_mb === 1 && config.offer_file.roots.length === 2, 'the offer_file config keys are read (roots, max_mb)');
ok(offered.roots().includes(fs.realpathSync(work)) && offered.maxBytes() === 1024 * 1024, 'roots and limit come from the config');

const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const bob = makeUser(db, 'bob', 'user');
const chat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const write = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
const chatFolder = path.join(process.env.STEWARD_ATTACHMENTS, chat);
const filesIn = () => { try { return fs.readdirSync(chatFolder); } catch { return []; } };
const cards = () => db.prepare("SELECT text, details FROM messages WHERE conversation = ? AND details LIKE '%offeredFile%' ORDER BY id").all(chat).map((r) => ({ text: r.text, ...JSON.parse(r.details).offeredFile }));

// ---- the happy path ----
const archive = crypto.randomBytes(300 * 1024);
write(path.join(work, 'out', 'steward-src.tar.gz'), archive);
let said = await offered.offerFile(chat, { path: path.join(work, 'out', 'steward-src.tar.gz') });
ok(/download card/.test(said) && said.includes(sha(archive)), 'a regular file in the working folder is offered', said);
let card = cards().at(-1);
ok(card && card.name === 'steward-src.tar.gz' && card.size === archive.length && card.sha256 === sha(archive) && card.conversation === chat, 'the chat got a card with name, size and SHA-256', JSON.stringify(card || {}));
const copyPath = card ? path.join(chatFolder, card.file) : '';
ok(card && fs.readFileSync(copyPath).equals(archive), 'the copy in the chat folder is byte-identical');
ok(card && (fs.statSync(copyPath).mode & 0o777) === 0o600 && /^\d+-0-steward-src\.tar\.gz$/.test(card.file), 'the copy is 0600 and named <ms>-0-<name>', card?.file);
said = await offered.offerFile(chat, { path: 'out/steward-src.tar.gz', name: 'Steward 1.83 bron.tar.gz' });
card = cards().at(-1);
ok(/download card/.test(said) && card.name === 'Steward 1.83 bron.tar.gz' && /^\d+-0-[\w.-]+$/.test(card.file), 'a relative path resolves in the working folder; name sets the download name, the disk name stays safe', card.file);
write(path.join(extra, 'report.md'), '# Report\n');
ok(/download card/.test(await offered.offerFile(chat, { path: path.join(extra, 'report.md') })), 'a second configured root is allowed');
write(path.join(work, 'empty.txt'), '');
ok(/download card/.test(await offered.offerFile(chat, { path: path.join(work, 'empty.txt') })), 'an empty file is offered too');

// ---- refusals: nothing copied, no card ----
const refused = async (input, re, name) => {
  const before = filesIn().length, cardsBefore = cards().length;
  const r = await offered.offerFile(chat, input);
  ok(/^Not offered: /.test(r) && re.test(r) && filesIn().length === before && cards().length === cardsBefore, name, r);
};
write(path.join(outside, 'elsewhere.txt'), 'outside');
await refused({ path: path.join(outside, 'elsewhere.txt') }, /outside the folders/, 'a file outside the allowed folders is refused');
await refused({ path: path.join(work, '..', path.basename(outside), 'elsewhere.txt') }, /outside the folders|does not exist/, '.. out of the working folder is refused');
await refused({ path: '/etc/hostname' }, /outside the folders/, 'a system file is refused');
fs.symlinkSync(path.join(work, 'out', 'steward-src.tar.gz'), path.join(work, 'link-inside.tar.gz'));
await refused({ path: path.join(work, 'link-inside.tar.gz') }, /symlink/, 'a symlink is refused, even one pointing inside');
fs.symlinkSync(path.join(outside, 'elsewhere.txt'), path.join(work, 'link-out.txt'));
await refused({ path: path.join(work, 'link-out.txt') }, /symlink/, 'a symlink pointing outside is refused');
fs.symlinkSync(outside, path.join(work, 'dir-link'));
await refused({ path: path.join(work, 'dir-link', 'elsewhere.txt') }, /outside the folders/, 'a file reached through a symlinked folder that leads outside is refused (realpath)');
await refused({ path: path.join(work, 'out') }, /not a regular file/, 'a folder is refused');
await refused({ path: path.join(work, 'nope.bin') }, /does not exist/, 'a missing file is refused');
await refused({}, /path is required/, 'a call without path is refused');
await refused({ path: 'a\0b' }, /Invalid path/, 'a NUL byte in the path is refused');
write(path.join(work, 'big.bin'), Buffer.alloc(1024 * 1024 + 1));
await refused({ path: path.join(work, 'big.bin') }, /limit is 1\.0 MB/, 'a file over max_mb is refused');
for (const n of ['.env', 'id_ed25519', 'id_rsa.tar.gz', 'chats.db', 'site.kdbx', 'api-token.txt', 'server.pem', 'my-secret.conf', path.join('.ssh', 'config')]) {
  write(path.join(work, n), 'harmless');
  await refused({ path: path.join(work, n) }, /looks like a secret/, `a secret-looking name is refused: ${n}`);
}
write(path.join(work, 'notes.txt'), 'db host: x\npassword: Hunter2isNotGood\n');
await refused({ path: path.join(work, 'notes.txt') }, /looks like a secret/, 'a text file whose content holds a password is refused and its copy removed');
write(path.join(work, 'key.txt'), '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n'); // gitleaks:allow (made-up value)
await refused({ path: path.join(work, 'key.txt') }, /looks like a secret/, 'a private key under a harmless name is refused');
write(path.join(process.env.STEWARD_DATA, 'copy.txt'), 'x');
config.offer_file.roots.push(process.env.STEWARD_DATA);
await refused({ path: path.join(process.env.STEWARD_DATA, 'copy.txt') }, /data folder/, 'a file in Steward\'s data folder is refused even when a root includes it');
config.offer_file.roots.pop();
// #502: size and a NUL byte are no way around the content check.
const KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n';
config.offer_file.max_mb = 4;
const filler = 'just a line of text\n'.repeat(60_000); // 1.1 MB
write(path.join(work, 'big-first.txt'), KEY + filler);
await refused({ path: path.join(work, 'big-first.txt') }, /looks like a secret/, 'a text over 1 MB with a key at the start is refused');
write(path.join(work, 'big-last.txt'), `${filler}password: Hunter2isNotGood\n`);
await refused({ path: path.join(work, 'big-last.txt') }, /looks like a secret/, 'a text over 1 MB with a password at the end is refused');
write(path.join(work, 'border.txt'), `${'y'.repeat(1024 * 1024 - 13)}\npassword: Hunter2isNotGood\n${filler}`);
await refused({ path: path.join(work, 'border.txt') }, /looks like a secret/, 'a password on the border of two chunks is refused');
write(path.join(work, 'nul.txt'), `\0${KEY}`);
await refused({ path: path.join(work, 'nul.txt') }, /looks like a secret/, 'a text with a NUL byte is still checked');
write(path.join(work, 'utf16.txt'), Buffer.from(`\ufeffnotes\npassword: Hunter2isNotGood\n`, 'utf16le'));
await refused({ path: path.join(work, 'utf16.txt') }, /looks like a secret/, 'a UTF-16 text is checked');
config.offer_file.max_mb = 1;
write(path.join(work, 'plain.txt'), 'harmless\n');
ok(!/NOT checked/.test(await offered.offerFile(chat, { path: path.join(work, 'plain.txt') })), 'a checked text gets no warning');
write(path.join(work, 'src.tar.gz'), Buffer.concat([Buffer.from('1f8b0800', 'hex'), crypto.randomBytes(5000)]));
write(path.join(work, 'tool.bin'), crypto.randomBytes(5000));
ok(/NOT checked/.test(await offered.offerFile(chat, { path: path.join(work, 'src.tar.gz') })) && /NOT checked/.test(await offered.offerFile(chat, { path: path.join(work, 'tool.bin') })), 'an archive or binary file is offered with the remark that its content was not checked');
const unknownChat = await offered.offerFile('not-a-chat', { path: path.join(extra, 'report.md') });
ok(/^Not offered: Invalid chat/.test(unknownChat), 'an invalid chat id is refused', unknownChat);

// ---- export and removal with the chat ----
const x = agent.doExport(chat);
ok(x.text.includes('Offered file: steward-src.tar.gz') && x.text.includes(sha(archive)), 'the export lists the offered file with its SHA-256');

// ---- the route: owner only, safe headers, no symlinks out ----
const { app } = await chatApp();
const first = cards()[0];
const get = (who, url) => app.inject({ method: 'GET', url, headers: who ? { cookie: who.cookie } : {} });
const url = `/api/attachments/${chat}/${encodeURIComponent(first.file)}`;
const r = await get(alice, url);
ok(r.statusCode === 200 && r.rawPayload.equals(archive), 'the owner downloads the offered file', String(r.statusCode));
ok(/^attachment; filename="steward-src\.tar\.gz"; filename\*=UTF-8''steward-src\.tar\.gz$/.test(r.headers['content-disposition']), 'Content-Disposition: attachment with filename and filename*', r.headers['content-disposition']);
ok(r.headers['x-content-type-options'] === 'nosniff' && r.headers['content-type'] === 'application/octet-stream', 'nosniff and octet-stream on the download', `${r.headers['x-content-type-options']} ${r.headers['content-type']}`);
ok((await get(admin, url)).statusCode === 200, 'an admin may download it too');
ok((await get(bob, url)).statusCode === 404, 'another user gets 404 for the file of alice\'s chat');
ok((await get(null, url)).statusCode === 401, 'without a session: 401');
for (const bad of ['..%2F..%2Fetc%2Fpasswd', '%2E%2E', '..', `${encodeURIComponent('../' + first.file)}`]) {
  const s = (await get(alice, `/api/attachments/${chat}/${bad}`)).statusCode;
  ok(s === 404, `path traversal is not possible: ${bad}`, String(s));
}
write(path.join(outside, 'planted.txt'), 'should never be served');
fs.symlinkSync(path.join(outside, 'planted.txt'), path.join(chatFolder, '1-1-planted.txt'));
ok((await get(alice, `/api/attachments/${chat}/1-1-planted.txt`)).statusCode === 404, 'a symlink planted in the chat folder is not followed');
fs.symlinkSync(chatFolder, path.join(process.env.STEWARD_ATTACHMENTS, 'cccccccc-cccc-cccc-cccc-cccccccccccc'));
ok(att.open('cccccccc-cccc-cccc-cccc-cccccccccccc', first.file) === null, 'a chat folder that is a symlink to another chat folder is not followed');

// contentDisposition on hostile names: one header line, ASCII fallback without quotes, the full name in filename*.
const hostile = 'a"b\\c;d\r\nX-Injected: 1 ü€.txt';
const cd = att.contentDisposition('attachment', hostile);
ok(!/[\r\n]/.test(cd) && /^attachment; filename="[^"\\]*"; filename\*=UTF-8''[\w.%!~-]+$/.test(cd), 'a hostile name gives one header line with a clean fallback', cd);
ok(decodeURIComponent(cd.split("UTF-8''")[1]) === hostile.replace(/[\r\n]/g, ''), 'filename* carries the full name (UTF-8, percent-encoded)');
ok(att.contentDisposition('inline', 'x.png').startsWith('inline; ') && att.contentDisposition('weird', '').includes('filename="attachment"'), 'inline stays inline; an empty name gets a default');
ok(!/'|\(|\)|\*/.test(att.contentDisposition('attachment', "it's (a)*.txt").split("UTF-8''")[1]), "RFC 5987: ' ( ) * are percent-encoded in filename*");

// ---- the MCP server lists the tool and passes the call over the socket ----
const handle = await agent.startPermission({ socket: path.join(tmp, 'tool.sock') });
const mcp = (lines) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'permission-mcp.mjs')], { env: { ...process.env, STEWARD_CONVERSATION: chat, STEWARD_SOCKET: path.join(tmp, 'tool.sock') } });
  let buf = '';
  const timer = setTimeout(() => { p.kill(); resolve(null); }, 10_000);
  p.stdout.on('data', (d) => { buf += d; const m = buf.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((v) => v.id === 2); if (m) { clearTimeout(timer); p.kill(); resolve(m); } });
  p.stdin.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
});
const listed = await mcp([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }]);
const tool = listed?.result?.tools?.find((tl) => tl.name === 'offer_file');
ok(tool?.inputSchema.required.includes('path') && 'name' in tool.inputSchema.properties, 'permission-mcp lists offer_file(path, name?)');
const n = cards().length;
const called = await mcp([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'offer_file', arguments: { path: path.join(extra, 'report.md') } } }]);
ok(/download card/.test(called?.result?.content?.[0]?.text || '') && cards().length === n + 1, 'a tools/call of offer_file goes over the socket and adds a card', called?.result?.content?.[0]?.text);
handle?.close?.();

// ---- prompt and free tool ----
ok(/offer_file/.test(instructions()) && /Never copy files into Steward's data folder/.test(instructions()), 'the system prompt tells the agent to use offer_file instead of writing into the data folder');
ok(HARMLESS_TOOLS.has('mcp__steward__offer_file'), 'offer_file is a harmless tool for the Claude config check');
ok(/'mcp__steward__offer_file'/.test(fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'agent', 'approvals.js'), 'utf8')), 'offer_file is a free tool (no permission dialog)');
ok(/import '\.\/lib\/offered-files\.js'/.test(fs.readFileSync(path.join(import.meta.dirname, '..', 'server.js'), 'utf8')), 'server.js loads the module that registers the tool');

// ---- the client: in-window download, no _blank for attachment links ----
const pub = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'js', f), 'utf8');
ok(/attachmentLink\(a\)/.test(pub('chat-markdown.js')), 'Markdown links go through attachmentLink before getting target=_blank');
ok(/download\(/.test(pub('offered-file.js')) && !/_blank/.test(pub('offered-file.js')), 'the card downloads with fetch + Blob (api.js download), never in a new tab');

// clearConversation removes the offered copies with the chat.
agent.remove?.(chat);
att.clearConversation(chat);
ok(!fs.existsSync(chatFolder), 'the offered files are removed with the chat');

fs.rmSync(outside, { recursive: true, force: true });
fs.rmSync(src, { recursive: true, force: true });
done();
