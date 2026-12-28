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
  ['Check which address the server uses. Read-only', 'haiku'],
  ['Check who the author of the module is; change nothing', 'haiku'],
  ['Zoek in de logs; toon nooit geheimen. Alleen lezen.', 'haiku'],
  ['Grep the logs. Never show, log or store secrets (read-only)', 'haiku'],
  ['Check the password handling', 'opus'],
  ['Check the login page', 'opus'],
  ['Check the authorization of the route', 'opus'],
  ['Zoek gelekte geheimen in de repo', 'opus'],
  ['The previous Sonnet attempt failed, check again', 'opus'],
]) { const k = choose(text); ok(family(k.model) === want, `"${text}" → ${want}`, `${k.model} (${k.why})`); }

// #680: Haiku only when the item says that nothing changes; without that a verb the list does not know costs the work.
for (const text of ['Zoek de oude snapshots en gooi ze weg', 'Controleer de timer en schakel hem uit', 'Lees X en stop de container', 'Check the logs and disable the timer',
  'Check the list and prune what is old', 'Zoek de regel en draai hem om', 'Vergelijk de twee mappen en trek ze gelijk', 'Check the header bar and center it', 'Lees de statusscripts en verzin er drie bij',
  'Check which address the server uses', 'Controleer of de schijf read-only is en koppel hem af', 'Check why the mount is read-only, then remount it',
  'Alleen lezen. Statusscripts maken', 'Read-only: check the list and delete old entries', 'Zoek de oude snapshots en gooi ze weg; niets wijzigen aan de rest',
  'Check the logs\n  Machines: nas (read), Proxmox-host', 'Check the logs\n  Machines: nas', 'Check the logs\n  Machines:']) {
  const k = choose(text); ok(family(k.model) === 'sonnet', `#680 never Haiku: "${text.replace('\n', ' / ')}"`, `${k.model} (${k.why})`);
}
for (const text of ['Controleer de logs, niets wijzigen', 'Lees de config. Wijzig niets.', 'Check the logs, change nothing', 'Read-only: check the two lists', 'Vergelijk de lijsten (alleen lezen)', 'Bekijk de timers zonder iets te wijzigen',
  "Check the timers and don't change anything", 'Check the logs\n  Machines: nas (read)', 'Controleer de logs\n  Machines: nas (lezen), Proxmox-host (read)']) {
  const k = choose(text); ok(family(k.model) === 'haiku' && k.effort === 'low', `#680 still Haiku: "${text.replace('\n', ' / ')}"`, `${k.model} (${k.why})`);
}
ok(family(choose('Controleer de logs, niets wijzigen', 'medium').model) === 'sonnet' && choose('Check the logs', 'small').effort === 'low', '#680 the load line still counts');

const forced = choose('Zoek iets\n  Effort: max (approved) - deep');
ok(family(forced.model) === 'opus' && forced.effort === 'max' && forced.forced, 'max alone still means Opus', JSON.stringify(forced));
ok(choose('x\nModel: haiku max (approved)').effort === 'max', 'a lighter model can be named with max');
ok(withoutOpus({ model: 'claude-opus-5-6', effort: 'xhigh', why: 'x' }).effort === 'xhigh', 'week ahead: Sonnet keeps xhigh');

const chain = new Map([['a', { replacedBy: 'b' }], ['b', { replacedBy: 'c' }], ['c', {}]]);
ok(followReplaced(chain, 'a') === 'c' && followReplaced(chain, 'c') === 'c' && followReplaced(chain, 'x') === 'x', 'a chain of three models is followed to the end');
ok(['a', 'b'].includes(followReplaced(new Map([['a', { replacedBy: 'b' }], ['b', { replacedBy: 'a' }]]), 'a')), 'a loop ends at one of its models');
ok(Object.values(RENAMED).every((v) => currentId(v) === v), 'RENAMED points at current models only');

const db = new Database(':memory:');
db.exec("CREATE TABLE workplan_runs (parent TEXT PRIMARY KEY, name TEXT, file TEXT, status TEXT, open TEXT, results TEXT DEFAULT '[]', extra TEXT DEFAULT '{}')");
db.prepare('INSERT INTO workplan_runs (parent, status, open, extra) VALUES (?, ?, ?, ?)').run('p', 'running',
  JSON.stringify([{ number: 1, force: { model: 'claude-opus-5-5', effort: 'high' } }, { number: 2 }]), JSON.stringify({ retry: { 1: { model: 'claude-sonnet-5-5', effort: 'medium' } } }));
migrateNames(db, ['workplan_runs']);
const row = db.prepare('SELECT open, extra FROM workplan_runs').get();
ok(JSON.parse(row.open)[0].force.model === 'claude-opus-5-6', 'a run keeps its forced choice on the successor', row.open);
ok(JSON.parse(row.extra).retry[1].model === 'claude-sonnet-5-6', 'and so does a planned retry', row.extra);


// #781: every way into a new sub-chat takes the successor of a model that was replaced; the results of the run keep the old id.
{
  const agent = await import('../lib/agent.js');
  const { newSub, modelOf } = await import('../lib/agent/subchats.js');
  const { switchesOf } = await import('../lib/agent/switches.js');
  const { createRetry } = await import('../lib/workplan/retry.js');
  const parent = agent.fresh('read');
  for (const [old, now] of Object.entries(RENAMED)) {
    const id = newSub(parent, 1, 'retry', null, { choice: { model: old, effort: 'high', why: 'retry', forced: true } });
    const c = switchesOf(id).workplanChoice;
    ok(modelOf(id) === now && c.effort === 'high' && c.forced === true && c.why === 'retry', `#781 a sub-chat asked for ${old} runs on ${now}`, JSON.stringify(c));
  }
  const run = { name: 'none', parent, retryFailedAtEnd: true, startedPoints: [1], results: [{ number: 1, source: 'claude-opus-5-5', floor: { effort: 'high' }, text: '' }] };
  const { retryAtEnd, retryOptions } = createRetry({ report() {}, keepRun() {}, distribute() {}, skippedNumbers: () => [] });
  ok(retryAtEnd(run, [1]), '#781 the item starts again at the end');
  const sub = newSub(parent, 1, 'retry', null, { choice: retryOptions(run, { number: 1 }).choice });
  ok(modelOf(sub) === currentId('claude-opus-5-5') && currentId('claude-opus-5-5') !== 'claude-opus-5-5' && run.results[0].source === 'claude-opus-5-5', '#781 a retry at the end after a model change', modelOf(sub));
  ok(modelOf(newSub(parent, 2, 'x', null, { choice: { model: 'claude-sonnet-5-6', effort: 'low' } })) === 'claude-sonnet-5-6', '#781 a current model stays');
}

process.exit(failed ? 1 : 0);
