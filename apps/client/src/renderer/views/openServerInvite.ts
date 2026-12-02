import type { ServerInvite } from '@monky/shared';
import { getServerSessionForAddress, showServerSession } from '../core/serverConnection';
import { sessionManager, sessionKeyFor, type ServerSession } from '../core/SessionManager';
import { requestChannelOpen } from '../core/serverLinks';
import { connectionStore, type SavedServer } from '../stores/connectionStore';
import { discordWeb } from './discord/DiscordWebView';
import { joinInviteModal } from './JoinInviteModal';
import { serverRailView } from './ServerRailView';

/**
 * The server a channel link points at, when this app already has it. Its key
 * names the server wherever this app reaches it (the person who copied the link
 * may have used another address); without a key, only the same address counts,
 * and a key other than the one pinned there goes through the join review.
 */
function knownServer(invite: ServerInvite): { session?: ServerSession; saved?: SavedServer } | null {
  if (invite.serverKey) {
    const session = sessionManager.getAll().find(item => connectionStore.serverKeyExpectation(item).pinned === invite.serverKey);
    const saved = connectionStore.savedServers.find(item => item.serverKey === invite.serverKey);
    if (session || saved) return { session, saved: saved ?? (session ? connectionStore.findSavedServer(session) : undefined) };
  }
  const session = getServerSessionForAddress(invite.host, invite.port);
  const saved = connectionStore.findSavedServer(invite);
  if (!session && !saved) return null;
  const pinned = connectionStore.serverKeyExpectation(invite).pinned;
  return !invite.serverKey || pinned === invite.serverKey ? { session, saved } : null;
}

/**
 * Opens an invitation the person followed: a link to a channel of a server
 * this app already has goes straight to the channel, and every other one asks
 * to join first, as any invitation does.
 */
export async function openServerInvite(invite: ServerInvite): Promise<void> {
  const known = invite.channelId ? knownServer(invite) : null;
  if (!invite.channelId || !known) {
    await joinInviteModal.open(invite);
    return;
  }
  const { session, saved } = known;
  let key: string;
  if (session?.client.getStatus() === 'CONNECTED' && showServerSession(session.key)) {
    discordWeb.backToMonky();
    key = session.key;
  } else if (saved) {
    if (!await serverRailView.connectToSavedServer(saved)) return;
    key = sessionKeyFor(saved.host, saved.port);
  } else {
    await joinInviteModal.open(invite);
    return;
  }
  // The person may have gone elsewhere while the server was connecting.
  if (sessionManager.getActiveKey() === key && !sessionManager.isHome()) requestChannelOpen(key, invite.channelId);
}
