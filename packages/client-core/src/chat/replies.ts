import { getMessageText, type MessageReply } from '@monky/shared';
import { coreText, type CoreLanguage } from '../i18n/text';
import { extractStickerIds, stripStickerTokens } from './stickers';

/**
 * The text a reply quotes from its original: a deleted original says so, stickers are left out, and a
 * message that was only files says it was an attachment.
 */
export function replyPreviewText(reply: MessageReply, language: CoreLanguage): string {
  if (reply.deleted) return coreText('chat.messageDeleted');
  if (reply.concealed) return coreText('chat.concealed');
  const content = getMessageText(reply, language);
  return stripStickerTokens(content, extractStickerIds(content)).trim() || (reply.hasAttachments ? coreText('chat.replyAttachment') : content);
}