/**
 * Which hosts a request made on someone else's behalf may reach. Link previews
 * and soundboard downloads fetch URLs that came from the chat, from anyone on
 * the server, outside a page: without an origin and without CORS. They must
 * never reach this device or its local network (#372), and one list serves the
 * desktop and the phone.
 */

type Subnet = readonly [address: string, prefix: number];

const BLOCKED_IPV4: readonly Subnet[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];

/** Only the ones inside 2000::/3, the global unicast block: everything outside it is refused already. */
const BLOCKED_IPV6: readonly Subnet[] = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]];

function parseIpv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4 || !parts.every(part => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return null;
  return parts.map(Number);
}

function parseIpv6(address: string): number[] | null {
  let text = address;
  const dotted = /^(.*:)(\d+\.[\d.]+)$/.exec(address);
  if (dotted) {
    const v4 = parseIpv4(dotted[2]);
    if (!v4) return null;
    text = `${dotted[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = text.split('::').map(half => half ? half.split(':') : []);
  const written = halves.flat();
  if (halves.length > 2 || !written.every(group => /^[\da-f]{1,4}$/i.test(group))) return null;
  const missing = 8 - written.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = halves.length === 1 ? written : [...halves[0], ...Array<string>(missing).fill('0'), ...halves[1]];
  return groups.flatMap(group => {
    const value = Number.parseInt(group, 16);
    return [value >> 8, value & 0xff];
  });
}

function inSubnet(address: number[], subnet: number[], prefix: number): boolean {
  return subnet.every((byte, index) => {
    const bits = Math.min(8, Math.max(0, prefix - index * 8));
    const mask = (0xff << (8 - bits)) & 0xff;
    return (address[index] & mask) === (byte & mask);
  });
}

const parseSubnets = (list: readonly Subnet[], parse: (address: string) => number[] | null) =>
  list.map(([address, prefix]) => ({ bytes: parse(address) ?? [], prefix }));
const blockedIpv4 = parseSubnets(BLOCKED_IPV4, parseIpv4);
const blockedIpv6 = parseSubnets(BLOCKED_IPV6, parseIpv6);

/**
 * A public unicast IP. Loopback, private, link-local, shared, documentation,
 * multicast and reserved ranges are not, and neither is any IPv6 outside the
 * global unicast block: a mapped, translated or tunnelled form could carry a
 * private IPv4.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return !blockedIpv4.some(({ bytes, prefix }) => inSubnet(v4, bytes, prefix));
  const v6 = parseIpv6(address);
  return !!v6 && (v6[0] & 0xe0) === 0x20 && !blockedIpv6.some(({ bytes, prefix }) => inSubnet(v6, bytes, prefix));
}

/** Names that resolve to this device or to the local network by convention. */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  return !host || host === 'localhost' || /\.(?:localhost|local|internal|home\.arpa)$/.test(host);
}

/**
 * Whether a URL host, an IP literal (bracketed or not) or a name, is refused
 * before any lookup. A public-looking name is checked again on the address it
 * resolves to.
 */
export function isLocalHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '');
  return bare.includes(':') || parseIpv4(bare) ? !isPublicAddress(bare) : isLocalHostname(bare);
}
