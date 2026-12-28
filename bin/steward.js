#!/usr/bin/env node
// Management and recovery command of steward: users, passkeys, sessions, back-up, restart, config. Run as root on the Steward host.
import { Writable } from 'node:stream';
import readline from 'node:readline';
import * as restart from '../lib/restart.js';
import { config, runtime, check as configCheck, show as configShow } from '../lib/config.js';
import { siteOrigin } from '../lib/site-origin.js';

// `restart` and `config` read the database read-only (or not at all), so they run before the import of db.js,
// which opens it for writing.
const logEvent = (text) => restart.sendIntern({ kind: 'log', text });
// It did not become quiet in time: no restart, but a notice in the chat that asked for it.
async function stillBusy(busy, maxMs, conversation) {
  const m = restart.denyNotification(busy, maxMs);
  console.log(m.text);
  await logEvent(m.text);
  if (conversation) {
    const a = await restart.sendIntern({ kind: 'notice', conversation, text: m.text, translate: m.translate });
    if (!a.ok) console.error(`Notice in ${conversation} failed: ${a.error}`);
  }
  return 0;
}
// What the unit steward-herstart-rustig runs: wait until it is quiet, restart, and see the new version come up. While
// this unit exists nobody else can start a watcher, so a version delivered in the meantime is this one's work too.
const WATCH_ROUNDS = 3;
async function watch(o, on, d) {
  for (let round = 1; ; round++) {
    const except = round === 1 ? o.except : null; // its exception was for the first restart only
    const r = d ? await restart.wait({ d, except, maxMs: o.maxMs, settleMs: 8000 }) : { calm: !on, busy: [], after: 0 };
    if (!r.calm && !o.force) return stillBusy(r.busy, o.maxMs, except);
    const before = restart.servicePid();
    // After a calm answer the restart follows at once, so no new turn can slip in; 10 s where sudo does not allow that yet.
    const unit = r.calm ? restart.planRestartSoon() : restart.planRestart(10);
    const text = r.calm ? `Quiet restart scheduled (${unit}) after waiting ${Math.round(r.after / 1000)} s`
      : `After ${Math.round(o.maxMs / 60_000)} min still busy (${restart.listText(r.busy)}); restarting anyway (--force, ${unit})`;
    console.log(text); await logEvent(text);
    const up = await restart.confirmStart({ before });
    if (up.ok) { console.log(`Steward ${restart.versionOnDisk()} answers, ${Math.round(up.after / 1000)} s after the restart was planned.`); return 0; }
    if (!up.outdated || round >= WATCH_ROUNDS) return notUp(up.reason);
    console.log(`Another version was delivered during the restart (${up.reason}); waiting for quiet again.`);
  }
}
// A version that does not come up cannot report that itself: exit 1, the journal, and a message through Home Assistant
// when that is configured.
async function notUp(reason) {
  const text = `Steward ${restart.versionOnDisk()} did not come up after the restart: ${reason}. As root: journalctl -u steward -n 50; steward-lever --rollback puts the previous version back.`;
  console.error(text);
  try { const { reportHA } = await import('../lib/notifications.js'); await reportHA('Steward', text); } catch (e) { console.error(`No message sent: ${e.message}`); }
  return 1;
}
const RESTART_HELP = `Usage: steward restart [--calm] [--except <chat-id>] [--max 30m] [--force] | --show

  --calm         (default) waits in the background until no chat and no work plan item is busy any more,
                   then restarts after 10 s. The own chat does not count (it may still finish its answer for 2 min).
  --except <id>   the chat that restarts (default: $STEWARD_CONVERSATION, set by Steward in every chat)
  --max <duration> wait at most this long (30m, 90s, 1h; default ${config.limits.restart_wait_minutes}m). After that NO restart, but a
                   notice in the own chat.
  --force        without --calm: restart right away (after 10 s); with --calm: restart anyway after --max
  --show           only show what is holding back a restart now
  Follow: journalctl -u ${restart.WATCHER_UNIT}
`;
async function restartCmd(args) {
  const o = { calm: true, force: false, watcher: false, show: false, except: runtime.conversation, maxMs: restart.MAX_WAIT_MS };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--calm' || a === '--rustig') o.calm = true;
    else if (a === '--force' || a === '--forceer') o.force = true;
    else if (a === '--watcher' || a === '--wachter') o.watcher = true; // --wachter: the root helper steward-start-watcher still passes the old flag
    else if (a === '--show' || a === '--toon') o.show = true;
    else if (a === '--except' || a === '--behalve') o.except = args[++i] || null;
    else if (a === '--max') o.maxMs = restart.readDuration(args[++i], NaN);
    else if (a === '-h' || a === '--help') { console.log(RESTART_HELP); return 0; }
    else { console.error(`Unknown option: ${a}

${RESTART_HELP}`); return 1; }
  }
  if (!Number.isFinite(o.maxMs)) { console.error('Invalid --max (e.g. 30m, 90s, 1h).'); return 1; }
  if (o.force && !args.includes('--calm') && !args.includes('--rustig') && !o.watcher) {
    console.log(`Restart of steward scheduled in 10 s (${restart.planRestart(10)}), without waiting.`);
    return 0;
  }
  const on = restart.serviceActive();
  let d = null;
  if (on) { try { d = restart.openRead(); } catch (e) { console.error(`Database not readable: ${e.message}`); if (!o.force) return 1; } }
  if (o.show) {
    if (!on) { console.log('steward is not running: nothing holds back a restart.'); return 0; }
    const l = d ? restart.busy(d, o.except) : [];
    console.log(l.length ? `Holding back a restart: ${restart.listText(l)}` : 'Quiet: nothing holds back a restart.');
    if (d && restart.ownBusy(d, o.except)) console.log(`Own chat ${o.except} is busy (does not count; it may still finish its answer).`);
    if (d && !restart.hasTurnColumn(d)) console.log('Note: this Steward does not track the turn status yet (before 0.99): only work plans count.');
    return 0;
  }
  if (o.watcher) return watch(o, on, d);
  if (!on) { console.log(`steward is not running; restart scheduled in 10 s (${restart.planRestart(10)}).`); return 0; }
  const now = d ? restart.busy(d, o.except) : [];
  const w = restart.startWatcher({ except: o.except, maxMs: o.maxMs, force: o.force });
  if (w.already) { console.log(`A quiet restart is already waiting (unit ${restart.WATCHER_UNIT}); nothing new scheduled.`); return 0; }
  const min = Math.round(o.maxMs / 60_000);
  console.log(`Restart follows as soon as it is quiet (10 s after the quiet; waiting at most ${min} min, then ${o.force ? 'restart anyway' : 'no restart but a notice in the own chat'}).`);
  console.log(now.length ? `Still busy: ${restart.listText(now)}` : 'Nothing else is busy now.');
  if (!o.except) console.log('Note: no --except and no $STEWARD_CONVERSATION: a busy chat that started this counts too.');
  if (d && !restart.hasTurnColumn(d)) console.log('Note: this Steward does not track the turn status yet (before 0.99): only work plans count.');
  console.log(`Follow: journalctl -u ${restart.WATCHER_UNIT}. End your turn now.`);
  return 0;
}
// The help text names the commands in English; the original Dutch words keep working (scripts, notes, habits).
// Only the command and sub command are mapped; flags stay as they are.
const CLI_ALIAS = { restart: 'herstart', recover: 'herstel', 'passkey-enroll': 'passkey-inschrijven', 'sessions-clear': 'sessies-wissen' };
const CLI_SUB_ALIAS = { password: 'wachtwoord', 'mfa-off': 'mfa-uit', 'mfa-on': 'mfa-aan', 'passkeys-clear': 'passkeys-wissen', send: 'versturen' };
// Own keys only: "steward toString" is no command.
const own = (table, key) => (Object.hasOwn(table, key ?? '') ? table[key] : null);
if (own(CLI_ALIAS, process.argv[2])) process.argv[2] = CLI_ALIAS[process.argv[2]];
if (own(CLI_SUB_ALIAS, process.argv[3]) && ['herstel', 'back-up'].includes(process.argv[2])) process.argv[3] = CLI_SUB_ALIAS[process.argv[3]];
const die = (text) => { console.error(text); process.exit(1); };
// A mistyped option must not be dropped without a word: at most these arguments, or nothing happens.
function atMost(args, n) { if (args.length > n) die(`Unknown argument: ${args[n]}; nothing was done.`); }
if (process.argv[2] === 'herstart') process.exit(await restartCmd(process.argv.slice(3)));
if (process.argv[2] === 'config') process.exit(await configCmd(process.argv.slice(3)));

