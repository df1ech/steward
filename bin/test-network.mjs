#!/usr/bin/env node
// lib/network.js decides which addresses get in at all: loopback, network.lan_cidrs and network.vpn_cidrs, nothing
// else (also not a malformed address, an IPv6 address outside loopback, or a neighbour network).
// Usage: node bin/test-network.mjs   (fixture config: LAN 192.0.2.0/24, VPN 198.51.100.0/24)
import './fixtures/env.mjs';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const { origin, pure } = await import('../lib/network.js');

const CASES = [
  ['127.0.0.1', 'local'], ['::1', 'local'], ['::ffff:127.0.0.1', 'local'],
  ['192.0.2.1', 'lan'], ['192.0.2.255', 'lan'], ['::ffff:192.0.2.40', 'lan'],
  ['198.51.100.7', 'wg'],
  ['192.0.3.1', null], ['192.0.1.255', null], ['203.0.113.5', null], ['198.51.101.1', null], ['0.0.0.0', null],
  ['192.0.2', null], ['192.0.2.1.5', null], ['192.0.2.256', null], ['192.0.2.-1', null], ['', null], [undefined, null],
  ['fe80::1', null], ['2001:db8::1', null], ['127.0.0.2', null], ['localhost', null], [' 192.0.2.1', null], ['0xc0.0.2.1', null], ['192.0.2.1e0', null],
  ['192.0.02.1', 'lan'], // leading zeros are decimal, as the config check accepts them in a CIDR
];
for (const [ip, want] of CASES) ok(origin(ip) === want, `${JSON.stringify(ip)} → ${want}`, origin(ip) === want ? '' : `got ${origin(ip)}`);
ok(pure('::ffff:192.0.2.1') === '192.0.2.1' && pure(null) === '', 'pure() strips the IPv4-mapped prefix and copes with null');
done();
