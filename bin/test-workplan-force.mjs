// Model and effort forced per work plan item (#307): the "Model:"/"Effort:" item lines (valid, invalid, family → newest
// id), precedence over the auto choice, no lowering by withoutOpus / lastChoice / escalation, the start popup choice and
// the subchat that is really created (system line, limit note), on a temporary database.
// Usage: node bin/test-workplan-force.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workplan-force-'));
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const { fill } = await import('../lib/text.js');
const F = await import('../lib/workplan/force.js');
const { EFFORTS } = await import('../public/js/shared-values.js');
const auto = await import('../lib/auto.js');
const { parsePlan, lintPlan } = await import('../lib/workplan/plan.js');
const { currentOf } = await import('../lib/model-catalog.js');
const OPUS = currentOf('opus'), SONNET = currentOf('sonnet'), FABLE = currentOf('fable'), HAIKU = currentOf('haiku');
const j = (x) => JSON.stringify(x);

// 1. parser
const r1 = F.readForce(['Model: fable xhigh (approved) - security audit']);
ok(r1.force?.model === FABLE && r1.force.effort === 'xhigh' && r1.force.why === 'security audit' && !r1.warnings.length, 'Model: fable xhigh (approved) - reason', j(r1));
ok(F.readForce(['Model: Opus high (approved)']).force?.model === OPUS, 'family is case-insensitive and resolves to the newest id');
ok(F.readForce(['Model: claude-sonnet-5-5 (approved)']).force?.model === SONNET, 'an old id resolves to its successor');
ok(F.readForce(['Model: claude-opus-5-6-20270101 (approved)']).force?.model === OPUS, 'an id with a date suffix resolves to the catalog id');
ok(F.readForce(['Model: haiku (approved)']).force?.effort === '', 'Model without effort: effort auto');
ok(F.readForce(['Model: opus (approved) — long reason with - dash']).force?.why === 'long reason with - dash', 'reason after the first lone dash, dashes inside kept');
for (const e of EFFORTS) ok(F.readForce([`Effort: ${e} (approved)`]).force?.effort === e && F.readForce([`Effort: ${e} (approved)`]).force.model === '', `Effort: ${e} alone (auto model)`);
ok(F.readForce(['Effort: xhigh (approved) - deep']).force?.why === 'deep', 'Effort with reason (the old xhigh form)');
const bad1 = F.readForce(['Model: gpt5 high (approved)']);
ok(bad1.force === null && /unknown model "gpt5"/.test(fill(bad1.warnings[0])) && /stays on auto/.test(fill(bad1.warnings[0])), 'invalid model: no force, warning', j(bad1));
ok(/unknown effort "hihg"/.test(fill(F.readForce(['Model: opus hihg (approved)']).warnings[0])), 'invalid effort in the Model line: warning');
ok(F.readForce(['Effort: ultra (approved)']).force === null && F.readForce(['Effort: ultra (approved)']).warnings.length === 1, 'invalid Effort line: warning');
ok(F.readForce(['Model: opus high (approved) extra words']).warnings.length === 1, 'too many words: warning');
ok(F.readForce(['Model:']).warnings.length === 1, 'empty Model line: warning');
const both = F.readForce(['Model: sonnet (approved)', 'Effort: high (approved) - why']);
ok(both.force?.model === SONNET && both.force.effort === 'high', 'Model without effort + Effort line combine', j(both));
ok(F.readForce(['Model: opus low (approved)', 'Effort: max (approved)']).force?.effort === 'low', 'the effort of the Model line wins over the Effort line');
ok(F.readForce(['Model: opus (approved)', 'Model: fable (approved)']).force?.model === OPUS, 'the first Model line counts');
ok(F.readForce(['  Model: opus high (approved)']).force?.model === OPUS, 'indented line (as below an item)');
ok(F.readForce(['see the Model: opus line']).force === null, 'not at the start of a line: no force');
const badThenAuto = F.readForce(['Model: gpt5 (approved)', 'Effort: high (approved)']);
ok(badThenAuto.force?.model === '' && badThenAuto.force.effort === 'high' && badThenAuto.warnings.length === 1, 'invalid Model line ignored as a whole, a valid Effort line still counts', j(badThenAuto));

// 2. plan parser: the plan loads, lint has no error for an invalid line
const plan = parsePlan(`# Work plan: x

- [ ] 1. audit
  Model: fable xhigh (approved) - security audit
  After: none
  Load: large (~3 M) · subchat
  Machines: none
- [ ] 2. typo
  Model: gpt5 (approved)
  After: none
  Load: small (~0.3 M) · bundle
  Machines: none
- [ ] 3. plain
  After: none
  Load: small (~0.3 M) · bundle
  Machines: none
`);
ok(plan.points[0].force?.model === FABLE && plan.points[0].force.effort === 'xhigh', 'parsePlan: item 1 forced', j(plan.points[0].force));
ok(plan.points[1].force === null && plan.points[1].forceWarnings.length === 1, 'parsePlan: item 2 warning, auto');
ok(plan.points[2].force === null && plan.points[2].forceWarnings.length === 0, 'parsePlan: item 3 nothing');
ok(lintPlan(plan).length === 0, 'lint: an invalid Model line does not block the plan', j(lintPlan(plan)));