// Trust anchors and Claude configuration (lib/self-check.js, lib/claude-config-files.js): warnings only, a weak
// installation still starts. Loaded on demand: config show needs neither.
async function selfCheckLines() {
  const [{ trustLines, warningLines }, { claudeConfigLines }] = await Promise.all([import('../lib/self-check.js'), import('../lib/claude-config-files.js')]);
  return [...trustLines(), ...warningLines(), ...claudeConfigLines()];
}

// A function declaration: the command runs above this line, before a const would exist.
function configWords(what, flag) { return what === 'show' && flag === '--json' ? 2 : 1; }

// steward config check | show [--json]: validates /etc/steward (or STEWARD_CONFIG_DIR) without starting anything.
async function configCmd(args) {
  const [what, flag] = args;
  atMost(args, configWords(what, flag));
  if (what === 'check') {
    const r = configCheck();
    for (const l of r.lines) console.log(l);
    if (r.ok) for (const l of await selfCheckLines()) console.log(l);
    console.log(r.ok ? 'config OK' : 'config NOT OK');
    return r.ok ? 0 : 1;
  }
  if (what === 'show') {
    const rows = configShow();
    if (flag === '--json') console.log(JSON.stringify(Object.fromEntries(rows.map(([k, v, s]) => [k, { value: v, source: s }])), null, 2));
    else for (const [k, v, s] of rows) console.log(`${k} = ${JSON.stringify(v)}  [${s}]`);
    return 0;
  }
  console.log('Usage: steward config check | show [--json]');
  return 2;
}

