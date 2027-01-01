import { parseServerInviteLink, type ServerInvite } from '@monky/shared';
import type { ServerAddress } from '../address/serverAddress';
import { coreText } from '../i18n/text';

/**
 * Invitation links carry the whole server address after `#`, which the docs
 * site never receives. Fetching its preview could only return the generic
 * page card, so the chat decodes the link locally and shows the server itself.
 */
export function serverInviteFromLink(url: string | null | undefined): ServerInvite | null {
  if (!url) return null;
  const result = parseServerInviteLink(url);
  return result.ok ? result.invite : null;
}

/** What an invitation shows in the chat. */
export interface InviteCard {
  heading: string;
  name: string;
  /** As the person would type it. The name is chosen by whoever made the link, so the address always shows next to it. */
  address: string;
  /** Stands for the server's picture. */
  initial: string;
  action: string;
  actionLabel: string;
}

function inviteName(invite: ServerInvite): string {
  return invite.name?.trim() || invite.host;
}

export function inviteCard(invite: ServerInvite, sent: boolean): InviteCard {
  const name = inviteName(invite);
  const target = invite.eventId ? 'Event' : invite.channelId ? 'Channel' : '';
  return {
    heading: coreText(`invite.card${target}${sent ? 'Sent' : 'Received'}`),
    name,
    address: inviteAddress(invite),
    initial: (name.match(/[\p{L}\p{N}]/u)?.[0] ?? Array.from(name)[0] ?? '?').toUpperCase(),
    action: coreText(invite.channelId ? 'invite.cardOpenChannel' : 'invite.cardJoin'),
    actionLabel: coreText(invite.channelId ? 'invite.cardOpenChannelLabel' : 'invite.cardJoinLabel', { name }),
  };
}

/** The shorter version above the text box, before the message is sent. */
export function inviteComposeCard(invite: ServerInvite): Pick<InviteCard, 'heading' | 'name' | 'address'> {
  return {
    heading: coreText(invite.eventId ? 'invite.cardComposeEvent' : invite.channelId ? 'invite.cardComposeChannel' : 'invite.cardCompose'),
    name: inviteName(invite),
    address: inviteAddress(invite),
  };
}

function inviteAddress(invite: ServerInvite): string {
  return `${invite.tls ? 'wss://' : ''}${invite.host}:${invite.port}`;
}

/** The servers this app has: the ones signed in to and the saved ones. */
export interface InviteServers<Session extends ServerAddress, Saved extends ServerAddress & { serverKey?: string }> {
  sessions: readonly Session[];
  saved: readonly Saved[];
  sessionAt(address: ServerAddress): Session | undefined;
  savedAt(address: ServerAddress): Saved | undefined;
  /** The key this app expects of the server at an address. */
  pinnedKey(address: ServerAddress): string | undefined;
}

/**
 * The server a channel link points at, when this app already has it. Its key
 * names the server wherever this app reaches it (the person who copied the link
 * may have used another address); without a key, only the same address counts,
 * and a key other than the one pinned there goes through the join review.
 */
export function knownInviteServer<Session extends ServerAddress, Saved extends ServerAddress & { serverKey?: string }>(
  invite: ServerInvite, servers: InviteServers<Session, Saved>,
): { session?: Session; saved?: Saved } | null {
  if (invite.serverKey) {
    const session = servers.sessions.find(item => servers.pinnedKey(item) === invite.serverKey);
    const saved = servers.saved.find(item => item.serverKey === invite.serverKey);
    if (session || saved) return { session, saved: saved ?? (session ? servers.savedAt(session) : undefined) };
  }
  const session = servers.sessionAt(invite);
  const saved = servers.savedAt(invite);
  if (!session && !saved) return null;
  return !invite.serverKey || servers.pinnedKey(invite) === invite.serverKey ? { session, saved } : null;
}
