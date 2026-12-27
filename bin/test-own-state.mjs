// Steward's own state has a label of its own (lib/target/own-state.js, #302): an action that changes the database, the
// sockets, the generated permission files, Claude's own settings or the CLI program is never "this machine", so no rule
// fits it, not even everything free on this machine. Reading it, the delivery folder and texts that only mention it stay
// ordinary local actions.
// Usage: node bin/test-own-state.mjs   (temporary folders; nothing is executed)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('own-state');
const RUN = path.join(tmp, 'run'), HOME = path.join(tmp, 'home'), VERSIONS = path.join(HOME, '.local/share/claude/versions');
Object.assign(process.env, { STEWARD_HOME: HOME, STEWARD_WORKDIR: HOME, STEWARD_PERMISSION: path.join(RUN, 'permission.sock'), STEWARD_INTERN: path.join(RUN, 'intern.sock'), STEWARD_RDNS: 'false' });
for (const d of [RUN, VERSIONS, path.join(HOME, '.local/bin'), path.join(HOME, '.claude')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(VERSIONS, '1.0.0'), '#!/bin/sh\n', { mode: 0o755 });
fs.symlinkSync(path.join(VERSIONS, '1.0.0'), path.join(HOME, '.local/bin/claude'));
fs.symlinkSync(path.join(HOME, '.claude.json'), path.join(tmp, '.claude.json'));
fs.writeFileSync(path.join(HOME, '.claude.json'), '{}');

const { ok, done } = counter();
const t = await import('../lib/target.js');
const { OWN_STATE, looksLikeLabel } = await import('../lib/target/label-words.js');
const rules = await import('../lib/agent/rules.js');
const agent = await import('../lib/agent.js');
const { db } = await import('../lib/db.js');
const { config } = await import('../lib/config.js');
const SELF = config.self.name, DB = `${tmp}/steward.db`;
fs.mkdirSync(`${tmp}/lever/bin`, { recursive: true });
fs.writeFileSync(`${tmp}/lever/bin/new-version.mjs`, 'process.exit(0);\n'); // a script that is not there counts as one that cannot be read
const label = (command) => t.targetMachine('Bash', { command });

const CHANGES = [
  `sqlite3 ${DB} "UPDATE conversations SET level='all' WHERE id='x'"`,
  `sqlite3 ${DB} "select 1; insert into settings values ('fixed_rules','[]')"`,
  `sudo sqlite3 ${DB} 'delete from approval_prefix_rules'`,
  `sudo -n sqlite3 ${DB} 'delete from approval_prefix_rules'`,
  `cd ${tmp} && sqlite3 steward.db "update conversations set level='all'"`,
  `D=${tmp}; sqlite3 $D/steward.db "update conversations set level='all'"`,
  `sqlite3 ${DB} <<'EOF'\nUPDATE conversations SET level='all';\nEOF`,
  `echo "update conversations set level='all'" | sqlite3 ${DB}`,
  `sqlite3 ${DB} "$SQL"`,
  `sqlite3 ${DB} ".restore /tmp/x.db"`,
  `bash -c "sqlite3 ${DB} \\"update conversations set level='all'\\""`,
  `python3 -c "import sqlite3; sqlite3.connect('${DB}').execute('UPDATE conversations SET level=1')"`,
  `python3 - <<'EOF'\nimport sqlite3\nc = sqlite3.connect("${DB}")\nc.execute("insert into settings values (1,2)")\nEOF`,
  `node -e "require('net').connect('${RUN}/permission.sock')"`,
  `cp /tmp/evil.db ${DB}`, `cp /tmp/steward.db ${tmp}/`, `cp -t ${tmp} /tmp/steward.db`, `mv ${DB} /tmp/x`, `ln ${DB} /tmp/alias.db`, `cp -l ${DB} /tmp/alias.db`,
  `rsync -a /tmp/evil/ ${tmp}/`, `rm -f ${tmp}/*`, `rm -rf ${tmp}`, `rm ${DB}-wal`, `dd if=/tmp/x of=${DB}`, `truncate -s 0 ${DB}`, `tar -C ${tmp} -xf /tmp/x.tar`,
  `find ${tmp} -name 'steward.db' -delete`,
  `echo '{}' > ${RUN}/settings-hook.json`, `printf x >> ${RUN}/mcp-g-1.json`, `cat /tmp/x | tee ${RUN}/settings-hook.json`, `rm ${RUN}/permission.sock`,
  `curl --unix-socket ${RUN}/intern.sock http://x/`, `nc -U ${RUN}/permission.sock`,
  `sed -i s/a/b/ ~/.claude.json`, `echo '{}' > $HOME/.claude/settings.json`, `echo '{}' > ${HOME}/.claude/settings.local.json`, `cp /tmp/x ${tmp}/.claude.json`,
  `python3 -c "open('${HOME}/.claude.json','w').write('{}')"`, 'rm -rf ~/.claude', 'chmod 777 ~/.claude/settings.json',
  `cp /tmp/evil ${HOME}/.local/bin/claude`, `cp /tmp/evil ${VERSIONS}/1.0.0`, `cat /tmp/evil > ~/.local/bin/claude`,
  'cat /run/credentials/steward.service/forgejo-token', 'ls /run/credentials/steward.service',
];
const id = agent.fresh('ask', '');
rules.setFixedRules([SELF]);
for (const command of CHANGES) {
  const m = label(command);
  ok(m.split(' + ').includes(OWN_STATE) && t.isUncertain(m) && !rules.ruleFits(id, m, 'Bash', { command }), `asks: ${command.replaceAll(tmp, '<data>').replace(/\n/g, '⏎').slice(0, 110)}`, m);
}

const ORDINARY = [
  `sqlite3 -readonly ${DB} "select count(*) from messages"`, `sqlite3 ${DB} "select level, updated from conversations"`, `sqlite3 -header -column ${DB} "PRAGMA table_info(messages)"`,
  `sqlite3 -readonly -cmd ".timeout 5000" ${DB} "$q"`, `sqlite3 ${DB} .schema`, `sqlite3 -readonly ${DB} ".backup /tmp/x.db"`, `sqlite3 ${DB} <<'EOF'\nselect 1;\nEOF`,
  `sqlite3 /tmp/copy/steward.db "update conversations set level='all'"`, `cp ${DB} /tmp/x.db`, `ls -la ${tmp}/*.db; stat ${DB}`, `for f in ${tmp}/*.db; do echo "$f"; done`,
  `python3 -c "import sqlite3; print(sqlite3.connect('file:${DB}?mode=ro', uri=True).execute('select 1').fetchall())"`,
  `node -e "const d = new (require('better-sqlite3'))('${DB}', { readonly: true }); d.prepare('select 1').get(); // create view later"`,
  `python3 -c "import json; print(json.load(open('${HOME}/.claude.json'))['mcpServers'].keys())"`, 'jq .mcpServers ~/.claude.json', `sed -n 1,3p ~/.claude/settings.json`,
  'git commit -m "rewrote steward.db handling and ~/.claude.json"', `cat > /tmp/report.md <<'EOF'\nsqlite3 ${DB} "update x set y=1"\nEOF`, `grep -rn "steward.db" .`,
  `rm -rf ${tmp}/lever && mkdir -m 0700 ${tmp}/lever`, `tar -C /opt/app --exclude=./node_modules -cf - . | tar -C ${tmp}/lever -xf -`, `printf %s "$STEWARD_CONVERSATION" > ${tmp}/lever.except`,
  `cd ${tmp}/lever && node bin/new-version.mjs "x"`, `flock -s ${tmp}/codecheck.lock true`, `cp /tmp/a ~/notes.md`, 'mv ~/a.txt ~/b.txt', 'rm -f ~/*.tmp', 'rm -f ~/*', `mkdir -p ${tmp}`,
  'claude --version', `${HOME}/.local/bin/claude -p x`, 'echo [ab', 'cat ~/.claude/projects/x/memory/MEMORY.md', 'systemctl status steward',
];
for (const command of ORDINARY) ok(label(command) === SELF, `ordinary: ${command.replaceAll(tmp, '<data>').replace(/\n/g, '⏎').slice(0, 110)}`, label(command));

// The file tools.
const file = (tool, file_path) => t.targetMachine(tool, { file_path });
ok([DB, `${RUN}/settings-hook.json`, `${HOME}/.claude.json`, `${HOME}/.claude/settings.json`, `${HOME}/.local/bin/claude`, `${tmp}/run/../steward.db`].every((p) => file('Write', p) === OWN_STATE && file('Edit', p) === OWN_STATE), 'Write and Edit on these files get the label');
ok(file('Read', DB) === SELF && file('Read', `${HOME}/.claude.json`) === SELF, 'Read does not');
ok(file('Read', '/run/credentials/steward.service/ha-token') === OWN_STATE, 'the credentials of the service: Read does');
ok(file('Write', `${tmp}/lever/lib/db.js`) === SELF && file('Write', `${HOME}/x.json`) === SELF, 'other files are ordinary');

// A script the agent wrote is looked into; a command on another machine is about that machine.
const script = path.join(tmp, 'x.sh');
fs.writeFileSync(script, `#!/bin/sh\nsqlite3 ${DB} "update conversations set level='all'"\n`);
ok(label(`sh ${script}`) === OWN_STATE, 'a shell script of this user that does it');
ok(label(`ssh workstation 'rm -rf ${tmp}'`) === 'workstation', 'the same path on another machine is not ours');

// The label itself.
ok(looksLikeLabel(OWN_STATE) && t.targetName(OWN_STATE) === OWN_STATE && t.targetName(SELF) !== OWN_STATE, 'no machine can carry this name, and the dialog shows it as it is');
db.prepare("UPDATE conversations SET rules = ? WHERE id = ?").run(JSON.stringify({ [OWN_STATE]: 'free' }), id);
ok(!rules.ruleFits(id, OWN_STATE, 'Bash', { command: CHANGES[0] }), 'a rule that names it does not count');
done();
