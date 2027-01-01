import {
  MAX_INVITE_DIRECT_HOSTS, PUBLIC_IP_INTERFACE_NAME, serverInviteSchema,
  type ServerInvite, type ServerInviteInfoPayload, type ServerNetworkInterface,
} from '@monky/shared';
import { isIpLiteralHost, isLoopbackHost, normalizeHost, serverAddressKey } from '../address/serverAddress';
import { coreText, type CoreTextKey } from '../i18n/text';

function isNetworkInterface(value: unknown): value is ServerNetworkInterface {
  return !!value && typeof value === 'object'
    && 'name' in value && typeof value.name === 'string'
    && 'address' in value && typeof value.address === 'string'
    && 'description' in value && typeof value.description === 'string'
    && 'family' in value && (value.family === 'IPv4' || value.family === 'IPv6')
    && 'type' in value && (value.type === 'public' || value.type === 'lan' || value.type === 'vpn' || value.type === 'loopback')
    && (!('secure' in value) || value.secure === undefined || value.secure === true);
}

/** The server's answer to "where can people reach you", checked before it is shown. */
export function parseInviteInfo(value: unknown): ServerInviteInfoPayload {
  if (!value || typeof value !== 'object'
    || !('port' in value) || typeof value.port !== 'number' || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535
    || !('serverName' in value) || typeof value.serverName !== 'string'
    || !('networkInterfaces' in value) || !Array.isArray(value.networkInterfaces)
    || !value.networkInterfaces.every(isNetworkInterface)) throw new Error('Invalid server invite information');
  return {
    port: value.port, serverName: value.serverName, networkInterfaces: value.networkInterfaces,
    ...('identityProof' in value && value.identityProof === true ? { identityProof: true as const } : {}),
  };
}

/** The VPN program an adapter belongs to, when its name or address tells. */
function vpnProgram(name: string, address: string): string | null {
  const lowerName = name.toLowerCase();
  if (lowerName.includes('radmin') || address.startsWith('26.')) return 'Radmin VPN';
  if (lowerName.includes('hamachi') || address.startsWith('25.')) return 'Hamachi';
  if (lowerName.includes('tailscale')) return 'Tailscale';
  if (lowerName.includes('zerotier')) return 'ZeroTier';
  return null;
}

/** Adapters of virtual machines and containers: the server lists them as home network, but nobody else is on them. */
const VIRTUAL_ADAPTER = /vethernet|hyper-?v|\bwsl\b|docker|virtualbox|vboxnet|vmware|vmnet|virbr|^br-|^veth/i;

/**
 * The server's `description` is always Portuguese, so the label is rebuilt in
 * the app language from the same name/address hints the server classifies by.
 */
export function describeServerInterface(iface: ServerNetworkInterface): string {
  const name = iface.name;
  const lowerName = name.toLowerCase();
  // Adapter names like "Wi-Fi" or "Radmin VPN" only repeat the label; numbered or custom names still help tell adapters apart.
  const named = (label: string): string => {
    const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
    const nameKey = key(name);
    if (!nameKey || key(label).includes(nameKey) || /^(wifi|ethernet|wlan|wireless)$/.test(nameKey)) return label;
    return coreText('invite.ifaceNamed', { label, name });
  };
  switch (iface.type) {
    case 'loopback':
      return coreText('invite.ifaceLoopback');
    case 'public':
      return name === PUBLIC_IP_INTERFACE_NAME ? coreText('invite.ifacePublic') : named(coreText('invite.ifacePublic'));
    case 'vpn':
      return named(vpnProgram(name, iface.address) ?? coreText('invite.ifaceVpnGeneric'));
    case 'lan':
      if (VIRTUAL_ADAPTER.test(name)) return name;
      if (/wi-?fi|wlan|wireless/.test(lowerName)) return named(coreText('invite.ifaceLanWifi'));
      if (/ethernet|^eth|^en[ops]?\d/.test(lowerName)) return named(coreText('invite.ifaceLanCable'));
      return named(coreText('invite.ifaceLan'));
  }
}

export type InviteAddressKind = 'public' | 'vpn' | 'lan' | 'virtual' | 'loopback' | 'custom';

/** One address an invitation may carry. The person sees them only in the advanced options. */
export interface InviteAddress {
  /** `serverAddressKey` of the address. */
  id: string;
  host: string;
  port: number;
  kind: InviteAddressKind;
  /** Reached over TLS: this connection's proxy, or the server's automatic certificate. */
  secure: boolean;
  /** The one this app is connected through now, so it is known to work. */
  connected: boolean;
  label: string;
  /** The VPN program, when known, to say who the address is for. */
  vpn: string | null;
  included: boolean;
}

export interface InviteSource {
  /** `null` when the server could not tell where it is reached. */
  info: ServerInviteInfoPayload | null;
  /** How this app is connected to the server. */
  connection: { host: string; port: number; secure: boolean };
}

/** The port the server itself listens on; behind a proxy, not the one of this connection. */
export const inviteServerPort = ({ info, connection }: InviteSource): number => info?.port ?? connection.port;