const { db, setting, setSetting, event } = await import('../lib/db.js');
const { makeHash } = await import('../lib/pwhash.js');
const backup = await import('../lib/backup.js');
const users = await import('../lib/users.js');

const HELP = `Usage: steward <command>

  status                         shows MFA, users, passkeys, sessions and the enrolment windows
  user list                      lists the web users (role, disabled, passkeys, sessions)
  user add <name> [--admin]      adds a web user (role user, or admin); asks for the password
  user passwd <name>             sets a new password (logs the user out everywhere)
  user disable|enable <name>     blocks or allows a user (disable logs out and stops running work; not the last active admin)
  user role <name> admin|user    changes the role
  user passkey-enroll <name> [minutes]
                                 opens the window for <name> to enrol a passkey after the password (default 15 min)
  passkey-enroll [name] [minutes]  same; without a name only if there is exactly one user
  recover password [name]      emergency route: sets the password of <name> and makes it an enabled admin;
                                 creates it if missing (default: the only admin, else ${users.FIRST_ADMIN})
  recover mfa-off                turns the second factor off (only the password needed)
  recover mfa-on                turns the second factor back on
  recover passkeys-clear [name] removes all passkeys and sessions (of everyone, or only of <name>)
  sessions-clear                 logs everyone out
  back-up                        makes a backup now and sends the queue to the backup target
  back-up send              only tries to send the queue again
  config check | show [--json]   validates the configuration / shows every effective value with its source
  restart [--calm] [--except <chat-id>] [--max 30m] [--force] | --show
                                 restarts steward only when no chat or work plan item is busy (steward restart --help)
`;

