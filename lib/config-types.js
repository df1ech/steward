// The value types of the configuration (lib/config-schema.js names one per key): each checks a value, returns it (sometimes in a
// fixed form) and throws a TypeError that says what was expected.
import net from 'node:net';
import path from 'node:path';
import { httpUrl } from './config-rules.js';
import { FAMILIES } from './model-catalog.js';
import { EFFORTS } from '../public/js/shared-values.js';

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))*$/i;
export const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ()._-]{0,39}$/u;
const REPO = /^[\w.-]{1,64}\/[\w.-]{1,64}$/; // nosemgrep: regex_dos — anchored, bounded
const USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const isIp = (s) => net.isIP(s) !== 0;

function fail(msg) { throw new TypeError(msg); }
const TYPES = {
  str: (v) => (typeof v === 'string' ? v : fail('expected a string')),
  bool: (v) => (typeof v === 'boolean' ? v : fail('expected true or false')),
  int: (v) => (Number.isInteger(v) ? v : fail('expected an integer')),
  port: (v) => (Number.isInteger(v) && v >= 1 && v <= 65535 ? v : fail('expected a port number 1-65535')),
  margin: (v) => (v === 0 ? v : TYPES.fraction(v)),
  fraction: (v) => (typeof v === 'number' && v > 0 && v <= 1 ? v : fail('expected a number above 0 and at most 1')),
  ip: (v) => (typeof v === 'string' && isIp(v) ? v : fail('expected an IP address')),
  cidr: (v) => {
    const m = typeof v === 'string' ? /^([^/]+)\/(\d{1,3})$/.exec(v) : null;
    if (!m || !net.isIPv4(m[1]) || Number(m[2]) > 32) fail('expected an IPv4 network like 192.0.2.0/24');
    return v;
  },
  url: httpUrl,
  link: (v) => (v === '' ? v : httpUrl(v)), // '' = switched off
  path: (v) => (typeof v === 'string' && (path.isAbsolute(v) || /^~(\/|$)/.test(v)) && !v.split('/').includes('..') ? v : fail('expected an absolute path or ~/…')),
  repo: (v) => (typeof v === 'string' && REPO.test(v) ? v : fail('expected owner/name')),
  id: (v) => (typeof v === 'string' && ID.test(v) ? v : fail('expected an id: lower case, digits, - and _, at most 40')),
  name: (v) => (typeof v === 'string' && NAME.test(v) ? v : fail('expected a name of at most 40 letters, digits, spaces and ()._-')),
  hostname: (v) => (typeof v === 'string' && HOSTNAME.test(v) ? v.toLowerCase() : fail('expected a host name')),
  fqdn: (v) => { const h = String(TYPES.hostname(v)); return h.includes('.') && !isIp(h) ? h : fail('expected a full host name like push.example.com'); },
  // "family/effort": the family's current model of the catalog (lib/model-catalog.js), so a new version needs no change here.
  modelChoice: (v) => {
    const [family, effort, ...more] = typeof v === 'string' ? v.split('/') : [];
    return FAMILIES.includes(family) && EFFORTS.includes(effort) && !more.length ? v : fail(`expected family/effort like sonnet/medium: ${FAMILIES.join(', ')} with ${EFFORTS.join(', ')}`);
  },
  user: (v) => (typeof v === 'string' && USER.test(v) ? v : fail('expected a user name')),
  regex: (v) => { if (typeof v !== 'string') fail('expected a regular expression'); try { new RegExp(v.replaceAll('{self.ct_id}', '0'), 'i'); } catch (e) { fail(`invalid regular expression: ${e.message}`); } return v; },
  datetime: (v) => { const t = v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : fail('expected a date-time like 2026-01-01T00:00:00Z'); },
  locale: (v) => { try { return typeof v === 'string' && Intl.getCanonicalLocales(v).length === 1 ? Intl.getCanonicalLocales(v)[0] : fail('expected a locale like en-GB'); } catch { return fail('expected a locale like en-GB'); } },
  timezone: (v) => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return v; } catch { return fail('expected a time zone like Europe/Amsterdam'); } },
  hhmm: (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fail('expected a time HH:MM')),
};
export const list = (t) => ({ list: t });
export const oneOf = (...values) => ({ oneOf: values });
// An integer with limits (#471): 0 or less stops a feature silently, a timer above 2^31 ms fires at once.
export const intIn = (min, max) => ({ int: [min, max] });
export const textTo = (max) => ({ text: max });

// A leaf: [type, default]. A default that is a function gets the (partly built) config and computes the value.
// null = not configured (the feature that needs it is off, or the key is required, see missingProblems).
export const leaf = (type, def = null) => ({ leaf: true, type, def });

export function checkValue(type, v) {
  if (typeof type === 'string') return TYPES[type](v);
  if (type.int) return Number.isInteger(v) && v >= type.int[0] && v <= type.int[1] ? v : fail(`expected an integer from ${type.int[0]} to ${type.int[1]}`);
  if (type.text) return typeof v === 'string' && v.length <= type.text && !/[\r\n]/.test(v) ? v : fail(`expected one line of text of at most ${type.text} characters`);
  if (type.oneOf) return type.oneOf.includes(v) ? v : fail(`expected one of ${type.oneOf.join(', ')}`);
  if (!Array.isArray(v)) fail('expected a list');
  return v.map((x, i) => { try { return checkValue(type.list, x); } catch (e) { return fail(`item ${i + 1}: ${e.message}`); } });
}
