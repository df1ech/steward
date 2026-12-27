#!/usr/bin/env node
// Browser test of the Claude configuration page (/claude-config.html) at desktop and phone width: the MCP list, the
// preview with the full command, the second confirmation with that command and the confirmation code sent along,
// the editor that shows why a skill cannot be saved, CLAUDE.md order, the hooks flags, and no horizontal overflow.
// requires: playwright
// Needs playwright + a Chromium (skipped with exit 77 if not installed). Uses a stub API, no running Steward needed.
import './fixtures/env.mjs';
import { loadChromium, reporter, staticResponse } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, finish } = reporter();
const now = Date.now();
const COMMAND = "API_KEY=*** 'npx' '-y' 'some-mcp'";
const answers = {
  '/api/me': { role: 'admin', name: 'admin' },
  '/api/settings': { language: 'en', site: { targets: [] } },
  '/api/claude-config': { mcpFile: '/home/u/.claude.json', stewardLoads: false, servers: [{ name: 'alpha', kind: 'stdio', where: 'alpha-server', on: true }] },
  '/api/claude-config/mcp/preview': { name: 'fresh', type: 'stdio', command: COMMAND, confirm: 'c0ffee', exists: false },
  '/api/claude-config/mcp': { name: 'fresh', command: COMMAND, servers: [] },
  '/api/mcp/fresh/test': { ok: true, tools: 3 },
  '/api/claude-config/files/command': { kind: 'command', entries: [] },
  '/api/claude-config/files/skill': { kind: 'skill', entries: [{ name: 'risky', size: 10, changed: now, readOnly: false }] },
  '/api/claude-config/files/agent': { kind: 'agent', entries: [{ name: 'gone', size: 0, changed: now, readOnly: false, deleted: true }] },
  '/api/claude-config/files/agent/gone': { kind: 'agent', name: 'gone', text: '', version: null, exists: false, refusals: [], versions: [{ id: '2026-01-01T00-00-00-000Z.0123456789ab', time: now }] },
  '/api/claude-config/files/skill/risky': { kind: 'skill', name: 'risky', text: '---\nallowed-tools: Bash\n---\n', version: 'v1', refusals: ["The frontmatter key 'allowed-tools' is not allowed here."], versions: [] },
  '/api/claude-config/claude-md': { stewardLoads: false, truncated: true, files: [
    { path: '/home/u/.claude/CLAUDE.md', scope: 'user', order: 1, exists: true, size: 3, changed: now, editable: true, reason: '' },
    { path: '/home/u/CLAUDE.md', scope: 'project', order: 2, exists: false, size: 0, changed: null, editable: true, reason: '' }] },
  '/api/claude-config/hooks': { stewardLoads: false, sources: [
    { file: '/home/u/.claude/settings.json', scope: 'user', steward: false, exists: true, findings: [], hooks: [{ event: 'PreToolUse', matcher: '*', type: 'command', command: 'check', timeout: 120, flags: ['can-approve', 'all-tools', 'slow'] }] },
    { file: '/x/settings-hook.json', scope: 'steward', steward: true, exists: true, findings: [], hooks: [{ event: 'PreToolUse', matcher: '*', type: 'command', command: 'printf ask', timeout: 10, flags: ['can-approve', 'all-tools'] }] }] },
};