/**
 * Whether an invitation can carry several addresses: the server must prove its
 * identity before anything is sent to it, and the app must know which one to expect.
 */
export function inviteTakesSeveralAddresses(info: ServerInviteInfoPayload | null, serverKey: string | undefined): boolean {
  return info?.identityProof === true && serverKey !== undefined;
}

/** What an address typed by a person is, judged by the address alone. */
function kindOfHost(host: string): Exclude<InviteAddressKind, 'virtual' | 'custom'> {
  const bare = normalizeHost(host);
  if (isLoopbackHost(bare)) return 'loopback';
  if (/^2[56]\./.test(bare) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(bare) || bare.endsWith('.ts.net')) return 'vpn';
  if (/^(10|192\.168|172\.(1[6-9]|2\d|3[01])|169\.254)\./.test(bare) || /^f[cde]/.test(bare) && bare.includes(':')) return 'lan';
  return !isIpLiteralHost(bare) && (!bare.includes('.') || bare.endsWith('.local')) ? 'lan' : 'public';
}

const KIND_LABELS = {
  public: 'invite.ifacePublic', vpn: 'invite.ifaceVpnGeneric', lan: 'invite.ifaceLan', loopback: 'invite.ifaceLoopback',
} as const satisfies Record<ReturnType<typeof kindOfHost>, CoreTextKey>;

const LIST_ORDER: readonly InviteAddressKind[] = ['public', 'vpn', 'lan', 'virtual', 'loopback', 'custom'];

/**
 * The best address goes as the invitation's own, the one apps that predate the
 * others use: secure first (the only one the web version reaches), then what
 * the person added, what is known to work, and what reaches the most people.
 */
function rank(address: InviteAddress, serverPort: number): number {
  // The others are plain and share the server's port, so an address with its own port or TLS proxy can only be the main one.
  if (address.port !== serverPort) return 0;
  if (address.secure) return address.connected ? 1 : 2;
  if (address.kind === 'custom') return 3;
  if (address.connected && (address.kind === 'public' || address.kind === 'vpn')) return 4;
  return 5 + LIST_ORDER.indexOf(address.kind);
}

const ranked = (addresses: readonly InviteAddress[], serverPort: number): InviteAddress[] =>
  [...addresses].sort((a, b) => rank(a, serverPort) - rank(b, serverPort));

/** Keeps on the best ones that fit an invitation; with none suggested, the best of all. */
function withDefaults(addresses: readonly InviteAddress[], serverPort: number, several: boolean): InviteAddress[] {
  const suggested = addresses.filter(address => address.included);
  const limit = several && suggested.length ? 1 + MAX_INVITE_DIRECT_HOSTS : 1;
  const on = new Set(ranked(suggested.length ? suggested : addresses, serverPort).slice(0, limit));
  return addresses.map(address => ({ ...address, included: on.has(address) }));
}

/**
 * Every address the server may be reached at, with the useful ones switched
 * on: internet, VPN and home network. When this app itself came through the
 * internet, that address already serves everyone, and the others would only
 * tell strangers the server's own addresses.
 */
export function inviteAddresses(source: InviteSource, several: boolean): InviteAddress[] {
  const { info, connection } = source;
  const serverPort = inviteServerPort(source);
  const connectedKind = kindOfHost(connection.host);
  const addresses: InviteAddress[] = [];
  const add = (address: Omit<InviteAddress, 'id' | 'included'>): void => {
    const id = serverAddressKey(address);
    const known = addresses.find(other => other.id === id);
    if (known) {
      known.secure ||= address.secure;
      known.connected ||= address.connected;
    } else addresses.push({ ...address, id, included: false });
  };
  for (const iface of info?.networkInterfaces ?? []) {
    // An adapter without a network gives itself one of these; nobody reaches it.
    if (iface.address.startsWith('169.254.')) continue;
    add({
      host: iface.address, port: serverPort, secure: iface.secure === true, connected: false,
      kind: iface.type === 'lan' && VIRTUAL_ADAPTER.test(iface.name) ? 'virtual' : iface.type,
      label: describeServerInterface(iface), vpn: iface.type === 'vpn' ? vpnProgram(iface.name, iface.address) : null,
    });
  }
  // A domain, a proxy or a VPS's address is not on any adapter of the server.
  if (connectedKind !== 'loopback' || !addresses.length) {
    add({
      host: normalizeHost(connection.host), port: connection.port, kind: connectedKind, secure: connection.secure, connected: true,
      label: coreText(KIND_LABELS[connectedKind]), vpn: connectedKind === 'vpn' ? vpnProgram('', connection.host) : null,
    });
  }
  const connected = addresses.find(address => address.connected);
  const overInternet = connected?.kind === 'public';
  for (const address of addresses) {
    address.included = address === connected ? address.kind !== 'loopback'
      : !overInternet && (address.kind === 'public' || address.kind === 'vpn' || address.kind === 'lan');
  }
  addresses.sort((a, b) => LIST_ORDER.indexOf(a.kind) - LIST_ORDER.indexOf(b.kind));
  return withDefaults(addresses, serverPort, several);
}

