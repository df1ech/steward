// "Report this": collects the state of Steward as text
// for an attachment in a new chat. Everything goes through mask() (same as file/memory) and the
// result is at most MAX_REPORT bytes. Steward sends nothing itself: the browser prepares it, the user sends it.
import { execPrivileged } from './privileged.js';
import { mask } from './file.js';
import { VERSION } from './version.js';
import * as agent from './agent.js';
import * as mcp from './mcp.js';
import { isAdmin } from './roles.js';
import { utcFileStamp } from './time.js';

export const MAX_REPORT = 48 * 1024;
// Masked before it is cut: a secret that was cut in half is no longer recognised.
export const short = (v, n) => {
  let s = typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
  s = mask(s ?? '').trimEnd();
  return s.length > n ? `${s.slice(0, n)}… (+${s.length - n})` : s;
};

// Last n error/warning lines of steward from the journal (pino JSON: level >= 40; otherwise by keyword).
export function journalErrors(n = 20, unit = 'steward') {
  return new Promise((ok) => {
    let kind;
    try {
      kind = execPrivileged('/usr/bin/journalctl', ['-u', unit, '-n', '3000', '--no-pager', '-o', 'cat'], { timeout: 4000, maxBuffer: 16 * 1024 * 1024 }, (error, off) => {
        if (error && !off) { ok([`(journal not readable: ${short(error.message, 200)})`]); return; }
        const rules = String(off || '').split('\n').filter((r) => {
          if (!r.trim()) return false;
          if (r.startsWith('{')) { try { return (JSON.parse(r).level || 0) >= 40; } catch { /* no JSON */ } }
          return /\b(error|fout|fail(ed|ure)?|exception|uncaught|segfault|EPIPE|ECONN\w*)\b/i.test(r);
        });
        ok(rules.slice(-n).map((r) => short(r, 600)));
      });
      kind.stdin?.on('error', () => {});
    } catch (e) { ok([`(journal not readable: ${short(e.message, 200)})`]); }
  });
}

function assignment(a) {
  if (!a) return '';
  if (a.tool === 'Bash' && a.input?.command) return a.input.command;
  return `${a.tool || '?'} ${short(a.input ?? {}, 2000)}`;
}

// browser = { ua, breedte, hoogte, dpr, taal, pagina } from the page; everything truncated.
// session: a non-admin only gets what is theirs (events and permissions of their own chats) and no journal lines,
// which hold the server log of every chat.
export async function state(id, browser = {}, { journal = journalErrors, session = null } = {}) {
  const admin = isAdmin(session);
  const see = admin ? null : (chat) => agent.ownedBy(chat, session?.user);
  const d = agent.reportData(id || null, see);
  const g = d.g;
  const r = [];
  r.push('# Report this — state of Steward', '');
  r.push(`Version: ${VERSION}`, `Time: ${new Date().toISOString()}`);
  if (g) {
    r.push(`Chat: ${g.id} — ${short(g.title || '(without title)', 200)}`);
    if (g.parent) r.push(`Sub-chat of: ${g.parent}${g.plan_name ? ` (work plan ${short(g.plan_name, 100)}, item ${g.plan_point ?? '?'})` : ''}`);
    r.push(`Status: ${d.status}${d.activity ? ` — ${short(d.activity, 300)}` : ''}`);
    r.push(`Level: ${g.level || '?'}`);
    r.push(`Model: choice ${g.model_choice || '(default)'}, last ${g.model || '?'}, effort ${g.effort || '(default)'}`);
    if (g.auto_model || g.auto_reason) r.push(`Auto: ${g.auto_model || '?'} ${g.auto_effort || ''} — ${short(g.auto_reason || '', 400)}`);
    r.push(`Context: ${g.context || 0} tokens, total ${g.tokens || 0}`);
    r.push(`Rules: ${short(d.rules, 1500)}`);
    r.push(`Switches: ${short(d.switches, 800)}`);
  } else r.push('Chat: (no chat open)');
  r.push(`Fixed rules: ${short(d.fixedRules, 800)}`);
  let servers = [];
  try { servers = mcp.overview(); } catch { /* no MCP config */ }
  r.push(`MCP: ${servers.length ? servers.map((s) => `${s.name} ${s.on ? 'on' : 'off'}`).join(', ') : '(none)'}`);
  r.push('', `## Queue (${d.queue.length})`);
  for (const q of d.queue.slice(0, 20)) r.push(`- ${short(q?.text ?? q, 300)}${q?.attachments?.length ? ` 📎${q.attachments.length}` : ''}`);
  r.push('', `## Open permission dialogs (${d.permissions.length})`);
  for (const a of d.permissions.slice(0, 5)) {
    r.push(`- Description: ${short(a?.caption || '', 500)}`, `  Target: ${short(a?.machine ?? '?', 200)}`, `  Command: ${short(assignment(a), 3000)}`);
  }
  r.push('', '## Browser');
  for (const [k, v] of Object.entries(browser || {}).slice(0, 10)) r.push(`- ${short(String(k), 30)}: ${short(String(v ?? ''), 300)}`);
  r.push('', `## Last ${d.events.length} events (SSE buffer)`);
  for (const e of d.events) r.push(`- ${e.id} ${e.kind} ${short(e.data, 400)}`);
  if (admin) {
    const errors = await journal(20);
    r.push('', `## Last ${errors.length} error lines from the journal`, ...errors.map((f) => `- ${f}`));
  }
  let text = mask(r.join('\n') + '\n');
  if (Buffer.byteLength(text) > MAX_REPORT) {
    const b = Buffer.from(text).subarray(0, MAX_REPORT - 64).toString('utf8').replace(/�+$/, '');
    text = `${b}\n… (truncated to ${MAX_REPORT / 1024} kB)\n`;
  }
  const stamp = utcFileStamp();
  return { name: `report-this-${stamp}.txt`, text };
}
