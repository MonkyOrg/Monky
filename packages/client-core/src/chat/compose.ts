import {
  messageBlocksContent, messageBlocksInput, messageLengthLimitFor,
  type AttachmentMeta, type ChatSendPayload, type MessageBlock, type MessageConcealRequest, type MessageReply, type ResolvedMessageBlock,
} from '@monky/shared';
import { randomId } from '../errors';
import { coreText } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';
import { concealBlocker } from './conceal';
import { fitsChatPacket, type OutgoingPreview } from './delivery';

type ComposeServer = Pick<ServerStore, 'serverDetails'>;

/** What the composer holds as it goes out: the drafted blocks with the typed text as the last one. */
export interface ComposerText {
  /** Set when the message is made of blocks (quotes, code, text). */
  blocks?: MessageBlock[];
  /** The text the server keeps as the message content. */
  text: string;
}

export function composerText(blockDraft: readonly ResolvedMessageBlock[], typed: string): ComposerText {
  if (!blockDraft.length) return { text: typed.trim() };
  const blocks = messageBlocksInput([...blockDraft, ...(typed.trim() ? [{ type: 'text' as const, text: typed }] : [])]);
  return { blocks, text: messageBlocksContent(blocks) };
}

/** Why this text cannot be sent on `server` at all, or null: blocks need a server that has them, and every server has a length limit. */
export function composerTextBlocker({ blocks, text }: ComposerText, server: ComposeServer): string | null {
  if (blocks && !server.serverDetails?.protocol?.features.includes('chat-blocks')) return coreText('chat.featureUpdateRequired');
  const max = messageLengthLimitFor(server.serverDetails);
  return max > 0 && text.length > max ? coreText('chat.messageTooLong', { max }) : null;
}

export type ComposeOutcome =
  | { kind: 'send'; payload: ChatSendPayload; preview: OutgoingPreview }
  | { kind: 'empty' }
  | { kind: 'refused'; error: string };

/**
 * The message a composer sends, the same on every app: blocks or text, the reply it answers, the files
 * already uploaded for it and, where the server confirms delivery, an id that makes a retry deliver once.
 */
export function composeChatMessage(input: {
  channelId: string;
  typed: string;
  blockDraft: readonly ResolvedMessageBlock[];
  reply?: MessageReply;
  attachments: readonly AttachmentMeta[];
  /** Sends it hidden, so each reader chooses to see it. */
  conceal?: MessageConcealRequest | null;
  server: ComposeServer;
}): ComposeOutcome {
  const composed = composerText(input.blockDraft, input.typed);
  const blocker = composerTextBlocker(composed, input.server);
  if (blocker) return { kind: 'refused', error: blocker };
  const attachmentIds = input.attachments.map(attachment => attachment.id);
  if (!composed.text && !attachmentIds.length && !composed.blocks?.some(block => block.type === 'reply')) return { kind: 'empty' };
  const concealRefusal = input.conceal ? concealBlocker(input.server) : null;
  if (concealRefusal) return { kind: 'refused', error: concealRefusal };
  if (input.reply?.deleted) return { kind: 'refused', error: coreText('chat.replyUnavailable') };
  const payload: ChatSendPayload = {
    channelId: input.channelId,
    content: composed.text,
    blocks: composed.blocks,
    attachmentIds: attachmentIds.length ? attachmentIds : undefined,
    replyToMessageId: input.reply?.messageId,
    ...(input.conceal ? { conceal: input.conceal } : {}),
    ...(input.server.serverDetails?.protocol?.features.includes('chat-delivery') ? { clientMessageId: randomId() } : {}),
  };
  if (!fitsChatPacket(payload)) return { kind: 'refused', error: coreText('chat.messagePacketTooLarge') };
  return {
    kind: 'send',
    payload,
    preview: {
      reply: input.reply,
      blocks: composed.blocks ? [...input.blockDraft, ...(input.typed.trim() ? [{ type: 'text' as const, text: input.typed }] : [])] : undefined,
      attachments: input.attachments.length ? [...input.attachments] : undefined,
      ...(input.conceal ? { concealed: input.conceal } : {}),
    },
  };
}

export type MessageEditRefusal = 'empty' | 'too-long';

/**
 * Whether an edit can be saved: an edit never empties a message that has no files (deleting is its own
 * action), stays within the server's limit, and an unchanged text is simply no edit at all.
 */
export function messageEditOutcome(
  original: { content: string; attachments?: readonly AttachmentMeta[] }, edited: string, server: ComposeServer,
): { kind: 'save'; content: string } | { kind: 'unchanged' } | { kind: 'refused'; reason: MessageEditRefusal } {
  const content = edited.trim();
  if (!content && !original.attachments?.length) return { kind: 'refused', reason: 'empty' };
  const max = messageLengthLimitFor(server.serverDetails);
  if (max > 0 && content.length > max) return { kind: 'refused', reason: 'too-long' };
  if (edited === original.content || content === original.content) return { kind: 'unchanged' };
  return { kind: 'save', content };
}