// 3. precedence over auto
const security = 'check the authentication and passkey security';
ok(auto.pointChoice({ text: security, kind: 'large' }).model === OPUS, 'base: a security signal gives Opus');
const forcedFable = auto.pointChoice({ text: `${security}\nModel: fable xhigh (approved) - audit`, kind: 'large' });
ok(forcedFable.model === FABLE && forcedFable.effort === 'xhigh' && forcedFable.forced && /audit/.test(forcedFable.why), 'Model line beats the auto rules, also for Fable (auto never picks Fable)', j(forcedFable));
const readOnly = auto.pointChoice({ text: 'Zoek en controleer bestanden\nModel: opus high (approved)', kind: 'small' });
ok(readOnly.model === OPUS && readOnly.effort === 'high', 'a Haiku-type reading item forced to Opus high', j(readOnly));
const effortOnly = auto.pointChoice({ text: 'small change\nEffort: high (approved)', kind: 'small' });
ok(effortOnly.model === SONNET && effortOnly.effort === 'high' && effortOnly.forced, 'Effort alone keeps the auto model', j(effortOnly));
const xhighOnly = auto.pointChoice({ text: 'small change\nEffort: xhigh (approved) - deep', kind: 'small' });
ok(xhighOnly.model === OPUS && xhighOnly.effort === 'xhigh' && /deep/.test(xhighOnly.why), 'Effort xhigh alone on a Sonnet item → Opus xhigh (as before)', j(xhighOnly));
ok(auto.pointChoice({ text: 'Zoek en lees\nModel: fable (approved)', kind: 'small' }).effort === 'medium', 'forced Fable without effort: at least medium');
ok(auto.pointChoice({ text: 'x\nModel: opus low (approved)' }).effort === 'low', 'an explicit Opus low is honoured');
ok(auto.pointChoice({ text: `${security}\nModel: fable (approved)`, force: null }).model === OPUS, 'force: null from the runner (popup chose auto) overrides the text line');
ok(auto.pointChoice({ text: 'x', force: { model: HAIKU, effort: 'high', why: 'chosen in the start popup' } }).model === HAIKU, 'force from the runner/popup is used (also lighter than auto)');
ok(/item forces Fable 5\.2 · extra high: audit/.test(forcedFable.why), 'why names model, effort and reason', forcedFable.why);
const invalidLine = auto.pointChoice({ text: `${security}\nModel: gpt5 (approved)`, kind: 'large' });
ok(invalidLine.model === OPUS && !invalidLine.forced, 'an invalid line falls back to auto', j(invalidLine));

// 4. no lowering
const opusHigh = auto.pointChoice({ text: 'x\nModel: opus high (approved) - must' });
const kept = auto.withoutOpus(opusHigh);
ok(kept.model === OPUS && kept.effort === 'high' && /forced choice kept/.test(kept.why), 'withoutOpus keeps a forced Opus and says so', j(kept));
ok(auto.withoutOpus(auto.pointChoice({ text: 'x\nModel: opus xhigh (approved)' })).effort === 'xhigh', 'withoutOpus keeps a forced xhigh');
ok(auto.withoutOpus(auto.pointChoice({ text: security, kind: 'large' })).model === SONNET, 'withoutOpus still lowers an unforced Opus');
const g = { effort: '', auto_model: OPUS, auto_effort: 'high', auto_candidate: 0, auto_reason: 'x' };
const lc = auto.lastChoice(g, 'large', { ...auto.pointChoice({ text: 'x\nModel: opus low (approved)' }) });
ok(lc.model === OPUS && lc.effort === 'low', 'lastChoice: a forced choice stays exactly (also with a lighter candidate pending)', j(lc));
for (let i = 0; i < 3; i++) {
  const again = auto.lastChoice({ ...g, auto_candidate: 0 }, 'small', forcedFable);
  ok(again.model === FABLE && again.effort === 'xhigh', `lastChoice message ${i + 1}: never lighter`);
}
ok(j(auto.escalation(SONNET, { forced: true, effort: 'xhigh' })) === j({ model: OPUS, effort: 'xhigh', forced: true }), 'escalation of a forced Sonnet xhigh → Opus xhigh (only up)');
ok(auto.escalation(HAIKU, { forced: true, effort: 'high' }).effort === 'high', 'escalation of a forced Haiku high → Sonnet high');
ok(auto.escalation(SONNET).effort === 'medium' && !auto.escalation(SONNET).forced, 'escalation without floor unchanged');
ok(auto.escalation(FABLE, { forced: true, effort: 'max' }) === null, 'Fable: already the top');
const rk = (k) => auto.lighter(auto.escalation(k.model, { forced: true, effort: k.effort }) || k, k);
ok(![{ model: HAIKU, effort: 'max' }, { model: SONNET, effort: 'high' }, { model: OPUS, effort: 'low' }].some(rk), 'no escalation is lighter than the forced choice');

