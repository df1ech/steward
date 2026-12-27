// Chat export (Markdown): permission lines are left out by their stored details, older rows without details by the
// start of their text (English and the Dutch of older rows); ordinary system lines and the plan decision stay.
// Usage: node bin/test-export.mjs   (throwaway database)
import './fixtures/env.mjs';
import fs from 'node:fs';
import { tempData, counter } from './fixtures/harness.mjs';
const tmp = tempData('export');
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const { doExport } = await import('../lib/agent/history.js');

const id = agent.fresh('ask', 'sonnet', 'low', {});
const add = db.prepare("INSERT INTO messages (conversation, time, role, text, details) VALUES (?, ?, 'system', ?, ?)");
const line = (text, details = null) => add.run(id, Date.now(), text, details ? JSON.stringify(details) : null);
line('Allowed without asking (read-only): ls /tmp', { automatic: 'read' });
line('Allowed: rm /tmp/x', { permission: true, tool: 'Bash', machine: 'local' });
line('Denied: reboot', { permission: false, tool: 'Bash', machine: 'local' });
line('Allowed after rollback point: edit a file', { permission: true, tool: 'Edit' });
line('Denied automatically (unattended work plan): ssh x', { permission: false, tool: 'Bash', automatic: 'unattended' });
line('Plan approved: Claude is carrying it out.', { permission: true, tool: 'ExitPlanMode' });
line('Zonder vragen toegestaan (alleen lezen): cat /etc/hosts');
line('Toegestaan: ls');
line('Geweigerd: shutdown');
line('Toegestaan na terugval: een bestand');
line('Denied: an old English row without details');
line('Permission level: Strict; nothing is Allowed or Denied yet');
line('Per-machine rules set: Allowed: is not at the start here', { rules: {} });

const text = doExport(id).text;
for (const gone of ['ls /tmp', 'rm /tmp/x', 'reboot', 'edit a file', 'ssh x', 'cat /etc/hosts', 'Toegestaan: ls', 'shutdown', 'een bestand', 'old English row']) {
  ok(!text.includes(gone), `permission line left out: ${gone}`);
}
ok(text.includes('Plan approved: Claude is carrying it out.'), 'the plan decision (ExitPlanMode) stays');
ok(text.includes('nothing is Allowed or Denied yet'), 'an ordinary system line with "Allowed" in the middle stays');
ok(text.includes('Allowed: is not at the start here'), 'a line with details but no permission fields stays');

// The export is English (headers, time range, the private key marker) and push titles are plain strings.
db.prepare("INSERT INTO messages (conversation, time, role, text) VALUES (?, ?, 'user', ?)").run(id, Date.now(), 'my key:\n-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----');
db.prepare("INSERT INTO messages (conversation, time, role, text) VALUES (?, ?, 'assistant', ?)").run(id, Date.now(), 'noted');
const full = doExport(id).text;
ok(/^## You · /m.test(full) && /^## Claude · /m.test(full), 'export headers: ## You and ## Claude');
ok(/^_Steward · .+ to .+ · /m.test(full), 'export time range uses "to"', full.split('\n')[2]);
ok(full.includes('[private key omitted]') && !full.includes('abc'), 'a private key is replaced by [private key omitted]');
const DUTCH_EXPORT = /\b(Jij|tot|privésleutel|weggelaten)\b/;
ok(!DUTCH_EXPORT.test(full), 'no Dutch in the export', (DUTCH_EXPORT.exec(full) || [])[0]);
const { fullTitle, doneTitle } = await import('../lib/agent/turn-finish.js');
const titles = [fullTitle(true, 'C'), fullTitle(false, 'C'), doneTitle(false, 'C'), doneTitle(true, 'C')];
ok(titles.every((x) => typeof x === 'string' && !x.includes('[object')), 'push titles are plain strings', JSON.stringify(titles));
ok(JSON.stringify(titles) === JSON.stringify(['Context full: C', 'Handoff suggestion: C', 'Done: C', 'Scheduled task done: C']), 'push titles are English', JSON.stringify(titles));

fs.rmSync(tmp, { recursive: true, force: true });
done();
