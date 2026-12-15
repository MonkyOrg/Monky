import {
  PUBLIC_IP_INTERFACE_NAME,
  type ServerInviteInfoPayload, type ServerNetworkInterface,
} from '@monky/shared';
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
  return { port: value.port, serverName: value.serverName, networkInterfaces: value.networkInterfaces };
}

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
      return name === PUBLIC_IP_INTERFACE_NAME ? coreText('invite.ifacePublic') : named(coreText('invite.ifaceExternal'));
    case 'vpn': {
      if (lowerName.includes('radmin') || iface.address.startsWith('26.')) return named('Radmin VPN');
      if (lowerName.includes('hamachi') || iface.address.startsWith('25.')) return named('Hamachi VPN');
      if (lowerName.includes('tailscale')) return named('Tailscale');
      if (lowerName.includes('zerotier')) return named('ZeroTier');
      return named(coreText('invite.ifaceVpnGeneric'));
    }
    case 'lan':
      if (/wi-?fi|wlan|wireless/.test(lowerName)) return named(coreText('invite.ifaceLanWifi'));
      if (/ethernet|^eth|^en[ops]?\d/.test(lowerName)) return named(coreText('invite.ifaceLanCable'));
      return named(coreText('invite.ifaceLan'));
  }
}

/** What the person is told about the address they picked: who can reach it and what the server's network needs. */
export function inviteTipKey(choice: { tls: true } | { tls?: false; type: ServerNetworkInterface['type'] | 'custom'; secure?: boolean }): CoreTextKey {
  if (choice.tls) return 'invite.tipTls';
  if (choice.secure) return 'invite.tipSecure';
  switch (choice.type) {
    case 'public': return 'invite.tipPublic';
    case 'vpn': return 'invite.tipVpn';
    case 'lan': return 'invite.tipLan';
    case 'loopback': return 'invite.tipLoopback';
    default: return 'invite.tipCustom';
  }
}