const browser = await chromium.launch();
for (const [label, viewport] of [['desktop', { width: 1000, height: 760 }], ['phone', { width: 360, height: 740 }]]) {
  const ctx = await browser.newContext({ viewport });
  const sent = [];
  await ctx.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (u.pathname === '/api/stream') return r.abort();
    if (u.pathname.startsWith('/api/')) {
      sent.push({ method: r.request().method(), path: u.pathname, body: r.request().postData() });
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answers[u.pathname] ?? {}) });
    }
    return r.fulfill(staticResponse(u.pathname) || { status: 200, contentType: 'text/plain', body: '' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
  await page.goto('http://stub.test/claude-config.html');
  await page.waitForSelector('#cc-mcp-list li', { timeout: 5000 }).catch(() => {});
  ok((await page.textContent('#cc-mcp-list')).includes('alpha'), `${label}: the MCP server list is shown`);
  ok((await page.textContent('#cc-loads')).includes('terminal'), `${label}: the page says Steward chats do not load the user files`);

  await page.fill('#cc-mcp-name', 'fresh');
  await page.fill('#cc-mcp-json', JSON.stringify({ command: 'npx', args: ['-y', 'some-mcp'], env: { API_KEY: 'x' } }));
  await page.click('#cc-mcp-check');
  await page.waitForSelector('#cc-mcp-preview-list code', { timeout: 3000 }).catch(() => {});
  ok((await page.textContent('#cc-mcp-preview-list code').catch(() => '')) === COMMAND, `${label}: the preview shows the full command`);
  await page.click('#cc-mcp-preview-list button');
  await page.waitForTimeout(300);
  const add = sent.find((x) => x.method === 'POST' && x.path === '/api/claude-config/mcp');
  ok(dialogs.some((d) => d.includes(COMMAND)), `${label}: the second confirmation repeats the command`, dialogs.join(' | '));
  ok(add && JSON.parse(add.body).confirm === 'c0ffee', `${label}: the add sends the confirmation code of the preview`);
  ok(sent.some((x) => x.path === '/api/mcp/fresh/test'), `${label}: the new server is tested after adding`);

  await page.click('#cc-tab-files');
  await page.selectOption('#cc-kind', 'skill');
  await page.waitForSelector('#cc-file-list button', { timeout: 3000 }).catch(() => {});
  await page.click('#cc-file-list button');
  await page.waitForTimeout(300);
  ok((await page.textContent('#cc-edit-info')).includes('allowed-tools'), `${label}: the editor says why the skill cannot be saved`);
  ok(await page.isVisible('#cc-edit-text'), `${label}: the editor is shown`);

  await page.click('#cc-edit-close');

  // #199: a masked (read-only) file must not make the next "New" editor read-only.
  const skillKey = Object.keys(answers).find((k) => k.startsWith('/api/claude-config/files/skill/'));
  const savedAnswer = skillKey && answers[skillKey];
  if (skillKey) {
    answers[skillKey] = { ...savedAnswer, masked: true };
    await page.click('#cc-file-list button');
    await page.waitForTimeout(300);
    ok(await page.$eval('#cc-edit-text', (e) => e.readOnly), `${label}: a masked file is read-only`);
    await page.click('#cc-edit-close');
    answers[skillKey] = savedAnswer;
  }
  await page.click('#cc-new');
  await page.waitForTimeout(200);
  ok(await page.$eval('#cc-edit-text', (e) => !e.readOnly && !e.disabled) && await page.$eval('#cc-edit-save', (e) => !e.disabled), `${label}: New after a masked file is writable`);
  await page.click('#cc-edit-close');
  // A deleted entry stays in the list and can be put back.
  await page.selectOption('#cc-kind', 'agent');
  await page.waitForSelector('#cc-file-list button:has-text("gone")', { timeout: 3000 }).catch(() => {});
  ok((await page.textContent('#cc-file-list')).includes('deleted'), `${label}: a deleted agent is listed as deleted`);
  await page.click('#cc-file-list button');
  await page.waitForTimeout(300);
  ok(await page.isVisible('#cc-edit-restore') && !await page.isVisible('#cc-edit-remove') && (await page.textContent('#cc-edit-info')).includes('put it back'), `${label}: it offers its versions and no Delete button`);
  await page.click('#cc-edit-restore');
  await page.waitForTimeout(300);
  const back = sent.find((x) => x.path === '/api/claude-config/files/agent/gone/restore');
  ok(back && JSON.parse(back.body).version === null, `${label}: restoring sends that the entry does not exist now`, back?.body);
  await page.click('#cc-edit-close');
  await page.click('#cc-tab-md');
  await page.waitForSelector('#cc-md-list li', { timeout: 3000 }).catch(() => {});
  const md = await page.textContent('#cc-md-list');
  ok(md.indexOf('/home/u/.claude/CLAUDE.md') < md.indexOf('/home/u/CLAUDE.md') && md.includes('#1'), `${label}: CLAUDE.md files in load order`);
  ok(md.includes('not every subfolder was searched'), `${label}: a cut-off search is said`);

  await page.click('#cc-tab-hooks');
  await page.waitForSelector('#cc-hooks-list .cc-flag', { timeout: 3000 }).catch(() => {});
  const hooksText = await page.textContent('#cc-hooks-list');
  ok(hooksText.includes('can approve a tool call') && hooksText.includes('not loaded in Steward chats'), `${label}: hooks are flagged and marked as terminal only`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(overflow <= 1, `${label}: no horizontal overflow`, `${overflow}px`);
  ok(errors.length === 0, `${label}: no script errors`, errors.join(' | '));
  await ctx.close();
}
await browser.close();
finish();
