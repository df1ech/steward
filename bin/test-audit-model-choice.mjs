// Audit 16 group 5: signal words (#379), forced effort without a model (#527), model chains and work plan runs (#524).
import './fixtures/env.mjs';
import Database from 'better-sqlite3';

const { pointChoice, withoutOpus } = await import('../lib/auto.js');
const { followReplaced, currentId, RENAMED } = await import('../lib/model-catalog.js');
const { migrateNames } = await import('../lib/migrations.js');

let failed = 0;
const ok = (cond, what, info = '') => { if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${cond || !info ? '' : ` — ${info}`}`); };
const family = (m) => /haiku|sonnet|opus|fable/.exec(m)?.[0];
const choose = (text, kind = null) => pointChoice({ text, kind });

for (const [text, want] of [
  ['Check the nginx config and change the timeout to 30s', 'sonnet'],
  ['Check the list and delete old entries', 'sonnet'],
  ['Check the page and update the title', 'sonnet'],
  ['Zoek de oude bestanden en opschonen', 'sonnet'],
  ['Lees lib/doel.js, leeslijst aanscherpen', 'sonnet'],
  ['Opruimen van de oude, hangende stand (check eerst)', 'sonnet'],
  ['Tests en uitgave opschonen, controleer', 'sonnet'],
  ['Check which address the server uses', 'haiku'],
  ['Check who the author of the module is', 'haiku'],
  ['Zoek in de logs; toon nooit geheimen', 'haiku'],
  ['Grep the logs. Never show, log or store secrets', 'haiku'],
  ['Check the password handling', 'opus'],
  ['Check the login page', 'opus'],
  ['Check the authorization of the route', 'opus'],
  ['Zoek gelekte geheimen in de repo', 'opus'],
  ['The previous Sonnet attempt failed, check again', 'opus'],
]) { const k = choose(text); ok(family(k.model) === want, `"${text}" → ${want}`, `${k.model} (${k.why})`); }

const forced = choose('Zoek iets\n  Effort: max - deep');
ok(family(forced.model) === 'opus' && forced.effort === 'max' && forced.forced, 'max alone still means Opus', JSON.stringify(forced));
ok(choose('x\nModel: haiku max').effort === 'max', 'a lighter model can be named with max');
ok(withoutOpus({ model: 'claude-opus-5-6', effort: 'xhigh', why: 'x' }).effort === 'xhigh', 'week ahead: Sonnet keeps xhigh');

const chain = new Map([['a', { replacedBy: 'b' }], ['b', { replacedBy: 'c' }], ['c', {}]]);
ok(followReplaced(chain, 'a') === 'c' && followReplaced(chain, 'c') === 'c' && followReplaced(chain, 'x') === 'x', 'a chain of three models is followed to the end');
ok(followReplaced(new Map([['a', { replacedBy: 'b' }], ['b', { replacedBy: 'a' }]]), 'a') !== undefined, 'a loop ends');
ok(Object.values(RENAMED).every((v) => currentId(v) === v), 'RENAMED points at current models only');

const db = new Database(':memory:');
db.exec("CREATE TABLE workplan_runs (parent TEXT PRIMARY KEY, name TEXT, file TEXT, status TEXT, open TEXT, results TEXT DEFAULT '[]', extra TEXT DEFAULT '{}')");
db.prepare('INSERT INTO workplan_runs (parent, status, open, extra) VALUES (?, ?, ?, ?)').run('p', 'running',
  JSON.stringify([{ number: 1, force: { model: 'claude-opus-5-5', effort: 'high' } }, { number: 2 }]), JSON.stringify({ retry: { 1: { model: 'claude-sonnet-5-5', effort: 'medium' } } }));
migrateNames(db, ['workplan_runs']);
const row = db.prepare('SELECT open, extra FROM workplan_runs').get();
ok(JSON.parse(row.open)[0].force.model === 'claude-opus-5-6', 'a run keeps its forced choice on the successor', row.open);
ok(JSON.parse(row.extra).retry[1].model === 'claude-sonnet-5-6', 'and so does a planned retry', row.extra);

process.exit(failed ? 1 : 0);
