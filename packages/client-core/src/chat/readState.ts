import { MessageType } from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import type { ChatStore } from './ChatStore';

/** What reading a server touches: its chat state and its own connection. */
export interface ReadTarget {
  chat: Pick<ChatStore, 'clearUnread' | 'hasMention' | 'clearMention' | 'markAllRead'>;
  client: Pick<ProtocolClient, 'send' | 'getStatus'>;
}

/**
 * Clears the unread dot of these channels and, on the server too, any mention
 * pending in them, so it is not delivered again as unread (#263, #14).
 */
export function markChannelsRead(target: ReadTarget, channelIds: readonly string[]): void {
  for (const channelId of channelIds) {
    target.chat.clearUnread(channelId);
    if (!target.chat.hasMention(channelId)) continue;
    target.chat.clearMention(channelId);
    target.client.send(MessageType.CHAT_MENTIONS_READ, { channelId });
  }
}

/**
 * Marks every channel of a server as read. Each session talks through its own
 * client, never the one on screen, so a background server is cleared on its own
 * connection (#400).
 */
export function markSessionRead(target: ReadTarget): void {
  const mentions = target.chat.markAllRead();
  if (target.client.getStatus() === 'CONNECTED') {
    for (const channelId of mentions) target.client.send(MessageType.CHAT_MENTIONS_READ, { channelId });
  }
}
