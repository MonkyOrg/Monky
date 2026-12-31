import {
  MESSAGE_CONCEALED_NOTICE,
  MessageType,
  type ChatMessage,
  type MessageReply,
  type ServerMessage,
} from '@monky/shared';

/** Who receives a message: their own hidden messages, and what a bot reads, keep the content. */
export interface ConcealRecipient {
  userId?: string;
  isBot?: boolean;
}

function legacyReply(reply: MessageReply): MessageReply {
  const legacy: MessageReply = { ...reply, content: MESSAGE_CONCEALED_NOTICE };
  delete legacy.concealed;
  return legacy;
}

const concealedReply = (message: ChatMessage): boolean =>
  !!message.reply?.concealed || !!message.blocks?.some(block => block.type === 'reply' && block.reply.concealed);
const affected = (message: ChatMessage): boolean => !!message.concealed || concealedReply(message);

function legacyMessage(message: ChatMessage, recipient: ConcealRecipient): ChatMessage {
  if (!affected(message)) return message;
  const legacy: ChatMessage = { ...message };
  delete legacy.concealed;
  // The author's old app would edit the notice over the text it never saw.
  if (message.concealed && !recipient.isBot && message.userId !== recipient.userId) {
    legacy.content = MESSAGE_CONCEALED_NOTICE;
    delete legacy.attachments;
    delete legacy.blocks;
    delete legacy.poll;
    delete legacy.botComponents;
    delete legacy.localizations;
  }
  if (legacy.reply?.concealed) legacy.reply = legacyReply(legacy.reply);
  if (legacy.blocks) {
    legacy.blocks = legacy.blocks.map(block =>
      block.type === 'reply' && block.reply.concealed ? { ...block, reply: legacyReply(block.reply) } : block);
  }
  return legacy;
}

/**
 * Peers without `message-conceal` would show a hidden message openly, so they
 * receive a notice in its place. Payloads are shared between recipients and are
 * never mutated.
 */
export function projectLegacyConceals(message: ServerMessage, recipient: ConcealRecipient): ServerMessage {
  const project = (item: ChatMessage) => legacyMessage(item, recipient);
  switch (message.type) {
    case MessageType.CHAT_MESSAGE:
      return affected(message.payload) ? { ...message, payload: project(message.payload) } : message;
    case MessageType.CHAT_MESSAGE_UPDATED:
      return affected(message.payload.message)
        ? { ...message, payload: { ...message.payload, message: project(message.payload.message) } }
        : message;
    case MessageType.FORUM_POST_SAVED:
      return message.payload.message && affected(message.payload.message)
        ? { ...message, payload: { ...message.payload, message: project(message.payload.message) } }
        : message;
    case MessageType.CHAT_HISTORY:
      return message.payload.messages.some(affected)
        ? { ...message, payload: { ...message.payload, messages: message.payload.messages.map(project) } }
        : message;
    case MessageType.CHAT_SEARCH_RESULTS:
      return message.payload.messages.some(affected)
        ? { ...message, payload: { ...message.payload, messages: message.payload.messages.map(project) } }
        : message;
    default:
      return message;
  }
}
