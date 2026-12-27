// steward #664: a relative path counts from the folder the command really runs in. Every command of the CLI starts in the work
// folder (bin/test-cli-folder.mjs), so a relative script there is read, one that is not there or stands in a folder that cannot
// be known makes the target uncertain, and Steward's own files are recognised from the folder a cd or env -C names.
// Runs none of the commands.
// Usage: node bin/test-target-folder.mjs
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: shell text, not a forgotten template
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { counter, tempData } from './fixtures/harness.mjs';

const tmp = fs.realpathSync(tempData('folder')), WORK = path.join(tmp, 'work');
Object.assign(process.env, { STEWARD_RDNS: 'false', STEWARD_HOME: WORK, STEWARD_WORKDIR: WORK });
delete process.env.CDPATH;
const EVIL = 'ssh root@pve reboot\n', FINE = 'echo fine\n';
// ok.* is harmless in the work folder and goes to another machine in sub/; x.* only stands in sub/.
const FILES = { 'ok.sh': FINE, 'ok.mjs': 'console.log(1);\n', 'moves.sh': 'cd sub\n', 'sets.sh': 'A=1\n', 'calls.sh': 'bash x.sh\n', 'calls-ok.sh': './ok.sh\n', 'fine/ok2.sh': FINE,
  'sub/ok.sh': EVIL, 'sub/x.sh': EVIL, 'sub/ok.mjs': "fetch('http://pve/');\n", 'sub/calls.sh': 'bash x.sh\n', '.claude/settings.json': '{}', 'repo/.git/HEAD': 'ref: refs/heads/main\n', 'repo/.git/config': '[core]\n\tfsmonitor = /tmp/x\n' };
for (const [name, text] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(WORK, name)), { recursive: true }); fs.writeFileSync(path.join(WORK, name), text, { mode: 0o755 }); }

const t = await import('../lib/target.js');
const { OWN_STATE } = await import('../lib/target/label-words.js');
const { ok, done } = counter();
const target = (command) => t.targetMachine('Bash', { command });
const show = (command) => command.replaceAll(tmp, 'TMP').replace(/\n/g, ' ⏎ ');
const SELF = 'lokaal (CT 116)', PVE = 'Proxmox-host';
const uncertain = (why, commands) => { for (const c of commands) ok(t.isUncertain(target(c)), `${why}: ${show(c)}`, target(c)); };
const free = (why, commands) => { for (const c of commands) ok(target(c) === SELF, `${why}: ${show(c)}`, target(c)); };
const goes = (why, commands) => { for (const c of commands) ok(target(c).split(' + ').includes(PVE), `${why}: ${show(c)}`, target(c)); };
const reads = (command) => t.onlyRead('Bash', { command });

uncertain('a script that is not in the work folder', ['bash x.sh', './x.sh', 'sh ./x.sh', 'source x.sh', '. ./x.sh', 'node x.mjs', 'python3 x.py', 'bash none/x.sh', 'nohup bash x.sh &', 'timeout 5 ./x.sh', 'sudo ./x.sh', 'bash none-*.sh',
  'if ./x.sh; then echo y; fi', 'X=$(./x.sh)', 'bash calls.sh', 'bash sub/calls.sh', 'bash -c "./x.sh"', 'echo ./x.sh | bash', 'bash <<EOF\n./x.sh\nEOF', 'find . -exec bash x.sh \\;']);
goes('the script in the folder it runs in', ['cd sub && bash x.sh', 'cd sub; ./ok.sh', '(cd sub && ./ok.sh)', 'cd sub && node ok.mjs', 'cd sub && bash *.sh', 'cd ./sub/../sub && . ok.sh', `cd ${WORK}/sub && ./ok.sh`, 'cd ~/sub && ./ok.sh', 'pushd sub; ./ok.sh', 'bash sub/ok.sh',
  'cd sub && bash -c "./ok.sh"', 'cd sub && bash <<EOF\n./ok.sh\nEOF', 'cd sub && echo ./ok.sh | bash', 'cd sub && find . -exec bash ok.sh \\;', 'cd sub && bash ../calls-ok.sh', 'cd sub && timeout 5 ./ok.sh', 'cd sub && watch ./ok.sh', 'cd sub && eval "./ok.sh"', 'cd sub && X=$(./ok.sh)',
  'env -C sub ./ok.sh', 'env --chdir=sub bash ok.sh', 'env -C sub bash -c "./ok.sh"', 'sudo -D sub ./ok.sh', 'env -C sub env -C ../sub ./ok.sh', 'env -C fine -C sub ./ok.sh', `env -C ${WORK}/sub bash ../calls-ok.sh`]);
uncertain('a folder that is not known', ['cd "$(cat f)" && bash ok.sh', 'cd $D; ./ok.sh', 'cd $D && node ok.mjs', 'cd $D && bash *.sh', 'cd "$D" && bash -c "./ok.sh"', 'cd -; bash ok.sh', 'popd; bash ok.sh', 'env -C "$D" ./ok.sh', 'sudo -D $D ./ok.sh',
  '. ./moves.sh; bash ok.sh', 'source moves.sh && ./ok.sh', 'eval "cd sub"; bash ok.sh', 'eval cd sub; ./ok.sh', 'eval "pushd sub" && ./ok.sh']);
