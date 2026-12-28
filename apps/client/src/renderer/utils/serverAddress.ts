import { ServerTransports, type ServerAddress } from '@monky/client-core';
import { platformSupports } from '../platform/capabilities';

export {
  isIpLiteralHost, isLoopbackHost, normalizeHost, parseServerHostInput, sameServerAddress, serverAddressKey,
  type ServerAddress,
} from '@monky/client-core';

/** How this app reaches each server; a page served over HTTPS dials every other machine over TLS (#858). */
export const serverTransports = new ServerTransports(() => platformSupports('plainRemoteServers'));

/** Records how this app reaches a server; every URL derived from its address follows it. */
export function setServerTransport(server: ServerAddress, secure: boolean): void {
  serverTransports.set(server, secure);
}

/**
 * A page served over HTTPS (the web version) may only open `wss://`, except to
 * this machine (#858), so it dials every other server over TLS.
 */
export function needsSecureConnection(host: string): boolean {
  return serverTransports.needsSecureConnection(host);
}

/**
 * Whether the server is reached over TLS. An address saved without its
 * transport, as the desktop saves every plain one, is not known to lack TLS:
 * on the web it is dialed over TLS, the only way the page can reach it.
 */
export function isSecureServer(server: ServerAddress): boolean {
  return serverTransports.isSecure(server);
}

export function toWsUrl(server: ServerAddress): string {
  return serverTransports.toWsUrl(server);
}

/** Attachments, avatars and the preview come from the same address, over the same transport. */
export function toHttpBase(server: ServerAddress): string {
  return serverTransports.toHttpBase(server);
}

/** Host and port of a server URL; a regex on `//host:port` cannot read IPv6. */
export function parseServerUrl(url: string): ServerAddress | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const secure = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
  const port = Number(parsed.port || (secure ? 443 : 80));
  if (!parsed.hostname || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: parsed.hostname, port };
}
