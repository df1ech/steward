// The settings a command finds in its environment (#665). Nearly every program reads some, and a few of those decide where
// it goes (HOSTALIASES, CURL_HOME, the host list of a site tool) or what it runs. Which ones do is not known for every
// program, so it is the other way round: a setting that is not on the short list here makes a target that would be certain
// uncertain. What lib/target/commands.js reads the value of (a proxy, a host, a program) is judged there.
import path from 'node:path';
import { config } from '../config.js';
import { rootFolder, searchFolder } from './planted.js';
import { readPrefixes } from './prefixes.js';
import { baseName, takeRedirections } from './shell.js';

export const PROXY_SETTING = /^(?:https?|ftp|all|rsync)_proxy$/i;
export const HOST_SETTING = /^(?:DOCKER_HOST|CONTAINER_HOST|PGHOST|MYSQL_HOST|REDIS_HOST|LIBVIRT_DEFAULT_URI|KUBERNETES_MASTER|RSYNC_PROXY)$/;
export const PROGRAM_SETTING = /^(?:GIT_(?:SSH(?:_COMMAND)?|PROXY_COMMAND|EXTERNAL_DIFF|PAGER|EDITOR|SEQUENCE_EDITOR|ASKPASS)|RSYNC_RSH|RSYNC_CONNECT_PROG|CVS_RSH|(?:SSH|SUDO)_ASKPASS|(?:MAN|SYSTEMD_)?PAGER|EDITOR|VISUAL|BROWSER|LESSOPEN|PROMPT_COMMAND)$/;
export const SCRIPT_SETTING = /^(?:BASH_ENV|ENV)$/;
export const GIT_SETTING = /^GIT_CONFIG_(?:KEY_\d+|PARAMETERS)$/;
const JUDGED = [PROXY_SETTING, HOST_SETTING, PROGRAM_SETTING, SCRIPT_SETTING, GIT_SETTING];
// How it looks, in which language, what time it is there, whether it asks, a password, who a commit is from: never where a
// command goes or what it runs.
const HARMLESS = /^(?:LC_\w+|LANG|LANGUAGE|TZ|TERM|COLORTERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|CLICOLOR(?:_FORCE)?|DEBIAN_FRONTEND|NEEDRESTART_MODE|CI|no_proxy|NO_PROXY|SSHPASS|PYTHON(?:UNBUFFERED|DONTWRITEBYTECODE|IOENCODING|UTF8)|NODE_NO_WARNINGS|GIT_TERMINAL_PROMPT|GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE))$/;
// The same for tools of the site itself; HT_BROWSER_TEST_DIR of homelab-tools is the folder for the output of a test.
const OF_THE_SITE = new Set(config.target_check.harmless_settings);

const nameOf = (word) => /^\w+(?=\+?=|$)/.exec(word)?.[0]; // nosemgrep: regex_dos — anchored, on one shell word
// NAME=value, or a bare NAME that is exported (its value was judged where it was set, if that was known).
export function unknownSetting(word) {
  const name = nameOf(word);
  if (name === undefined) return true; // $x, $(…): it only shows when it runs
  if (name === 'PATH') return word.includes('=') && !knownPath(word.slice(word.indexOf('=') + 1));
  return !HARMLESS.test(name) && !OF_THE_SITE.has(name) && !JUDGED.some((re) => re.test(name)); // nosemgrep: regex_dos — anchored literals
}
// Folders where only root can put a program, or that are searched already (lib/target/planted.js looks at those).
const knownPath = (value) => value.split(':').every((dir) => /^\$(?:PATH|\{PATH\})$/.test(dir) || (path.isAbsolute(dir) && (searchFolder(dir) || rootFolder(dir)))); // nosemgrep: regex_dos — anchored literals

// Does this part leave such a setting behind for the commands after it? A plain NAME=value only does when the name is in the
// environment already.
const isExported = (word) => { const name = nameOf(word); return name !== undefined && (name === 'HOME' || name === 'PATH' || Object.hasOwn(process.env, name)); };
const DECLARES = /^(?:declare|typeset|local|readonly)$/;
export function leavesSetting(part) {
  const { words } = takeRedirections(part), { at, assignments } = readPrefixes(words), c = baseName(words[at] ?? ''), a = words.slice(at + 1);
  if (at >= words.length) return assignments.some((x) => isExported(x) && unknownSetting(x));
  if (c === 'set') return a.some((x) => /^-\w*a/.test(x) || x === 'allexport'); // from here on every name is exported; nosemgrep: regex_dos — anchored
  if (c === 'export') return !a.includes('-n') && a.some((x) => !/^-[fp]+$/.test(x) && unknownSetting(x)); // nosemgrep: regex_dos — anchored
  if (DECLARES.test(c)) return a.some((x) => /^-\w*x/.test(x)) && a.some((x) => !/^[-+]/.test(x) && unknownSetting(x)); // nosemgrep: regex_dos — anchored
  return writtenBy(c, a).some((x) => isExported(x) && unknownSetting(`${x}=`));
}
// The names that read x, for x in …, printf -v x … give a value.
function writtenBy(c, a) {
  if (c === 'for' || c === 'select') return a.slice(0, 1);
  if (c === 'printf') return a.filter((_, i) => a[i - 1] === '-v');
  return /^(?:read|mapfile|readarray|getopts)$/.test(c) ? a : []; // nosemgrep: regex_dos — anchored literals
}
// systemd-run --setenv=NAME=value, -ENAME=value, --property=Environment=…: a launcher that sets it for what it starts.
const LAUNCHER_SETTING = /^(?:--(?:setenv|env)=|-[Ee])(\w+=.*)$/s;
export const launcherSets = (a) => a.some((x) => { const found = LAUNCHER_SETTING.exec(x); return found ? unknownSetting(found[1]) : /^(?:-p|--property=)Environment/.test(x); }); // nosemgrep: regex_dos — anchored, on one shell word
