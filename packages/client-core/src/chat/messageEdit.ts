import { MessageType, Permission, messageLengthLimitFor, type ChatMessageUpdatedPayload } from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { coreText } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';
import type { ChatStore, MessageEditDraft, MessageEditError } from './ChatStore';
import { messageEditOutcome } from './compose';

export interface MessageEditSession {
  client: Pick<ProtocolClient, 'getStatus' | 'getConnectionId' | 'sendRequest'>;
  server: Pick<ServerStore, 'serverDetails' | 'currentUser' | 'hasPermission'>;
  chat: ChatStore;
}

/** Why the edit in progress can no longer be saved, or undefined: the text stays for the person to copy. */
export function messageEditDeniedReason(edit: MessageEditDraft, { client, server }: Pick<MessageEditSession, 'client' | 'server'>): string | undefined {
  if (client.getStatus() !== 'CONNECTED') return coreText('chat.editDisconnected');
  const message = edit.message;
  if (message.deletedAt || message.isSystem || message.isEphemeral || !server.serverDetails?.channels.some(channel =>
    channel.id === message.channelId && (channel.type === 'TEXT' || channel.type === 'VOICE'))) {
    return coreText('chat.editUnavailable');
  }
  if (message.userId !== server.currentUser?.id || server.serverDetails.allowMessageEdit === false) return coreText('chat.editPermissionDenied');
  return undefined;
}

/** The explanation for an edit the app turned down. */
export function messageEditErrorText(error: MessageEditError, server: Pick<ServerStore, 'serverDetails'>): string {
  if (error === 'empty') return coreText('chat.editEmpty');
  if (error === 'too-long') return coreText('chat.editTooLong', { max: messageLengthLimitFor(server.serverDetails) });
  if (error === 'in-progress') return coreText('chat.editInProgress');
  return coreText('chat.editSaveFailed');
}

export type MessageEditResult =
  | { kind: 'saved' }
  | { kind: 'unchanged' }
  | { kind: 'denied'; reason: string }
  | { kind: 'refused'; error: MessageEditError }
  | { kind: 'stale' };

/**
 * Saves the edit open in `channelId`. A refusal or failure keeps the text and marks the edit with its
 * error; a reply that arrives for another edit, connection, server or person is not applied.
 */
export async function saveMessageEdit(
  session: MessageEditSession, channelId: string,
  hooks: {
    /** Runs before a refusal marks the edit, so the app can announce it again. */
    onRefused?: (edit: MessageEditDraft) => void;
    /** Runs right before the saved message replaces the old one on screen. */
    beforeApply?: () => void;
  } = {},
): Promise<MessageEditResult> {
  const { client, server, chat } = session;
  const edit = chat.getMessageEdit(channelId);
  if (!edit || edit.pending) return { kind: 'stale' };
  const denied = messageEditDeniedReason(edit, session);
  if (denied) return { kind: 'denied', reason: denied };
  const refuse = (error: MessageEditError): MessageEditResult => {
    hooks.onRefused?.(edit);
    chat.setMessageEditPending(channelId, edit, false, error);
    return { kind: 'refused', error };
  };
  const outcome = messageEditOutcome(edit.message, edit.content, server);
  if (outcome.kind === 'refused') return refuse(outcome.reason);
  if (outcome.kind === 'unchanged') {
    chat.finishMessageEdit(channelId, edit);
    return { kind: 'unchanged' };
  }
  const { content } = outcome;
  const connectionId = client.getConnectionId();
  const serverId = server.serverDetails?.id;
  chat.setMessageEditPending(channelId, edit, true);
  try {
    const result = await client.sendRequest<ChatMessageUpdatedPayload>(MessageType.CHAT_EDIT, { channelId, messageId: edit.message.id, content });
    if (chat.getMessageEdit(channelId) !== edit) return { kind: 'stale' };
    if (client.getConnectionId() !== connectionId || client.getStatus() !== 'CONNECTED' ||
        server.serverDetails?.id !== serverId || server.currentUser?.id !== edit.message.userId ||
        result.message.id !== edit.message.id || result.message.channelId !== channelId ||
        result.message.userId !== edit.message.userId || result.message.deletedAt || edit.message.deletedAt ||
        result.message.content !== content) {
      return refuse('failed');
    }
    hooks.beforeApply?.();
    if (server.hasPermission(Permission.READ_MESSAGES, channelId)) chat.updateMessage(result.message);
    chat.finishMessageEdit(channelId, edit);
    return { kind: 'saved' };
  } catch {
    return refuse('failed');
  }
}
