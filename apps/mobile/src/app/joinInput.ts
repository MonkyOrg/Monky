import { parseServerInviteLink, type ServerInvite } from '@monky/shared';
import { normalizeHost, parseServerHostInput, type ServerAddress } from '@monky/client-core';

/** The default port of a Monky server, as invitations assume it. */
const DEFAULT_PORT = 3000;

export type JoinTarget =
  | { kind: 'address'; address: ServerAddress }
  /** The invitation may carry several addresses; MonkyApp.inviteAddress() finds the one that works from here. */
  | { kind: 'invite'; invite: ServerInvite }
  | { kind: 'invalid'; reason: 'address' | 'invite' };

/**
 * What the person typed in "Address or invitation": an invitation link, or a
 * host with an optional port and scheme (`wss://` asks for TLS).
 */
export function parseJoinInput(text: string): JoinTarget {
  const value = text.trim();
  // Every invitation carries its token after a #, which no address has.
  if (/^monky:/i.test(value) || value.includes('#')) {
    const invite = parseServerInviteLink(value);
    return invite.ok ? { kind: 'invite', invite: invite.invite } : { kind: 'invalid', reason: 'invite' };
  }
  const { host: rest, secure } = parseServerHostInput(value);
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(rest);
  const plain = /^([^:/\s]+)(?::(\d+))?$/.exec(rest);
  const match = bracketed ?? plain;
  if (!match) return { kind: 'invalid', reason: 'address' };
  const host = normalizeHost(match[1]);
  const port = match[2] ? Number(match[2]) : secure ? 443 : DEFAULT_PORT;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return { kind: 'invalid', reason: 'address' };
  return { kind: 'address', address: { host, port, ...(secure !== undefined ? { secure } : {}) } };
}
