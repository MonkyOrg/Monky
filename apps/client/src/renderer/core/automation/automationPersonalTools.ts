import {
  AutomationError, DM_MAX_ATTACHMENTS, type AutomationCommand, type AutomationData, type AutomationFile, type DmFailure,
} from '@monky/shared';
import { dmStore } from '../../stores/dmStore';
import { settingsStore } from '../../stores/settingsStore';
import { currentPresenceStatus, sessionManager } from '../SessionManager';
import { DEFAULT_CUSTOM_STATUS_COLOR } from '../../utils/colors';

const PERSONAL_TOOLS = ['list_dm_conversations', 'read_dm_messages', 'send_dm', 'set_status'] as const;
export type PersonalCommand = Extract<AutomationCommand, { tool: typeof PERSONAL_TOOLS[number] }>;
const personalTools: ReadonlySet<string> = new Set(PERSONAL_TOOLS);

/** Tools of the identity itself: direct messages and status are not bound to one server. */
export function isPersonalCommand(command: AutomationCommand): command is PersonalCommand {
  return personalTools.has(command.tool);
}

function dmError(failure: DmFailure): AutomationError {
  switch (failure.code) {
    case 'unavailable': return new AutomationError('feature_unavailable');
    case 'invalid-peer': case 'not-found': return new AutomationError('not_found');
    case 'not-friend': case 'blocked': case 'forbidden': return new AutomationError('not_authorized');
    case 'file-too-large': return new AutomationError('too_large');
    case 'empty-message': case 'message-too-long': case 'too-many-files': return new AutomationError('invalid_input');
  }
}

function statusText(status: { text?: string; emoji?: string } | null | undefined): string | null {
  return [status?.emoji, status?.text].filter(Boolean).join(' ') || null;
}

export async function runPersonalTool(command: PersonalCommand, files: readonly AutomationFile[]): Promise<AutomationData> {
  if (command.tool === 'set_status') {
    const { presence, customStatus } = command.args;
    if (customStatus === null) sessionManager.saveCustomStatus(null);
    else if (customStatus) {
      const saved = settingsStore.customStatus;
      sessionManager.saveCustomStatus({
        color: saved?.color ?? DEFAULT_CUSTOM_STATUS_COLOR, tag: saved?.tag, showTag: saved?.showTag ?? false,
        text: customStatus.text || undefined, emoji: customStatus.emoji, showEmoji: !!customStatus.emoji,
      });
    }
    if (presence === 'custom' && !settingsStore.customStatus) throw new AutomationError('invalid_input');
    if (presence) sessionManager.setPresenceStatus(presence);
    return { presence: currentPresenceStatus(), customStatus: statusText(settingsStore.customStatus) };
  }
  if (!dmStore.available) throw new AutomationError('feature_unavailable');
  switch (command.tool) {
    case 'list_dm_conversations':
      return { conversations: dmStore.conversationList().map(conversation => {
        const peer = dmStore.peer(conversation.peer);
        return {
          peer: conversation.peer, nickname: peer?.nickname || conversation.peer.slice(0, 8), relation: peer?.relation ?? 'none',
          online: dmStore.isOnline(conversation.peer), unread: conversation.unread,
          lastMessageAt: conversation.lastMessageAt, lastMessagePreview: conversation.lastMessagePreview,
          lastMessageHidden: !!conversation.lastMessageConcealed,
        };
      }) };
    case 'read_dm_messages': {
      const { peer, beforeMessageId, limit } = command.args;
      const page = await dmStore.page(peer, beforeMessageId ?? null, limit);
      if (!page.ok) throw dmError(page.error);
      const me = dmStore.snapshot.me?.publicKey;
      return { hasMore: page.value.hasMore, messages: page.value.messages.map(message => ({
        id: message.id, author: message.author, fromMe: message.author === me, content: message.content,
        createdAt: message.createdAt, editedAt: message.editedAt, deleted: message.deleted, hidden: !!message.concealed, replyTo: message.replyTo,
        forwarded: !!message.forwarded,
        reactions: message.reactions.map(reaction => ({ emoji: reaction.emoji, count: reaction.users.length })),
        attachments: message.attachments.map(file => ({
          fileId: file.fileId, name: file.name, mimeType: file.mime, sizeBytes: file.size, state: file.state,
        })),
      })) };
    }
    case 'send_dm': {
      const { peer, content, replyToMessageId } = command.args;
      if (files.length > DM_MAX_ATTACHMENTS) throw new AutomationError('invalid_input');
      const failure = await dmStore.sendMessage(peer, content, files.map(({ name, mime, data }) => ({ name, mime, data })), replyToMessageId ?? null);
      if (failure) throw dmError(failure);
      return { sent: true };
    }
  }
}
