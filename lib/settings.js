// Settings (read, validated change, MFA switch) and the search across all conversations.
import fs from 'node:fs';
import path from 'node:path';
import { db, setting, setSetting, event } from './db.js';
import { required, verifyPassword } from './auth.js';
import { adminOnly, isAdmin } from './roles.js';
import { pure } from './network.js';
import { clearSessions } from './users.js';
import { emit, setFixedRules, setLevel } from './agent.js';
import { fixedRules } from './agent/rules.js';
import { LOCAL_MODELS } from './local.js';
import { config } from './config.js';
import { MODEL_TIERS } from './auto.js';
import { searchInChat } from './search-chat.js';
import { SELECTABLE, catalogForBrowser } from './model-catalog.js';

// What the page may see and change, with the allowed limits.
const NUMBER = {
  session_hours_lan: [1, 168],
  session_hours_wg: [0.25, 168],
  compact_threshold: [40000, 180000],
};
/** @type {Record<string, (string | number)[]>} */
const CHOICE = { default_level: ['ask', 'read'], default_model: ['auto', '', ...SELECTABLE], language: ['nl', 'en'], passkey_per_window: ['computer', 'everywhere', 'off'], notifications: ['off', 'absent', 'always'], local_model: Object.keys(LOCAL_MODELS),
  archive_sub_after_days: [0, 1, 2, 3, 7, 14, 30], archive_after_days: [0, 3, 7, 14, 30, 60, 90] }; // days, 0 = never

// On/off, admin only: what a chat or a work plan may do without anybody being asked. Off on a new installation (lib/db.js).
const SWITCH = ['everything_free', 'unattended_plans'];

// Names the pages need for their text (no addresses): this instance, its targets and the health report template
// (prompts.instructions_dir/health-report.md, the assignment of the template "Weekly health report").
function siteInfo() {
  let healthReport = '';
  try { healthReport = fs.readFileSync(path.join(config.prompts.instructions_dir, 'health-report.md'), 'utf8').trim(); } catch { /* generic template */ }
  return {
    host: config.auth.rp_id, selfName: config.self.name, selfCt: config.self.ct_id, backupTarget: config.backup.target_name || '',
    localTarget: config.local_llm.target_name || '', playground: config.playground.target_name || '', memory: config.memory.target_name || '', locale: config.ui.locale,
    targets: Object.values(config.target).map((t) => t.name), healthReport, models: catalogForBrowser(), autoTiers: MODEL_TIERS,
    limits: { attachments: config.limits.max_attachments, attachmentMb: config.limits.max_attachment_mb, messageMb: config.limits.max_message_mb, checkpointDays: config.retention.checkpoint_days },
    localModels: Object.fromEntries(Object.entries(config.local_llm.model).map(([id, m]) => [id, m.label])),
  };
}
export function publicSettings() {
  const r = { mfa_on: setting('mfa_on'), fixed_rules: fixedRules(), site: siteInfo(), time_zone: config.ui.time_zone };
  for (const k of [...Object.keys(NUMBER), ...Object.keys(CHOICE), ...SWITCH]) r[k] = setting(k);
  return r;
}

