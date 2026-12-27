// Database schema of the chats: tables, columns and one-off data conversions, applied when the module loads.
import { db, event, migrateStoredNames } from '../db.js';
import { copyUntil } from '../transcript.js';
import { addColumn } from '../util.js';

db.exec(`
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, sdk_session TEXT, model TEXT,
  created INTEGER NOT NULL, updated INTEGER NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0, context INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  time INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, details TEXT);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation, id);
CREATE TABLE IF NOT EXISTS cost_log (time INTEGER NOT NULL, conversation TEXT, amount REAL NOT NULL);
CREATE INDEX IF NOT EXISTS cost_log_time ON cost_log(time);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
DROP TRIGGER IF EXISTS messages_au;
CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
`);

for (const definition of [
  "level TEXT NOT NULL DEFAULT 'ask'", // permission level: 'plan', 'ask' (ask for everything), 'read' (read-only free), 'all'
  'owner_user_id INTEGER', // web user who owns the chat; everybody still sees everything
  'via_key TEXT', // id of the API key that opened the chat (lib/api-hooks.js), else NULL
  "model_choice TEXT NOT NULL DEFAULT ''", "effort TEXT NOT NULL DEFAULT ''", // '' = default of Claude Code
  'auto_model TEXT', 'auto_effort TEXT', 'auto_reason TEXT', 'auto_candidate INTEGER', // the last automatic choice
  "rules TEXT NOT NULL DEFAULT '[]'", // per-machine rules (lib/agent/rules.js)
  'archived INTEGER NOT NULL DEFAULT 0', 'fixed INTEGER NOT NULL DEFAULT 0', 'context_info TEXT', 'todos TEXT', 'planning TEXT',
  'resume_at TEXT',
  'parent TEXT', 'plan_point INTEGER', "switches TEXT NOT NULL DEFAULT '{}'", 'plan_name TEXT', // subchats of a work plan
  'turn TEXT', // 'busy' or 'waiting' while a turn runs, so that a restart can see which chats were busy
  'context_peak INTEGER NOT NULL DEFAULT 0', // highest context of the chat; information for the user only
  'bg_tasks INTEGER NOT NULL DEFAULT 0', // running background tasks: the waiter of a calm restart reads it (#688)
]) addColumn(db, 'conversations', definition);
// The sidebar pages over (archived, updated); sub-chats are looked up by parent.
db.exec('CREATE INDEX IF NOT EXISTS conversations_archived_updated ON conversations(archived, updated); CREATE INDEX IF NOT EXISTS conversations_parent ON conversations(parent);');
migrateStoredNames(['messages', 'conversations']);
// Model and effort per answer of Claude (label under the answer); old messages keep NULL and get no label.
for (const definition of ['model TEXT', 'effort TEXT']) addColumn(db, 'messages', definition);

// Subchats and forks inherit the owner of their parent.
db.exec('CREATE TRIGGER IF NOT EXISTS conversation_owner AFTER INSERT ON conversations WHEN NEW.parent IS NOT NULL AND NEW.owner_user_id IS NULL BEGIN UPDATE conversations SET owner_user_id = (SELECT owner_user_id FROM conversations WHERE id = NEW.parent) WHERE id = NEW.id; END');

// Chats that still carry a resume point (resume_at, from the SDK era) get a shortened copy of their transcript;
// after that everything works with plain --resume.
const convert = db.prepare('SELECT id, sdk_session, resume_at FROM conversations WHERE resume_at IS NOT NULL').all();
(async () => {
  for (const g of convert) {
    let session = null;
    try { session = g.sdk_session ? await copyUntil(g.sdk_session, g.resume_at) : null; } catch (e) { event('error', `Chat ${g.id}: resume point not converted: ${e.message}`); session = g.sdk_session; }
    db.prepare('UPDATE conversations SET sdk_session = ?, resume_at = NULL WHERE id = ?').run(session, g.id);
  }
})();
