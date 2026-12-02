/**
 * `CLIENT_IP_TRUSTED_PROXIES` entries the config tests accept and refuse. The
 * server tests hand the accepted ones to Better Auth, which must take each.
 */
export const TRUSTED_PROXY_ENTRIES = {
  accepted: [
    "10.42.0.0/16",
    "192.0.2.7",
    "2001:db8::/32",
    "2001:db8::/128",
    "fd00::/64",
    "::ffff:10.0.0.0/24",
    "::ffff:10.0.0.1",
  ],
  refused: [
    "10.42.0.0/33",
    "example.com",
    "10.42.0.0/",
    "10.0.0.0/8x",
    "2001:db8::/129",
    "fe80::1%eth0",
    "::ffff:10.0.0.0/104",
    "1:2:3:4:5:ffff:1.2.3.4/64",
    "0.0.0.0/0",
    "10.42.0.0/00",
    "::/0",
    "::ffff:10.0.0.0/0",
  ],
} as const;
