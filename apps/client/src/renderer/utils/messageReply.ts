import type { MessageReply } from '@monky/shared';
import { renderMarkdown, replyPreviewText } from '@monky/client-core';
import { getLanguage } from '../i18n';
import { escapeHtml } from './html';

export function formatMessageTime(timestamp: number): string {
  return `${formatMessageDate(timestamp)} ${formatMessageClock(timestamp)}`;
}

export function formatMessageDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(getLanguage());
}

export function formatMessageClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(getLanguage(), { hour: '2-digit', minute: '2-digit' });
}

export function renderReplyPreview(reply: MessageReply): string {
  const preview = replyPreviewText(reply, getLanguage());
  const time = !reply.deleted && reply.createdAt !== undefined && Number.isFinite(reply.createdAt)
    ? `<time>${escapeHtml(formatMessageTime(reply.createdAt))}</time>` : '';
  return `<span class="chat-quote-content">
    ${reply.deleted ? '' : `<span class="chat-quote-heading"><strong>${escapeHtml(reply.userNickname)}</strong>${time}</span>`}
    <span class="chat-quote-preview">${reply.deleted ? escapeHtml(preview) : renderMarkdown(preview, { interactive: false })}</span>
  </span>`;
}
