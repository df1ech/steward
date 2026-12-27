// Passwords: scrypt from node:crypto, no external module.
import crypto from 'node:crypto';

const N = 2 ** 15, R = 8, P = 1, LEN = 64;
const MAXMEM = 128 * N * R * 2;

function scrypt(password, salt, n = N, r = R, p = P) {
  return new Promise((ok, error) =>
    crypto.scrypt(password, salt, LEN, { N: n, r, p, maxmem: MAXMEM }, (e, k) => (e ? error(e) : ok(k))));
}

export async function makeHash(password) {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(password, salt);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${h.toString('base64')}`;
}

// Always compute for the same time, even if the user does not exist.
const FAKE = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(LEN).toString('base64');

export async function matches(password, saved) {
  const [, n, r, p, salt, hash] = (saved || FAKE).split('$');
  const h = await scrypt(String(password), Buffer.from(salt, 'base64'), +n, +r, +p);
  const expected = Buffer.from(hash, 'base64');
  return h.length === expected.length && crypto.timingSafeEqual(h, expected) && Boolean(saved);
}