// The valid part of a settings body as { key: value }; throws an Error with the reason for the first invalid value.
function validated(b) {
  const fresh = {};
  for (const [k, [min, max]] of Object.entries(NUMBER)) {
    if (b[k] === undefined) continue;
    const v = Number(b[k]);
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${k}: choose a value between ${min} and ${max}.`);
    fresh[k] = k.startsWith('session') ? Math.round(v * 100) / 100 : Math.round(v);
  }
  for (const [k, allowed] of Object.entries(CHOICE)) {
    if (b[k] === undefined) continue;
    if (!allowed.includes(b[k])) throw new Error(`${k}: unknown choice.`);
    fresh[k] = b[k];
  }
  for (const k of SWITCH) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== 'boolean') throw new Error(`${k}: unknown choice.`);
    fresh[k] = b[k];
  }
  // Fixed rules can only be removed here; they are added via the permission dialog (with the machine).
  if (b.fixed_rules !== undefined) {
    const now = fixedRules();
    if (!Array.isArray(b.fixed_rules) || b.fixed_rules.some((m) => !now.includes(m))) throw new Error('Fixed rules can only be removed here.');
    fresh.fixed_rules = b.fixed_rules;
  }
  return fresh;
}

// Message roles per value of the 'who' filter (me = the user; the values are stored and sent by the page).
const SEARCH_ROLES = { me: ['user'], assistant: ['assistant', 'subagent'] };

// Convert search terms safely into an FTS5 query: every word as a phrase with prefix (also IP addresses and paths).
function ftsQuestion(q) {
  const words = String(q || '').normalize('NFKC').match(/[\p{L}\p{N}_./:-]+/gu) || [];
  return words.filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, 8).map((w) => `"${w}"*`).join(' ');
}

// Everything free is turned off: no chat keeps it. Reading free is the level below it; the rules of a chat stay.
function lowerFreeChats(by) {
  for (const { id } of db.prepare("SELECT id FROM conversations WHERE level = 'all' ORDER BY parent IS NOT NULL").all()) setLevel(id, 'read', { by });
}

export function routes(app) {
  const admin = adminOnly(required);
  app.get('/api/settings', async (req, reply) => {
    const s = required(req, reply);
    return s ? { ...publicSettings(), ...(isAdmin(s) ? {} : { fixed_rules: [] }), role: s.role } : reply; // role: whose language counts (public/js/language.js)
  });

  app.patch('/api/settings', async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    let fresh;
    try { fresh = validated(req.body || {}); } catch (e) { return reply.code(400).send({ error: e.message }); }
    const changed = Object.keys(fresh).filter((k) => JSON.stringify(fresh[k]) !== JSON.stringify(setting(k)));
    for (const k of changed) (k === 'fixed_rules' ? setFixedRules : (v) => setSetting(k, v))(fresh[k]);
    if (changed.includes('everything_free') && !fresh.everything_free) lowerFreeChats(s.name);
    if (changed.length) {
      event('settings', `${s.name} changed: ${changed.map((k) => (k === 'fixed_rules' ? `${k}=${JSON.stringify(fresh[k])}` : `${k}=${fresh[k]}`)).join(', ')}`, { ip: s.ip });
      emit('settings', publicSettings());
    }
    return { ok: true, changed, settings: publicSettings() };
  });

  // MFA on/off: turning it off asks for the password again; turning it on is only possible with at least one passkey.
  app.post('/api/settings/mfa', async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    const on = req.body?.on === true;
    if (on === setting('mfa_on')) return { ok: true, signedOut: false };
    if (!on) {
      const g = db.prepare('SELECT id, password FROM users WHERE id = ?').get(s.user);
      const verdict = await verifyPassword(pure(req.socket.remoteAddress), String(req.body?.password || ''), g);
      if (verdict !== 'ok' && verdict !== 'wrong') return reply.code(429).send({ error: verdict });
      if (verdict === 'wrong') {
        event('security', `Turning MFA off denied for ${s.name}: wrong password`, { ip: s.ip });
        return reply.code(403).send({ error: 'The password is wrong. MFA stays on.' });
      }
    } else if (!db.prepare('SELECT COUNT(*) n FROM passkeys WHERE user = ?').get(s.user).n) {
      return reply.code(400).send({ error: 'Enrol a passkey first, otherwise you can no longer log in.' });
    }
    setSetting('mfa_on', on);
    // On: everyone logs in again with a passkey. A session made while MFA was off is a full one, so the mfa column cannot
    // tell who never showed a passkey (#358). Off: the half-open sessions go, otherwise they would become full.
    if (on) clearSessions(db);
    else db.prepare('DELETE FROM sessions WHERE mfa = 0 AND token_hash <> ?').run(s.token_hash);
    event('security', `${s.name} turned MFA ${on ? 'ON' : 'OFF'}`, { ip: s.ip });
    emit('settings', publicSettings());
    return { ok: true, signedOut: on };
  });

  app.get('/api/search', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    const q = String(req.query.q || '').trim().slice(0, 200);
    const question = ftsQuestion(q);
    if (Object.hasOwn(req.query, 'conversation')) return searchInChat(req, reply, s, q.length < 2 ? '' : question);
    if (!question || q.length < 2) return { conversations: [], messages: [] };
    // Filters: who (everything, you, Claude), period in days (0 = always), include archive or not.
    const roles = Object.hasOwn(SEARCH_ROLES, req.query.who ?? '') ? SEARCH_ROLES[req.query.who] : null;
    const days = Math.max(0, Math.min(3650, Number(req.query.days) || 0));
    const since = days ? Date.now() - days * 86400000 : 0;
    const archive = req.query.archive !== '0';
    const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    // A user searches only their own chats and the sub-chats below them (the rule of agent.ownedBy()). The filter
    // sits in the SQL before the LIMIT, so hits in other people's chats cannot push the user's own hits off the page.
    const own = isAdmin(s) ? null : s.user;
    const mine = own === null ? '' : `WITH RECURSIVE mine(id) AS (SELECT id FROM conversations WHERE owner_user_id = ?
      UNION SELECT c.id FROM conversations c JOIN mine ON c.parent = mine.id) `;
    const onlyMine = (column) => (own === null ? '' : `AND ${column} IN (SELECT id FROM mine)`);
    const ownArg = own === null ? [] : [own];
    const conversations = db.prepare(`${mine}SELECT id, title, updated, archived FROM conversations WHERE title LIKE ? ESCAPE '\\' AND updated >= ? ${archive ? '' : 'AND archived = 0'} ${onlyMine('id')} ORDER BY updated DESC LIMIT 20`).all(...ownArg, like, since);
    let messages = [];
    try {
      messages = db.prepare(`${mine}
        SELECT b.id, b.conversation, b.role, b.time, g.title, g.archived, snippet(messages_fts, 0, char(1), char(2), '…', 14) AS fragment
        FROM messages_fts JOIN messages b ON b.id = messages_fts.rowid JOIN conversations g ON g.id = b.conversation
        WHERE messages_fts MATCH ? AND b.role NOT IN ('result', 'thinking') AND b.time >= ?
          ${roles ? `AND b.role IN (${roles.map(() => '?').join(', ')})` : ''} ${archive ? '' : 'AND g.archived = 0'} ${onlyMine('g.id')}
        ORDER BY messages_fts.rowid DESC LIMIT 80`).all(...ownArg, question, since, ...(roles || []));
    } catch (e) { return reply.code(400).send({ error: `Search query not understood: ${e.message}` }); }
    return { conversations: roles ? [] : conversations, messages };
  });
}