// Readline gets an output that drops everything: on backspace or an arrow key it redraws the whole line, question and
// typed text in one write, so no filter on what it writes can hide the password (#463).
function questionHidden(question) {
  const mute = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = readline.createInterface({ input: process.stdin, output: mute, terminal: true });
  process.stdout.write(question);
  return new Promise((ok) => rl.question('', (a) => { rl.close(); process.stdout.write('\n'); ok(a); }));
}

async function readPassword() {
  if (!process.stdin.isTTY) {
    // Not readFileSync(0): over ssh stdin can be non-blocking, and that read fails while the password is still under way.
    let text = '';
    for await (const part of process.stdin.setEncoding('utf8')) text += part;
    return text.replace(/\r?\n$/, '');
  }
  const a = await questionHidden('New password: ');
  const b = await questionHidden('Once more: ');
  if (a !== b) { console.error('The two passwords differ; nothing was changed.'); process.exit(1); }
  return a;
}

const time = (t) => (t ? new Date(t).toLocaleString(config.ui.locale, { timeZone: config.ui.time_zone }) : '-');
const NAME_RULE = 'Invalid name: use a-z, 0-9, dot, dash or underscore (at most 32, starting with a letter or digit).';
const FIRST_ADMIN_HINT = 'No users yet. Create an admin: steward user add <name> --admin';
const VIA = '(via the container)';

async function newHash() {
  const pw = await readPassword();
  if (pw.length < config.auth.password_min_length) die(`Choose at least ${config.auth.password_min_length} characters; nothing was changed.`);
  return makeHash(pw);
}
function openEnrolment(u, minutes) {
  const min = Math.min(Math.max(Number(minutes) || 15, 1), 60);
  const until = users.openEnroll(setting, setSetting, u.id, min);
  event('recover', `Passkey enrolment opened for ${u.name} for ${min} minutes ${VIA}`);
  console.log(`Enrolment for '${u.name}' is open until ${time(until)}. Log in as ${u.name} at ${siteOrigin()} and follow the steps.`);
}

// ---------- steward user <what> ----------
const USER_COMMANDS = {
  list() {
    const l = users.list(db);
    if (!l.length) { console.log(FIRST_ADMIN_HINT); return; }
    for (const u of l) console.log(`${u.name.padEnd(20)} ${u.role.padEnd(6)} ${u.disabled ? 'DISABLED' : 'enabled '} passkeys ${u.passkeys}  sessions ${u.sessions}  created ${time(u.created)}`);
  },
  async add(name, rest) {
    const role = rest.includes('--admin') ? 'admin' : 'user';
    if (!users.validName(name)) die(NAME_RULE);
    if (users.byName(db, name)) die(`User '${name}' already exists.`);
    users.checkRoom(db); // before the password is asked
    users.add(db, name, await newHash(), role);
    event('users', `User ${name} added with role ${role} ${VIA}`);
    console.log(`User '${name}' (${role}) added.${setting('mfa_on') ? ` MFA is on: open passkey enrolment with: steward user passkey-enroll ${name}` : ''}`);
  },
  async passwd(name) {
    const n = users.setPassword(db, name, await newHash());
    event('users', `Password of ${name} changed ${VIA}; ${n} session(s) cleared`);
    console.log(`Password of '${name}' set; ${n} session(s) logged out.`);
  },
  role(name, rest) {
    users.setRole(db, name, rest[0]);
    users.clearSessions(db, users.byName(db, name).id);
    event('users', `Role of ${name} set to ${rest[0]} ${VIA}`);
    console.log(`Role of '${name}' is now ${rest[0]}; sessions logged out.`);
  },
  'passkey-enroll': (name, rest) => openEnrolment(users.byName(db, name), rest[0]),
};
USER_COMMANDS['passkey-inschrijven'] = USER_COMMANDS['passkey-enroll'];
for (const what of ['disable', 'enable']) {
  USER_COMMANDS[what] = async (name) => {
    const n = users.setDisabled(db, name, what === 'disable');
    event('users', `User ${name} ${what}d ${VIA}${n ? `; ${n} session(s) cleared` : ''}`);
    console.log(`User '${name}' ${what}d.${n ? ` ${n} session(s) logged out.` : ''}`);
    if (what === 'disable') await stopWork(name);
  };
}

