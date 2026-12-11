/** A server as saved by the user: the host keeps whatever spelling it was typed with. */
export interface ServerAddress {
  host: string;
  port: number;
  /**
   * Over TLS (`wss://`, `https://`), as behind a reverse proxy. Left out, the
   * address follows what this app knows about it, which is plain by default.
   */
  secure?: boolean;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/** `WS://[::1] ` and `::1` are the same host: no scheme, IPv6 brackets, spaces or capitals. */
export function normalizeHost(host: string): string {
  return host.trim().replace(/^wss?:\/\//i, '').replace(/^\[(.+)\]$/, '$1').toLowerCase();
}

/**
 * Identity of a server, however its address was typed. Favorites and automatic
 * entry persist it, so its format must never change.
 */
export function serverAddressKey(server: ServerAddress): string {
  return JSON.stringify([normalizeHost(server.host), server.port]);
}

/**
 * Splits a typed address into host and transport: `wss://` or `https://` ask
 * for TLS, `ws://` or `http://` for plain, and no scheme leaves it undecided
 * (`secure: undefined`), which connects plain.
 */
export function parseServerHostInput(value: string): { host: string; secure?: boolean } {
  const trimmed = value.trim();
  const scheme = /^(wss|https|ws|http):\/\//i.exec(trimmed);
  if (!scheme) return { host: trimmed };
  return { host: trimmed.slice(scheme[0].length), secure: /^(wss|https)$/i.test(scheme[1]) };
}

export function sameServerAddress(a: ServerAddress, b: ServerAddress): boolean {
  return a.port === b.port && normalizeHost(a.host) === normalizeHost(b.host);
}

/** This machine, where the servers created in the app run. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(normalizeHost(host));
}

/** An IPv4 or IPv6 address written out, as opposed to a name resolved by DNS. */
export function isIpLiteralHost(host: string): boolean {
  const bare = normalizeHost(host);
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(bare) || bare.includes(':');
}

/**
 * Host as written in a URL: IPv6 between brackets. The case is kept, because
 * URLs already persisted (server icons) were built with it.
 */
function urlHost(host: string): string {
  const bare = host.trim().replace(/^(?:wss?|https?):\/\//i, '').replace(/^\[(.+)\]$/, '$1');
  return bare.includes(':') ? `[${bare}]` : bare;
}

/**
 * How this app reaches each server: over TLS or plain. Every URL derived from
 * an address follows it. A platform that may only open `wss://` to other
 * machines (a page served over HTTPS, #858) dials every remote server over TLS.
 */
export class ServerTransports {
  /** Addresses this app reaches over TLS. Kept by the saved servers and by whoever opens a new one. */
  private readonly secureAddresses = new Set<string>();

  constructor(private readonly plainRemoteServers: () => boolean) {}

  /** Records how this app reaches a server; every URL derived from its address follows it. */
  public set(server: ServerAddress, secure: boolean): void {
    if (secure) this.secureAddresses.add(serverAddressKey(server));
    else this.secureAddresses.delete(serverAddressKey(server));
  }

  /** Whether only a secure connection can reach this host from here. */
  public needsSecureConnection(host: string): boolean {
    return !this.plainRemoteServers() && !isLoopbackHost(host);
  }

  /**
   * Whether the server is reached over TLS. An address saved without its
   * transport, as the desktop saves every plain one, is not known to lack TLS:
   * where only TLS is possible, it is dialed over TLS.
   */
  public isSecure(server: ServerAddress): boolean {
    return server.secure ?? (this.secureAddresses.has(serverAddressKey(server)) || this.needsSecureConnection(server.host));
  }

  public toWsUrl(server: ServerAddress): string {
    return `${this.isSecure(server) ? 'wss' : 'ws'}://${urlHost(server.host)}:${server.port}`;
  }

  /** Attachments, avatars and the preview come from the same address, over the same transport. */
  public toHttpBase(server: ServerAddress): string {
    return `${this.isSecure(server) ? 'https' : 'http'}://${urlHost(server.host)}:${server.port}`;
  }
}