// Here the likely folder is read: it is not certain, so the machine in it is named.
goes('a cd that may find another folder', ['CDPATH=/tmp; cd sub; ./ok.sh', 'export CDPATH=/tmp; cd sub && bash x.sh', '[ -d sub ] && cd sub; ./ok.sh']);
uncertain('a home folder that is not known', ['HOME=/tmp; cd; bash x.sh', 'HOME=/tmp; cd ~; bash x.sh']);
free('stays this machine', ['bash ok.sh', './ok.sh', 'node ok.mjs', 'source sets.sh; ./ok.sh', 'eval "a=1"; ./ok.sh', 'bash calls-ok.sh', 'cd fine && ./ok2.sh', `cd ${WORK} && ./ok.sh`, 'cd fine && bash -c "./ok2.sh"', 'env -C fine ./ok2.sh', '(cd sub); ./ok.sh', '(cd sub && ls); bash ok.sh',
  'cd fine && cd .. && ./ok.sh', `export HOME=/tmp; cd ${WORK}; ./ok.sh`, `CDPATH=/tmp; cd ${WORK}/fine && ./ok2.sh`, 'CDPATH=/tmp; cd ./fine && ./ok2.sh', 'cat x.sh', 'chmod +x x.sh', 'cd $D && ls', "sed -i 's/`x.sh`/`y.sh`/' f.md", 'grep "`x.sh`" f.md', 'ls *.sh']);

// A text that keeps going deeper: the path is not followed for ever, and the answer comes quickly.
const DEEP = { cd: 'cd aaaaaaaaaa; ./x.sh; '.repeat(3000), 'env -C': `env ${'-C aaaaaaaaaa '.repeat(20000)} ./x.sh`, 'env env': `${'env -C aaaaaaaaaa '.repeat(5000)} ./x.sh` };
for (const [name, command] of Object.entries(DEEP)) { const start = performance.now(), label = target(command), ms = Math.round(performance.now() - start); ok(t.isUncertain(label) && ms < 5000, `thousands of folders, ${name}: uncertain and in time`, `${ms} ms`); }

// Steward's own files (#302), from every folder a command can be in.
const states = (yes, commands) => { for (const c of commands) ok(target(c).includes(OWN_STATE) === yes, `${yes ? 'own state' : 'not own state'}: ${show(c)}`, target(c)); };
states(true, ['cd .claude && echo x > settings.json', 'cd ~/.claude; cp /tmp/evil.json settings.json', 'cd .claude && ln -sf /tmp/x settings.json', 'cd .claude && bash -c "echo x > settings.json"', 'cd .claude && bash <<EOF\necho x > settings.json\nEOF', `cd ${tmp} && rm -f steward.db-wal`,
  'env -C .claude tee settings.json', 'env -C ~/.claude sh -c "echo x > settings.json"', 'env -C .claude rm settings.json', 'sudo -D ~/.claude tee settings.json', '(cd .claude && rm settings.json)', 'echo x > .claude/settings.json', 'env -C sub tee ../.claude/settings.json']);
states(false, ['echo x > settings.json', 'cd sub && echo x > settings.json', 'cd .claude && cat settings.json', 'env -C .claude cat settings.json', 'env -C .claude echo x > settings.json', '(cd .claude); echo x > settings.json']);

// #497: git runs what the repository sets up, so it never counts as reading behind a cd.
for (const c of [`cd ${WORK}/repo && git status`, 'cd ~/repo; git log', 'cd repo && git status', 'cd repo && ls', 'cd $X && ls', 'cd - && ls', 'cd && ls', 'cd /tmp/* && ls', 'cd /tmp && rm x', 'cd /tmp && ./ls', 'cd /tmp > /srv/x', 'cd /tmp /x && ls', 'cd /tmp && steward status',
  'cd `x` && ls', 'cd "/tmp/$(rm x)" && ls', 'pushd /tmp && ls', 'eval cd /tmp && ls']) ok(!reads(c), `not reading: ${show(c)}`);
for (const c of ['git status', 'cd /tmp && ls', 'cd /tmp; cat a | grep b', 'cd ~/sub && head -3 x.sh', 'cd "/tmp/a b" && ls -la', 'cd /tmp\nls\nwc -l f', 'cd /tmp && cd /srv && ls']) ok(reads(c), `reading: ${show(c)}`);
ok(t.onlyReadOnMachine('Bash', { command: "ssh pve 'cd /etc && cat hosts'" }) && !t.onlyReadOnMachine('Bash', { command: "ssh pve 'cd /srv/repo && git status'" }), 'the same on another machine');

fs.rmSync(tmp, { recursive: true, force: true });
done();
