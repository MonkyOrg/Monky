import { Permission, type AttachmentMeta, type ChatMessage } from '@monky/shared';
import { canManageServerFiles } from '../admin/ServerFilesSource';
import { coreText } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';
import { concealBlocker } from './conceal';
import { isNativePollClosed } from './polls';
import { extractStickerIds } from './stickers';

type RuleServer = Pick<ServerStore, 'currentUser' | 'hasPermission' | 'serverDetails'>;

/**
 * Whether this member may delete `message`: its author, or whoever manages the
 * server. The server applies the same rule; the apps use it to offer the action.
 */
export function canDeleteMessage(message: ChatMessage, server: Pick<ServerStore, 'currentUser' | 'hasPermission'>): boolean {
  if (message.isSystem || message.isEphemeral || message.deletedAt) return false;
  return (!!server.currentUser && message.userId === server.currentUser.id) || server.hasPermission(Permission.MANAGE_SERVER);
}

/** A message anyone can act on: a real one, still there, that already reached the server. */
export function isActionableMessage(message: ChatMessage, outgoing: boolean): boolean {
  return !message.isSystem && !message.isEphemeral && !message.deletedAt && !outgoing;
}

/** Text and files can be sent again as they are; polls, bot widgets and stickers cannot. */
export function isForwardableMessage(message: ChatMessage): boolean {
  if (message.deletedAt || message.isSystem || message.isEphemeral || message.poll || message.botComponents?.length) return false;
  if (extractStickerIds(message.content).length > 0) return false;
  return message.content.trim().length > 0 || !!message.attachments?.some(attachment => attachment.url && !attachment.evicted);
}

/** What this member may do with one message of a channel (R-CHAT-10, #504). */
export interface MessageActionRules {
  /** React and reply need permission to send in the channel. */
  readonly react: boolean;
  readonly reply: boolean;
  readonly forward: boolean;
  /** Editing belongs to the author alone and only while the server allows it; a poll is edited as a poll. */
  readonly edit: boolean;
  /** A poll's creator or a server manager edits it while it is open, where the server supports it. */
  readonly editPoll: boolean;
  readonly delete: boolean;
  /** Hiding a message, changing its reason or showing it again: its author or a server manager. */
  readonly conceal: boolean;
  /** Why `conceal` cannot be used right now, or null. */
  readonly concealBlocker: string | null;
  /** A server manager removes its files while the message stays, where the server supports it (server-files). */
  readonly deleteFiles: boolean;
}

/** The files of a message still kept by the server, which a manager may remove. */
export function removableAttachments(message: ChatMessage): AttachmentMeta[] {
  return message.attachments?.filter(attachment => !!attachment.url && !attachment.evicted) ?? [];
}

export function messageActionRules(message: ChatMessage, server: RuleServer, channelId: string, outgoing: boolean): MessageActionRules | null {
  if (!isActionableMessage(message, outgoing)) return null;
  const isAuthor = !!server.currentUser && message.userId === server.currentUser.id;
  const canSend = server.hasPermission(Permission.SEND_MESSAGES, channelId);
  const poll = message.poll;
  const pollOpen = !!poll && !isNativePollClosed(poll);
  return {
    react: canSend,
    reply: canSend,
    forward: isForwardableMessage(message),
    edit: !poll && isAuthor && server.serverDetails?.allowMessageEdit !== false,
    editPoll: !!poll && pollOpen && (isAuthor || server.hasPermission(Permission.MANAGE_SERVER))
      && !!server.serverDetails?.protocol?.features.includes('poll-edit'),
    delete: canDeleteMessage(message, server),
    conceal: canDeleteMessage(message, server),
    concealBlocker: concealBlocker(server)
      ?? (message.concealed?.byModerator && !server.hasPermission(Permission.MANAGE_SERVER) ? coreText('chat.concealByModerator') : null),
    deleteFiles: removableAttachments(message).length > 0 && !!server.currentUser && canManageServerFiles(server),
  };
}

/**
 * Why this member cannot write in `channelId` now, or null: a forum post its author closed or a manager
 * locked takes no replies, and every channel needs permission to read and send.
 */
export function channelSendBlocker(server: Pick<ServerStore, 'getChannel' | 'hasPermission'>, channelId: string): string | null {
  const channel = server.getChannel(channelId);
  if (channel?.forumLocked) return coreText('forum.lockedPlaceholder');
  if (channel?.forumClosed) return coreText('forum.closedPlaceholder');
  return server.hasPermission(Permission.READ_MESSAGES, channelId) && server.hasPermission(Permission.SEND_MESSAGES, channelId)
    ? null : coreText('chat.sendPermissionDenied');
}

/** Whoever deleted a message may take it back for a while, where the server supports it. */
export function canUndoDeletion(message: ChatMessage, server: RuleServer, now = Date.now()): boolean {
  return !!server.serverDetails?.protocol?.features.includes('message-delete-undo')
    && !!message.deletedAt && (message.deleteUndoUntil ?? 0) > now
    && message.deletedByUserId === server.currentUser?.id
    && (message.userId === server.currentUser?.id || server.hasPermission(Permission.MANAGE_SERVER));
}
