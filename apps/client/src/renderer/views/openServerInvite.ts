import { knownInviteServer } from '@monky/client-core';
import type { ServerInvite } from '@monky/shared';
import { getServerSessionForAddress, showServerSession } from '../core/serverConnection';
import { sessionManager, sessionKeyFor, type ServerSession } from '../core/SessionManager';
import { requestChannelOpen } from '../core/serverLinks';
import { connectionStore, type SavedServer } from '../stores/connectionStore';
import { discordWeb } from './discord/DiscordWebView';
import { joinInviteModal } from './JoinInviteModal';
import { serverRailView } from './ServerRailView';

/** The server a channel link points at, among the ones this app has. */
function knownServer(invite: ServerInvite): { session?: ServerSession; saved?: SavedServer } | null {
  return knownInviteServer(invite, {
    sessions: sessionManager.getAll(),
    saved: connectionStore.savedServers,
    sessionAt: address => getServerSessionForAddress(address.host, address.port),
    savedAt: address => connectionStore.findSavedServer(address),
    pinnedKey: address => connectionStore.serverKeyExpectation(address).pinned,
  });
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
    discordWeb.hide();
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
