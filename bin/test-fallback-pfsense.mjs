// Test for the copy of a pfSense configuration as a rollback point (lib/fallback.js): made 0600, and after a new one the own
// copies older than 30 days go, and nothing else in that folder (#917). A stand-in for ssh; no machine is reached.
// Usage: node bin/test-fallback-pfsense.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('fallback-pfsense');
const backups = path.join(tmp, 'backups'), conf = path.join(tmp, 'config'), bin = path.join(tmp, 'bin');
for (const d of [backups, conf, bin]) fs.mkdirSync(d, { recursive: true });
process.env.STEWARD_BACKUPS = backups;
process.env.STEWARD_CONFIG_DIR = conf;
fs.writeFileSync(path.join(conf, 'steward.toml'), '[target.firewall]\nname = "firewall"\naddresses = ["192.0.2.254"]\nssh_user = "admin"\nfallback.kind = "pfsense-config"\n');
const answer = path.join(tmp, 'answer');
fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\ncat '${answer}'\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
const { ok, done } = counter();
const { make, stamp, dropOldConfigs } = await import('../lib/fallback.js');

const DAY = 86_400_000;
const put = (name, days) => { const p = path.join(backups, name); fs.writeFileSync(p, 'x'); fs.utimesSync(p, new Date(Date.now() - days * DAY), new Date(Date.now() - days * DAY)); return name; };
const has = (name) => fs.existsSync(path.join(backups, name));
const share = { share: [{ kind: 'pfsense', machine: 'firewall' }] };
const OLD = [put('pfsense-config-20261001-101010-ab12-before-steward.xml', 45), put('pfsense-config-20261002-101010-before-steward.xml', 31), put(`pfsense-config-${stamp().full}-before-steward.xml`, 400)];
const STAY = [put('pfsense-config-20261220-101010-ab12-before-steward.xml', 29), put('pfsense-config-20260101-1010-voor-upgrade.xml', 300), put('pfsense-config-20261001-101010-ab12-before-steward.xml.keep', 300), put('my-pfsense-config-20261001-101010-ab12-before-steward.xml', 300),
  put('pfsense-config-20261001-101010-ab12-before-upgrade.xml', 300), put('20261001-101010-ab12.tar', 300), put('notes.md', 300)];
const outside = path.join(tmp, 'outside.xml'), link = 'pfsense-config-20261003-101010-ab12-before-steward.xml', folder = 'pfsense-config-20261004-101010-ab12-before-steward.xml';
fs.writeFileSync(outside, 'x'); fs.symlinkSync(outside, path.join(backups, link)); fs.lutimesSync(path.join(backups, link), 1, 1); fs.mkdirSync(path.join(backups, folder)); fs.utimesSync(path.join(backups, folder), 1, 1);

fs.writeFileSync(answer, 'no route to host');
let r = await make(share, { changeLog: null });
ok(!r.ok && OLD.every(has), 'a copy that fails removes nothing', r.reason);
r = await make(share, { dry: true, changeLog: null });
ok(r.ok && OLD.every(has), 'a dry run removes nothing');
fs.writeFileSync(answer, '<pfsense><x/></pfsense>');
r = await make(share, { changeLog: null });
const copy = r.share[0]?.copy;
ok(r.ok && fs.readFileSync(copy, 'utf8').includes('</pfsense>') && (fs.statSync(copy).mode & 0o777) === 0o600, 'the new copy is there, for the owner alone', copy);
ok(!OLD.some(has), 'own copies older than 30 days are gone', OLD.filter(has).join());
ok(STAY.every(has) && has(link) && has(folder) && fs.existsSync(outside), 'younger ones, copies made by hand, links, folders and other files stay', STAY.filter((n) => !has(n)).join());
ok(dropOldConfigs(path.join(tmp, 'nowhere')) === 0, 'a folder that is not there is no error');
done();
