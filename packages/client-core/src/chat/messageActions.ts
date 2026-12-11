import { MessageType, Permission, type ChatMessage, type ChatMessageUpdatedPayload } from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import type { ServerStore } from '../state/ServerStore';
import type { ChatStore } from './ChatStore';

export interface MessageActionSession {
  client: Pick<ProtocolClient, 'sendRequest'>;
  server: Pick<ServerStore, 'hasPermission'>;
  chat: ChatStore;
}

/**
 * Deletes each message of `channelId`, one request each since the protocol has no bulk delete, showing
 * each result as it comes; resolves with how many failed.
 */
export async function deleteChannelMessages({ client, server, chat }: MessageActionSession, channelId: string, messageIds: readonly string[]): Promise<number> {
  let failed = 0;
  for (const messageId of messageIds) {
    try {
      const result = await client.sendRequest<ChatMessageUpdatedPayload>(MessageType.CHAT_DELETE, { channelId, messageId });
      if (server.hasPermission(Permission.READ_MESSAGES, channelId)) chat.updateMessage(result.message);
    } catch {
      failed++;
    }
  }
  return failed;
}

/** Brings back a message its deleter took away a moment ago (`canUndoDeletion`); false when it could not. */
export async function restoreDeletedMessage({ client, server, chat }: MessageActionSession, message: ChatMessage): Promise<boolean> {
  const { deletedAt, revision } = message;
  if (!deletedAt || revision === undefined) return false;
  try {
    const result = await client.sendRequest<ChatMessageUpdatedPayload>(MessageType.CHAT_RESTORE, {
      messageId: message.id, channelId: message.channelId, deletedAt, revision,
    });
    if (server.hasPermission(Permission.READ_MESSAGES, message.channelId)) chat.updateMessage(result.message);
    return true;
  } catch {
    return false;
  }
}