// What may follow "steward user <what> <name>".
function checkUserArgs(what, rest, args) {
  if (what === 'list') return atMost(args, 1);
  if (what === 'add') return atMost(args, rest[0] === '--admin' ? 3 : 2);
  if (what === 'role') return atMost(args, 3);
  if (!what.startsWith('passkey-')) return atMost(args, 2);
  if (rest[0] !== undefined && !/^\d+$/.test(rest[0])) die(`Not a number of minutes: ${rest[0]}; nothing was done.`);
  return atMost(args, 3);
}

// The running Steward stops the work of a disabled user; without it nothing runs, and the next start does not go on with it.
async function stopWork(name) {
  const r = await restart.sendIntern({ kind: 'user-disabled', name });
  if (!r.ok && /ENOENT|ECONNREFUSED/.test(r.error)) { console.log('Steward is not running: an unfinished work plan of this user ends at the next start.'); return; }
  if (!r.ok) { console.error(`The running work of this user was NOT stopped (${r.error}). Stop it in Steward, or restart it: steward restart`); process.exitCode = 1; return; }
  console.log(r.plans || r.chats ? `Stopping ${r.plans} work plan(s) and ${r.chats} other chat(s) of this user.` : 'Nothing was running for this user.');
}

async function userCmd(args) {
  const [what, name, ...rest] = args;
  const run = own(USER_COMMANDS, what);
  if (!run) { console.log(HELP); process.exit(what ? 1 : 0); }
  checkUserArgs(what, rest, args);
  try {
    if (what !== 'list') {
      if (!name) die(`Usage: steward user ${what} <name>`);
      if (what !== 'add' && !users.byName(db, name)) die(`Unknown user: ${name}`);
    }
    await run(name, rest);
  } catch (e) { die(e.message); }
}

// ---------- other commands ----------
function statusCmd() {
  console.log('MFA:', setting('mfa_on') ? 'on' : 'OFF');
  if (!users.count(db)) console.log(FIRST_ADMIN_HINT);
  for (const g of users.all(db)) {
    const open = users.enrollUntil(setting, g.id);
    console.log(`User ${g.name} (${g.role}${g.disabled ? ', DISABLED' : ''})${open > Date.now() ? `, enrolment open until ${time(open)}` : ''}`);
    for (const p of users.passkeysOf(db, g.id)) console.log(`  passkey '${p.name}' created ${time(p.created)}, last used ${time(p.last_used)}`);
  }
  console.log('Active sessions:', users.activeSessions(db));
  const b = backup.state();
  if (!b.active) { console.log('Last backup (on this machine only, no backup target):', b.last ? `${b.last.name} (${time(b.last.created)})` : 'none yet'); return; }
  console.log(`Last backup on ${b.target}:`, b.lastOk ? `${b.lastOk.name} (${time(b.lastOk.sent)})` : 'none yet');
  console.log('Queue:', b.queue.length ? b.queue.map((w) => `${w.name}${w.error ? ` [${w.error}]` : ''}`).join(', ') : 'empty');
}

async function backupCmd(sub) {
  if (sub && sub !== 'versturen') die(`Unknown back-up command "${sub}": steward back-up [send]; nothing was done.`);
  const r = sub === 'versturen' ? await backup.send() : await backup.now('via the container');
  if (r.name) console.log('Created:', r.name);
  if (r.name && !backup.TARGET.active) console.log(`No backup target configured: it stays in ${backup.MAP}`);
  else console.log(r.error ? `Sending failed (stays in the queue): ${r.error}` : `Sent: ${r.sent}`);
  process.exit(r.error ? 1 : 0);
}