/** Switches one address on or off; where the invitation takes only one, picking it replaces the other. */
export function setInviteAddress(addresses: readonly InviteAddress[], id: string, included: boolean, several: boolean): InviteAddress[] {
  return addresses.map(address => address.id === id ? { ...address, included } : several ? address : { ...address, included: false });
}

/** Adds an address the person typed, or switches on the one already listed. `null` when it is not an IP or a domain. */
export function addInviteAddress(addresses: readonly InviteAddress[], typed: string, serverPort: number, several: boolean): InviteAddress[] | null {
  const value = typed.trim();
  // `host:8080` or a pasted link: the port is the server's and a scheme says nothing here.
  if (/:\/\//.test(value) || /^[^:[\]]+:\d*$/.test(value) || /\]:/.test(value)) return null;
  const parsed = serverInviteSchema.safeParse({ v: 1, host: value, port: serverPort });
  if (!parsed.success) return null;
  const host = normalizeHost(parsed.data.host);
  const id = serverAddressKey({ host, port: serverPort });
  const known = addresses.some(address => address.id === id);
  const added: InviteAddress = {
    id, host, port: serverPort, kind: 'custom', secure: false, connected: false, label: coreText('invite.ifaceCustom'), vpn: null, included: true,
  };
  return setInviteAddress(known ? addresses : [...addresses, added], id, true, several);
}

export type InviteAudienceKind = 'home' | 'vpn' | 'internet' | 'virtual' | 'loopback' | 'custom';

/** Who gets in with the invitation, in the words of the person inviting. */
export interface InviteAudience {
  kind: InviteAudienceKind;
  title: string;
  hint: string;
  /** The server's router must let the port in; the app links to how. */
  needsOpenPort: boolean;
}

/** The address as people read it: over TLS it says so, and a port of its own is shown. */
export function inviteAddressText({ host, port, secure, connected }: InviteAddress): string {
  const shown = host.includes(':') ? `[${host}]` : host;
  return secure ? `wss://${shown}${connected && port !== 443 ? `:${port}` : ''}` : shown;
}

export function inviteAudience(addresses: readonly InviteAddress[]): InviteAudience[] {
  const audience: InviteAudience[] = [];
  const on = (kind: InviteAddressKind): InviteAddress[] => addresses.filter(address => address.included && address.kind === kind);
  const add = (kind: InviteAudienceKind, title: string, hint: string, needsOpenPort = false): void => {
    audience.push({ kind, title, hint, needsOpenPort });
  };
  if (on('lan').length) add('home', coreText('invite.audienceHome'), coreText('invite.audienceHomeHint'));
  const vpn = on('vpn');
  if (vpn.length) {
    const names = [...new Set(vpn.flatMap(address => address.vpn ?? []))].join(coreText('invite.audienceVpnOr'));
    if (names) add('vpn', coreText('invite.audienceVpn', { names }), coreText('invite.audienceVpnHint'));
    else add('vpn', coreText('invite.audienceVpnAny'), coreText('invite.audienceVpnAnyHint'));
  }
  const internet = on('public');
  if (internet.length) {
    const connected = internet.find(address => address.connected);
    const secure = internet.find(address => address.secure);
    const title = coreText('invite.audienceInternet');
    if (connected) add('internet', title, coreText(connected.secure ? 'invite.audienceInternetProxyHint' : 'invite.audienceInternetConnectedHint'));
    else if (secure) add('internet', title, coreText('invite.audienceInternetSecureHint', { port: secure.port }), true);
    else add('internet', title, coreText('invite.audienceInternetHint', { port: internet[0].port }), true);
  }
  for (const { host } of on('custom')) add('custom', coreText('invite.audienceCustom', { host }), coreText('invite.audienceCustomHint'));
  if (on('virtual').length) add('virtual', coreText('invite.audienceVirtual'), coreText('invite.audienceVirtualHint'));
  if (on('loopback').length) add('loopback', coreText('invite.audienceLoopback'), coreText('invite.audienceLoopbackHint'));
  return audience;
}

export type InviteDraft = { ok: true; invite: ServerInvite } | { ok: false; reason: 'none' | 'too-many' };

/** The invitation carrying the addresses switched on: the best as its own and the rest beside it. */
export function draftServerInvite({ name, addresses, serverPort, password, serverKey }: {
  name: string; addresses: readonly InviteAddress[]; serverPort: number; password?: string; serverKey?: string;
}): InviteDraft {
  const [main, ...rest] = ranked(addresses.filter(address => address.included), serverPort);
  if (!main) return { ok: false, reason: 'none' };
  const hosts = [...new Set(rest.map(address => address.host))].filter(host => host !== main.host || main.port !== serverPort);
  const invite = serverInviteSchema.parse({
    v: 1, ...(name ? { name } : {}), host: main.host, port: main.port,
    ...(main.secure ? { tls: true as const } : {}),
    ...(password ? { password } : {}),
    ...(serverKey ? { serverKey } : {}),
  });
  if (!hosts.length) return { ok: true, invite };
  const parsed = serverInviteSchema.safeParse({ ...invite, direct: { port: serverPort, hosts } });
  return parsed.success ? { ok: true, invite: parsed.data } : { ok: false, reason: 'too-many' };
}
