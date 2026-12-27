// Origin of a connection: only the networks in network.lan_cidrs and network.vpn_cidrs may get in.
import { config } from './config.js';

// There is no proxy in front of the app, so the address of the socket is the real address.

// Strict dotted decimal, the same octet rule as the config check of the CIDRs: Number() alone would also take ' 192',
// '0xc0' or '1e2' as an octet.
const OCTET = /^(25[0-5]|2[0-4]\d|1?\d?\d)$/;
function ipToNumber(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4 || !parts.every((x) => OCTET.test(x))) return null;
  const d = parts.map(Number);
  return ((d[0] << 24) >>> 0) + (d[1] << 16) + (d[2] << 8) + d[3];
}

function inside(ip, cidr) {
  const [network, len] = cidr.split('/');
  const bits = Number(len);
  const a = ipToNumber(ip), b = ipToNumber(network);
  if (a === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

export function pure(ip) {
  return String(ip || '').replace(/^::ffff:/, '');
}

// 'lan' = network.lan_cidrs, 'wg' = network.vpn_cidrs, 'local' = the container itself, otherwise null.
export function origin(ipRaw) {
  const ip = pure(ipRaw);
  if (ip === '127.0.0.1' || ip === '::1') return 'local';
  if (config.network.lan_cidrs.some((c) => inside(ip, c))) return 'lan';
  if (config.network.vpn_cidrs.some((c) => inside(ip, c))) return 'wg';
  return null;
}

export const NETWORKNAME = { lan: config.network.lan_name, wg: config.network.vpn_name, local: 'the container itself' }; // keys are what origin() returns