// Old form: passkey-enroll [minutes]; also passkey-enroll <name> [minutes].
function passkeyEnrollCmd(sub, arg) {
  // nosemgrep: regex_dos — anchored digits on one CLI argument
  const named = sub && !/^\d+$/.test(sub);
  if (named && arg !== undefined && !/^\d+$/.test(arg)) die(`Not a number of minutes: ${arg}; nothing was done.`);
  const all = users.all(db);
  const u = named ? users.byName(db, sub) : all.length === 1 ? all[0] : null;
  if (!u) die(named ? `Unknown user: ${sub}` : all.length ? 'There are several users: steward user passkey-enroll <name> [minutes]' : FIRST_ADMIN_HINT);
  openEnrolment(u, named ? arg : sub);
}

// ---------- steward recover <what> ----------
const RECOVER_COMMANDS = {
  // Emergency route: always ends with an enabled admin with this password.
  async wachtwoord(name) {
    const admins = users.adminNames(db);
    const who = name || (admins.length === 1 ? admins[0] : users.FIRST_ADMIN);
    if (!users.validName(who)) die(NAME_RULE);
    users.recoverAdmin(db, who, await newHash());
    event('recover', `Password set for ${who}, enabled admin ${VIA}; sessions of ${who} cleared`);
    console.log(`Password for '${who}' set; '${who}' is an enabled admin. Existing sessions of '${who}' have been logged out.`);
  },
  'mfa-uit'() {
    setSetting('mfa_on', false);
    event('recover', `MFA turned off ${VIA}`);
    console.log('MFA is OFF: only the password is needed now. Turn it back on with: steward recover mfa-on');
  },
  'mfa-aan'() {
    setSetting('mfa_on', true);
    users.clearSessions(db); // a session from the time without MFA never showed a passkey (#358)
    event('recover', `MFA turned on ${VIA}; all sessions cleared`);
    console.log('MFA is on. Everyone has been logged out and logs in again with a passkey.');
  },
  'passkeys-wissen'(name) {
    const u = name ? users.byName(db, name) : null;
    if (name && !u) die(`Unknown user: ${name}`);
    const n = users.clearPasskeys(db, u?.id ?? null);
    if (u) {
      event('recover', `Passkeys (${n}) and sessions of ${u.name} cleared ${VIA}`);
      console.log(`${n} passkey(s) and the sessions of '${u.name}' cleared. Then open enrolment with: steward user passkey-enroll ${u.name}`);
    } else {
      event('recover', `All passkeys (${n}) and sessions cleared ${VIA}`);
      console.log(`${n} passkey(s) and all sessions cleared. Then open enrolment with: steward user passkey-enroll <name>`);
    }
  },
};

function clearSessionsCmd() {
  const n = users.clearSessions(db);
  event('recover', `All sessions (${n}) cleared ${VIA}`);
  console.log(`${n} session(s) cleared.`);
}

const [cmd, sub, arg] = process.argv.slice(2);
// How many words each command takes, itself included.
const WORDS = { status: 1, 'back-up': 2, 'passkey-inschrijven': 3, 'sessies-wissen': 1 };
const RECOVER_WORDS = { wachtwoord: 3, 'mfa-uit': 2, 'mfa-aan': 2, 'passkeys-wissen': 3 };
const words = process.argv.slice(2);
if (own(WORDS, cmd)) atMost(words, WORDS[cmd]);
if (cmd === 'herstel' && own(RECOVER_WORDS, sub)) atMost(words, RECOVER_WORDS[sub]);
if (cmd === 'user') await userCmd(words.slice(1));
else if (cmd === 'status') statusCmd();
else if (cmd === 'back-up') await backupCmd(sub);
else if (cmd === 'passkey-inschrijven') passkeyEnrollCmd(sub, arg);
else if (cmd === 'herstel' && own(RECOVER_COMMANDS, sub)) await RECOVER_COMMANDS[sub](arg);
else if (cmd === 'sessies-wissen') clearSessionsCmd();
else { console.log(HELP); process.exit(cmd ? 1 : 0); }
