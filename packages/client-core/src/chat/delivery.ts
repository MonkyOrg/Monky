import {
  LIMITS, MessageType, Permission,
  type ChatMessage, type ChatSendPayload, type ResolvedMessageBlock,
} from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { coreText } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';
import type { ChatStore, OutgoingMessage } from './ChatStore';

/** What sending in a conversation needs: the connection, the server's rules and the chat it lands in. */
export interface ChatDeliveryContext {
  readonly client: Pick<ProtocolClient, 'sendRequest'>;
  readonly server: ServerStore;
  readonly chat: ChatStore;
}

/** What the pending copy of a message shows beyond its text. */
export type OutgoingPreview = Pick<ChatMessage, 'reply' | 'attachments' | 'concealed'> & { blocks?: ResolvedMessageBlock[] };

/** Whether a message fits in one WebSocket frame the server accepts, envelope included. */
export function fitsChatPacket(payload: ChatSendPayload): boolean {
  const packet = JSON.stringify({ type: MessageType.CHAT_SEND, payload, requestId: '0'.repeat(36) });
  return new TextEncoder().encode(packet).byteLength <= LIMITS.WS_MAX_PAYLOAD_BYTES;
}

/**
 * Sends a message the server acknowledges (`chat-delivery`) and settles it in
 * the chat: the acknowledged copy replaces the pending one, and a failure keeps
 * it for another attempt.
 */
export async function transmitChatMessage(context: ChatDeliveryContext, outgoing: OutgoingMessage): Promise<void> {
  const { client, server, chat } = context;
  try {
    const message = await client.sendRequest<ChatMessage>(MessageType.CHAT_SEND, outgoing.payload);
    if (!message || message.id !== outgoing.message.id || message.channelId !== outgoing.message.channelId ||
        message.userId !== outgoing.message.userId) throw new Error(coreText('chat.deliveryInvalidAck'));
    if (server.hasPermission(Permission.READ_MESSAGES, message.channelId) && chat.getOutgoing(message.id) === outgoing) chat.addMessage(message);
  } catch (error) {
    console.warn('[chat] Message delivery was not confirmed', error);
    chat.failOutgoing(outgoing, error instanceof Error ? error.message : coreText('chat.deliveryFailed'));
  }
}

/**
 * Shows a message at once, pending, and sends it. The payload carries its
 * `clientMessageId`, which becomes the message's id once the server confirms.
 */
export function queueChatMessage(context: ChatDeliveryContext, payload: ChatSendPayload, preview: OutgoingPreview = {}): OutgoingMessage {
  const user = context.server.currentUser;
  if (!user || !payload.clientMessageId) throw new Error(coreText('chat.deliveryFailed'));
  const outgoing = context.chat.enqueueMessage(payload, {
    id: payload.clientMessageId, channelId: payload.channelId,
    userId: user.id, userNickname: user.nickname, userAvatarUrl: user.avatarUrl,
    content: payload.content, createdAt: Date.now(), ...preview,
  });
  void transmitChatMessage(context, outgoing);
  return outgoing;
}
