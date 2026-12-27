// Rules of the configuration that need none of its values (lib/config.js uses them): which of an old and a new folder is
// used, what `config show` hides and whether a notification channel can work.
import fs from 'node:fs';
import { mask as maskText, maskArgs } from './mask.js';
import path from 'node:path';

// An old install's Dutch-named folder stays in use while the English one does not exist. With both there the old one is
// kept unless it is empty and the new one is not, so that creating a folder never moves the plans silently (#472).
export const bothExist = new WeakMap(); // config being built -> [{ chosen, other }]
const isEmpty = (p) => { try { const st = fs.statSync(p); return st.isDirectory() ? !fs.readdirSync(p).length : st.size === 0; } catch { return false; } };
export const preferExisting = (fresh, old) => (c) => {
  const a = fresh(c), b = old(c);
  if (!fs.existsSync(b)) return a;
  if (!fs.existsSync(a)) return b;
  const chosen = isEmpty(b) && !isEmpty(a) ? a : b;
  if (!bothExist.has(c)) bothExist.set(c, []);
  bothExist.get(c).push({ chosen, other: chosen === a ? b : a, key: null });
  return chosen;
};
const SECRET_KEY = /token|secret|password|passwd/i;
// The user part and the query values of every URL in a text: both often carry a password or token (#630).
const URL_USER = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/?#"']*@/gi;
const QUERY_VALUE = /([?&][^\s=&#"']{0,200}=)[^\s&#"']*/g;
// An argument that is named as a secret inside a longer text (memory.command = "/x --api-token=abc"), whatever its value.
const NAMED_ARG = /((?:^|[\s"'])--?[\w.-]{0,60}(?:token|key|secret|password|passwd|passphrase|pass|auth)(?:=|\s+))(?!-)("[^"]*"|'[^']*'|[^\s"']+)/gi;
const maskValue = (text) => maskText(text.replace(URL_USER, '$1***@').replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s"']*/gi, (u) => u.replace(QUERY_VALUE, '$1***')).replace(NAMED_ARG, '$1***'));
// The address of a notification channel is often a key itself (a webhook, an ntfy topic): only where it goes is shown.
const CHANNEL_URL = /^notify\.channels\.[^.]+\.url$/;
const hostOf = (text) => { try { const u = new URL(text); return `${u.protocol}//${u.host}${u.pathname + u.search + u.hash === '/' ? '' : '/***'}`; } catch { return '***'; } };
// Masks values of secret-looking keys and secrets inside URLs and arguments; *_credential, *_file and *_dir name a secret,
// they do not hold one, *_globs and *_patterns are paths to protect, and a number is a limit.
export const mask = (key, v) => {
  if (typeof v === 'number' || typeof v === 'boolean' || v == null) return v;
  if (SECRET_KEY.test(key.split('.').pop()) && !/_(credential|file|dir|globs|patterns)$/.test(key)) return '***'; // nosemgrep: regex_dos — literal words on a key name
  if (typeof v === 'string') return CHANNEL_URL.test(key) ? hostOf(v) : maskValue(v); // nosemgrep: regex_dos — anchored, one class
  // As the arguments of one command, so that a secret behind its name (["--api-token", "abc"]) goes too.
  if (!Array.isArray(v)) return v;
  const args = v.some((x) => typeof x === 'string' && x.startsWith('-')) ? maskArgs(v.map((x) => (typeof x === 'string' ? x : ''))) : v;
  return v.map((x, i) => (typeof x === 'string' ? maskValue(args[i]) : x));
};
// Notification channel presets (lib/push-channels.js). ntfy also works with a public topic, so it needs no credential.
const PRESETS = ['ntfy', 'telegram', 'gotify', 'json-webhook'];
const NEEDS_CREDENTIAL = new Set(['telegram', 'gotify', 'json-webhook']);
// Why a notification channel cannot work, or null. Without reading the secret itself; `usable` = the credential states
// that are good enough (the server must read it, `config check` may run as another user).
export function channelProblem(ch, state, usable = ['present']) {
  if (!PRESETS.includes(ch.preset)) return 'no preset';
  if (ch.preset !== 'telegram' && !ch.url) return 'no url';
  if (ch.preset === 'telegram' && !ch.chat_id) return 'no chat_id';
  if (NEEDS_CREDENTIAL.has(ch.preset) && (!ch.credential || !usable.includes(state(ch.credential)))) return 'credential missing';
  return null;
}

// Edit distance (insert, delete, replace, swap of neighbours) for the "did you mean" hint.
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
export function suggest(key, known) {
  const near = known.filter((k) => distance(key, k) <= 2 || k.startsWith(key) || key.startsWith(k));
  return near.length ? ` (did you mean ${near.slice(0, 3).join(', ')}?)` : '';
}

// Warnings of `config check` for enabled channels that send nothing (#629). `state` = the state of a credential.
export function channelLines(channels, state) {
  return Object.entries(channels ?? {}).flatMap(([id, ch]) => {
    const why = ch.enabled ? channelProblem(ch, state, ['present', 'unreadable']) : null;
    return why ? [`warning: notify.channels.${id}: ${why}, this channel sends nothing`] : [];
  });
}

// An IPv6 address needs brackets in a URL (#637).
export const llmUrl = (host) => (host ? `http://${host.includes(':') ? `[${host}]` : host}:8080` : null);

// An http(s) address without trailing slashes; throws for anything else.
export function httpUrl(v) {
  let u;
  try { u = new URL(v); } catch { throw new TypeError('expected a URL'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new TypeError('expected an http or https URL');
  return String(v).replace(/\/+$/, '');
}

// The web address of the "repository" field of a package.json, '' without one: npm also allows the short form owner/name
// for GitHub, an object with a url, and git+https://….git.
export function repositoryUrl(repository) {
  const text = String((typeof repository === 'string' ? repository : repository?.url) || '').trim();
  const short = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(text);
  try { return httpUrl(short ? `https://github.com/${short[1]}` : text.replace(/^git\+/, '')).replace(/\.git$/, ''); } catch { return ''; }
}
// Where the source of this copy of Steward is, unless ui.source_url says otherwise.
export function packageRepository() {
  try { return repositoryUrl(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).repository); } catch { return ''; }
}

// The file layers of a config folder in order: steward.toml, targets.toml, conf.d/*.toml.
export function layerFiles(dir, problems) {
  const drop = path.join(dir, 'conf.d');
  let dropIns = [];
  // No conf.d is fine; one that cannot be read would silently switch drop-in settings off (#730).
  try { dropIns = fs.readdirSync(drop).filter((f) => f.endsWith('.toml') && !f.startsWith('.')).sort(); }
  catch (e) { if (e.code !== 'ENOENT') problems.push({ level: 'error', source: drop, key: '', msg: `cannot read (${e.code || e.message})` }); }
  return [path.join(dir, 'steward.toml'), path.join(dir, 'targets.toml'), ...dropIns.map((f) => path.join(dir, 'conf.d', f))];
}
