import { CommunityFeed as CoreCommunityFeed } from '@monky/client-core';
import type { ServerStore } from '../stores/serverStore';
import { appEvents } from './EventBus';
import type { NetworkClient } from './NetworkClient';

export type { CommunityStartNotice } from '@monky/client-core';

/** The community feed of one desktop session, read with the desktop's client and store. */
export type CommunityFeed = CoreCommunityFeed<NetworkClient, ServerStore>;

/** A session's feed, announcing started events and changes on the app's bus. */
export function createCommunityFeed(client: NetworkClient, server: ServerStore): CommunityFeed {
  return new CoreCommunityFeed(client, server, {
    eventStarted: (notice) => appEvents.emit('community.event_started', notice),
    updated: () => appEvents.emit('community.updated'),
  });
}
