import type { AttachmentMeta, ChatMessage, ForumPost, NativePoll } from '@monky/shared';

/** Messages an assistant was shown, per connection; deleting, editing and attachment reads only reach these. */
const OBSERVED_LIMIT = 5000;
interface Observed { channelId: string; userId: string }
const messages = new Map<string, Observed>();
const attachments = new Map<string, { channelId: string; meta: AttachmentMeta }>();

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  // Oldest first: a Map keeps insertion order, and re-inserting refreshes an entry.
  if (map.size > OBSERVED_LIMIT) map.delete(map.keys().next().value ?? key);
}

/**
 * Keys carry the connection id: a reconnection gets a new one, so nothing seen
 * on a previous connection, or on another server, can be addressed again.
 */
function observe(sessionRef: string, message: ChatMessage): void {
  remember(messages, `${sessionRef}\n${message.id}`, { channelId: message.channelId, userId: message.userId });
  for (const meta of message.attachments ?? []) remember(attachments, `${sessionRef}\n${meta.id}`, { channelId: message.channelId, meta });
}

export function observedMessage(sessionRef: string, messageId: string): Observed | undefined {
  return messages.get(`${sessionRef}\n${messageId}`);
}

export function observedAttachment(sessionRef: string, attachmentId: string): { channelId: string; meta: AttachmentMeta } | undefined {
  return attachments.get(`${sessionRef}\n${attachmentId}`);
}

/** What an assistant reads of a chat message; remembers it so later calls may address it. */
export function automationMessage(sessionRef: string, message: ChatMessage, me: string | undefined) {
  observe(sessionRef, message);
  return {
    id: message.id, channelId: message.channelId, userId: message.userId, nickname: message.userNickname,
    content: message.content, createdAt: message.createdAt, editedAt: message.editedAt ?? null,
    deleted: !!message.deletedAt, hidden: !!message.concealed, isBot: !!message.isBot, forwarded: !!message.forwarded,
    replyTo: message.reply && !message.reply.deleted
      ? { messageId: message.reply.messageId, nickname: message.reply.userNickname, content: message.reply.content } : null,
    reactions: (message.reactions ?? []).map(reaction => ({
      emoji: reaction.emoji, count: reaction.users.length, reactedByMe: reaction.users.some(user => user.userId === me),
    })),
    attachments: (message.attachments ?? []).map(meta => ({
      id: meta.id, kind: meta.kind, name: meta.originalName, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes,
      width: meta.width ?? null, height: meta.height ?? null, durationMs: meta.durationMs ?? null,
      available: !!meta.url && !meta.evicted,
    })),
    pollId: message.poll?.id ?? null,
  };
}

export function automationPoll(poll: NativePoll) {
  return {
    id: poll.id, messageId: poll.messageId, channelId: poll.channelId, question: poll.question, allowMultiple: poll.allowMultiple,
    options: poll.options.map(({ id, label, votes }) => ({ id, label, votes })),
    totalVotes: poll.totalVotes, myVoteOptionIds: poll.myVoteOptionIds, closesAt: poll.closesAt, closedAt: poll.closedAt,
  };
}

export function automationForumPost(post: ForumPost) {
  return {
    channelId: post.channelId, title: post.title, authorId: post.authorId, createdAt: post.createdAt, updatedAt: post.updatedAt,
    pinned: post.pinned, locked: post.locked, closed: post.closed, replyCount: post.replyCount,
    preview: post.preview, firstMessageId: post.firstMessageId,
  };
}