// 5. start popup choice
const pf = { model: FABLE, effort: 'xhigh', why: 'audit' };
ok(F.chosenForce(undefined, pf) === pf, 'no popup choice: the plan force');
ok(F.chosenForce({ model: FABLE, effort: 'xhigh' }, pf) === pf, 'popup = plan: the plan force with its reason');
ok(F.chosenForce({ model: '', effort: '' }, pf) === null, 'popup set to auto: no force');
ok(j(F.chosenForce({ model: OPUS, effort: 'high' }, null)) === j({ model: OPUS, effort: 'high', why: 'chosen in the start popup' }), 'popup choice without a plan line');
let threw = '';
try { F.chosenForce({ model: 'claude-opus-5-5', effort: '' }, null); } catch (e) { threw = e.message; }
ok(/Unknown model/.test(threw), 'popup: an old/unknown id is refused', threw);
threw = '';
try { F.chosenForce({ model: '', effort: 'ultra' }, null); } catch (e) { threw = e.message; }
ok(/Unknown effort/.test(threw), 'popup: an unknown effort is refused', threw);
ok(F.forceLabel({ model: FABLE, effort: 'xhigh' }) === 'Fable 5.2 · xhigh' && F.forceLabel({ model: '', effort: 'high' }) === 'auto · high', 'forceLabel');

// 6. the subchat that is really created: system line, sonnetOnly, limit note
const agent = await import('../lib/agent.js');
const { db } = await import('../lib/db.js');
const subchats = await import('../lib/agent/subchats.js');
const { switchesOf } = await import('../lib/agent/switches.js');
const main = agent.fresh('ask', 'auto');
const sysLine = (id) => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system' ORDER BY rowid DESC LIMIT 1").get(id)?.text || '';
const s1 = subchats.newSub(main, 1, 'audit', 'p', { last: 'large', text: `${security}\nModel: fable xhigh (approved) - audit`, limit: { sonnetOnly: true, kind: 'serial', window: 'seven_day' } });
const c1 = switchesOf(s1).workplanChoice;
ok(c1.model === FABLE && c1.effort === 'xhigh' && c1.forced, 'newSub: forced Fable stays under sonnetOnly', j(c1));
ok(/^model=claude-fable-5-2 effort=xhigh why=item forces Fable 5\.2 · extra high: audit/.test(sysLine(s1)), 'system line model=… effort=… why=…', sysLine(s1));
ok(/usage limit still applies \(week: one item at a time\)/.test(sysLine(s1)), 'system line names the active limit', sysLine(s1));
const s2 = subchats.newSub(main, 2, 'plain', 'p', { last: 'large', text: security, limit: { sonnetOnly: true, kind: 'serial', window: 'seven_day' } });
ok(switchesOf(s2).workplanChoice.model === SONNET, 'newSub: an unforced Opus still becomes Sonnet under sonnetOnly');
const s3 = subchats.newSub(main, 3, 'popup', 'p', { last: 'small', text: `x\nModel: fable (approved)`, force: { model: OPUS, effort: 'high', why: 'chosen in the start popup' } });
ok(switchesOf(s3).workplanChoice.model === OPUS && /chosen in the start popup/.test(sysLine(s3)), 'newSub: the runner force (popup) beats the text line', sysLine(s3));
subchats.setWorkplanLast(s2, 'small', 'next item\nModel: opus max (approved) - hard', null);
ok(switchesOf(s2).workplanChoice.model === OPUS && switchesOf(s2).workplanChoice.effort === 'max', 'bundling: the next item’s Model line applies', j(switchesOf(s2).workplanChoice));

// 7. the start route (lib/workplan/routes.js) passes the popup choice as options.models; a non-object is dropped
const { workplanRoutes } = await import('../lib/workplan/routes.js');
const handlers = {};
const fakeApp = Object.fromEntries(['get', 'post', 'patch'].map((m) => [m, (url, fn) => { handlers[`${m} ${url}`] = fn; }]));
const started = [];
workplanRoutes(fakeApp, () => ({ user: 'a', role: 'admin' }), { start: (id, name, o) => { started.push({ id, name, o }); return { ok: true }; } });
const reply = { code: () => ({ send: (x) => x }) };
const post = handlers['post /api/conversations/:id/workplan'];
await post({ params: { id: 'c1' }, body: { name: 'p', rem: true, models: { 3: { model: OPUS, effort: 'high' } } } }, reply);
await post({ params: { id: 'c1' }, body: { name: 'p', models: ['x'] } }, reply);
ok(started[0]?.o.models?.[3]?.model === OPUS && started[0].o.rem === true, 'route: models and rem reach start()', j(started[0]));
ok(started[1] && started[1].o.models === undefined, 'route: an array as models is dropped', j(started[1]));

console.log(`\n${good} OK, ${bad} FAIL`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
