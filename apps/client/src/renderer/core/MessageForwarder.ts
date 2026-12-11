import {
  channelForwardBlocker, dmForwardBlocker, forwardItemsToDm, sendItemsToChannel,
  type ForwardDestination, type ForwardItem, type ForwardResult,
} from '@monky/client-core';
import { dmStore } from '../stores/dmStore';
import { getActiveChatStore } from '../stores/chatStore';
import { getActiveServerStore, type ServerStore } from '../stores/serverStore';
import { getActiveNetworkClient } from './NetworkClient';
import type { ServerSession } from './SessionManager';

export {
  channelPostBlocker, fetchAttachment, maxAttachmentBytes,
  type ForwardAttachment, type ForwardDestination, type ForwardItem, type ForwardResult,
} from '@monky/client-core';

/** Why `items` cannot go to `destination` from the active server, or null when they can. */
export function forwardBlocker(
  items: readonly ForwardItem[],
  destination: ForwardDestination,
  server: ServerStore = getActiveServerStore(),
): string | null {
  return destination.kind === 'channel'
    ? channelForwardBlocker(items, destination.channelId, server)
    : dmForwardBlocker(items, dmStore.peer(destination.peer));
}

/** Sends `items` in order, each as its own message; stops at the first failure. */
export async function forwardMessages(
  items: readonly ForwardItem[],
  destination: ForwardDestination,
  onProgress: (sent: number) => void = () => undefined,
): Promise<ForwardResult> {
  return destination.kind === 'channel'
    ? await sendItemsToChannel(items, destination.channelId, {
      client: getActiveNetworkClient(), server: getActiveServerStore(), chat: getActiveChatStore(),
    }, true, onProgress)
    : await forwardItemsToDm(items, dmStore.peer(destination.peer), dmStore, onProgress);
}

/**
 * Sends new messages from this device (not forwards) to a channel of any
 * connected server, with the same checks and pacing as a forward.
 */
export async function sendToServerChannel(
  items: readonly ForwardItem[], channelId: string, session: Pick<ServerSession, 'client' | 'serverStore' | 'chatStore'>,
): Promise<ForwardResult> {
  return await sendItemsToChannel(items, channelId, { client: session.client, server: session.serverStore, chat: session.chatStore }, false);
}
