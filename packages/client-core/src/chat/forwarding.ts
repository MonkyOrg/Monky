import {
  DM_MAX_ATTACHMENTS, DM_MAX_MESSAGE_LENGTH, LIMITS, MessageType, Permission, ProtocolErrorCode, messageLengthLimitFor,
  type ChannelSummary, type ChatMessage, type ChatSendPayload, type DmOutgoingFile, type DmPeerView, type MessageConcealRequest, type MessageForward,
} from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { ProtocolRequestError, randomId } from '../errors';
import { coreText } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';
import { concealBlocker, concealRequestOf } from './conceal';
import { uploadAttachment } from './attachmentUpload';
import type { ChatStore } from './ChatStore';

export interface ForwardAttachment {
  name: string;
  mime: string;
  size: number;
  load(): Promise<Blob>;
}

/** One message to forward, already read from wherever it was. */
export interface ForwardItem {
  content: string;
  attachments: ForwardAttachment[];
  /** The original on the same server, which lets that server name its channel and check the copy. */
  sourceMessageId?: string;
  /** Badge text for a DM destination (`#canal · Servidor`); null when the original was in a DM. */
  sourceLabel: string | null;
  createdAt: number;
  /** Set when the original is hidden: the copy stays hidden for the same reason. */
  conceal?: MessageConcealRequest;
}

export type ForwardDestination = { kind: 'channel'; channelId: string } | { kind: 'dm'; peer: string };

export interface ForwardResult {
  sent: number;
  error?: string;
}

/** Destinations one forward may reach at once. */
export const FORWARD_MAX_DESTINATIONS = 10;

export const forwardKey = (destination: ForwardDestination): string =>
  destination.kind === 'channel' ? `channel:${destination.channelId}` : `dm:${destination.peer}`;

/** The chat channels a forward can reach on `server`: readable, not forums, never the one it comes from. */
export function forwardChannels(server: Pick<ServerStore, 'serverDetails' | 'hasPermission'>, source?: ForwardDestination): ChannelSummary[] {
  return (server.serverDetails?.channels ?? []).filter(channel => (channel.type === 'TEXT' || channel.type === 'VOICE') && !channel.forumId
    && server.hasPermission(Permission.READ_MESSAGES, channel.id)
    && !(source?.kind === 'channel' && source.channelId === channel.id));
}

/** The friends a forward can reach, never the conversation it comes from. */
export function forwardFriends(friends: readonly DmPeerView[], source?: ForwardDestination): DmPeerView[] {
  return friends.filter(peer => !(source?.kind === 'dm' && source.peer.toLowerCase() === peer.publicKey.toLowerCase()));
}

/** The label a forward shows where the original came from: `#channel · Server`. */
export function forwardSourceLabel(server: Pick<ServerStore, 'serverDetails' | 'getChannel'>, channelId: string): string | null {
  const channel = server.getChannel(channelId)?.name;
  return [channel ? `#${channel}` : '', server.serverDetails?.name ?? ''].filter(Boolean).join(' · ') || null;
}

/** The server's own messages, read back from their attachment URLs to be sent again. */
export function forwardItemOf(
  message: ChatMessage, sourceLabel: string | null, attachmentUrl: (url: string | null) => string | null,
): ForwardItem {
  return {
    content: message.content,
    attachments: (message.attachments ?? []).flatMap(attachment => {
      const url = attachment.evicted ? null : attachmentUrl(attachment.url);
      return url ? [{ name: attachment.originalName, mime: attachment.mimeType, size: attachment.sizeBytes, load: () => fetchAttachment(url) }] : [];
    }),
    sourceMessageId: message.id,
    sourceLabel,
    createdAt: message.createdAt,
    conceal: concealRequestOf(message.concealed),
  };
}

/** Server attachments are served with CORS, so any client can read them back to re-upload. */
export async function fetchAttachment(url: string): Promise<Blob> {
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) throw new Error(coreText('chat.forwardReadFailed'));
  return await response.blob();
}

/** The largest file `server` accepts as an attachment. */
export function maxAttachmentBytes(server: Pick<ServerStore, 'serverDetails'>): number {
  return server.serverDetails?.attachmentStorage?.maxFileBytes ?? LIMITS.MAX_ATTACHMENT_FILE_SIZE_DEFAULT;
}

/** Why the user cannot post (with files, when `hasFiles`) in `channelId` of `server`, or null. */
export function channelPostBlocker(server: Pick<ServerStore, 'hasPermission'>, channelId: string, hasFiles: boolean): string | null {
  if (!server.hasPermission(Permission.SEND_MESSAGES, channelId)) return coreText('chat.forwardNoPermission');
  if (hasFiles && !server.hasPermission(Permission.ATTACH_FILES, channelId)) return coreText('chat.forwardNoFilePermission');
  return null;
}

/**
 * Why `items` cannot go to `channelId` of `server`, or null when they can. Checked before anything is
 * sent, so a forward never stops halfway over a predictable limit.
 */
export function channelForwardBlocker(
  items: readonly ForwardItem[], channelId: string, server: Pick<ServerStore, 'hasPermission' | 'serverDetails'>,
): string | null {
  const blocker = channelPostBlocker(server, channelId, items.some(item => item.attachments.length > 0));
  if (blocker) return blocker;
  // An older server would show to everyone what the author hid.
  const concealRefusal = items.some(item => item.conceal) ? concealBlocker(server) : null;
  if (concealRefusal) return concealRefusal;
  const maxLength = messageLengthLimitFor(server.serverDetails);
  if (maxLength > 0 && items.some(item => item.content.length > maxLength)) return coreText('chat.forwardTooLong', { max: maxLength });
  const maxFile = maxAttachmentBytes(server);
  if (items.some(item => item.attachments.some(file => file.size > maxFile))) return coreText('chat.forwardFileTooLarge');
  if (items.some(item => item.attachments.length > LIMITS.MAX_ATTACHMENTS_PER_MESSAGE)) return coreText('chat.forwardTooManyFiles');
  return null;
}

/** Why `items` cannot go to the friend `peer`, or null when they can. */
export function dmForwardBlocker(items: readonly ForwardItem[], peer: DmPeerView | undefined): string | null {
  if (!peer || peer.relation !== 'friend' || peer.blocked) return coreText('chat.forwardNotFriend');
  if (items.some(item => item.content.length > DM_MAX_MESSAGE_LENGTH)) return coreText('chat.forwardTooLong', { max: DM_MAX_MESSAGE_LENGTH });
  if (items.some(item => item.attachments.some(file => file.size > peer.maxFileBytes))) return coreText('chat.forwardFileTooLarge');
  if (items.some(item => item.attachments.length > DM_MAX_ATTACHMENTS)) return coreText('chat.forwardTooManyFiles');
  return null;
}

/**
 * The server counts every message and every upload token against one per-user
 * allowance (RATE_LIMIT_MAX_MESSAGES per window), so forwarding paces both.
 */
const ACTION_SPACING_MS = Math.ceil(LIMITS.RATE_LIMIT_WINDOW_MS / Math.max(1, LIMITS.RATE_LIMIT_MAX_MESSAGES - 1));
const RATE_LIMIT_RETRIES = 3;
/** Shared by every destination, so forwarding to several channels keeps one pace. */
let lastLimitedActionAt = 0;

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Runs one action the server rate-limits, spaced from the previous one. Messages
 * the user sent just before also count, so a refusal waits a whole window and
 * tries again instead of failing the forward.
 */
async function rateLimited<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const delay = lastLimitedActionAt + ACTION_SPACING_MS - Date.now();
    if (delay > 0) await wait(delay);
    lastLimitedActionAt = Date.now();
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof ProtocolRequestError) || error.code !== ProtocolErrorCode.RATE_LIMITED || attempt >= RATE_LIMIT_RETRIES) throw error;
      await wait(LIMITS.RATE_LIMIT_WINDOW_MS);
    }
  }
}

/** The connection and state of one server. */
export interface ForwardChannelSession {
  client: ProtocolClient;
  server: ServerStore;
  chat: ChatStore;
}

/**
 * Sends `items` to a channel in order, each as its own message, stopping at the first failure. As a
 * forward (`asForward`) they carry the forwarded badge where the server supports it; otherwise they are
 * new messages from this device.
 */
export async function sendItemsToChannel(
  items: readonly ForwardItem[], channelId: string, { client, server, chat }: ForwardChannelSession,
  asForward: boolean, onProgress: (sent: number) => void = () => undefined,
): Promise<ForwardResult> {
  const blocker = channelForwardBlocker(items, channelId, server);
  if (blocker) return { sent: 0, error: blocker };
  const features = server.serverDetails?.protocol?.features ?? [];
  if (!features.includes('chat-delivery')) return { sent: 0, error: coreText('chat.featureUpdateRequired') };
  const marksForward = asForward && features.includes('message-forward');
  let sent = 0;
  try {
    for (const item of items) {
      const attachmentIds: string[] = [];
      for (const file of item.attachments) {
        const body = await file.load();
        // A refused token never starts the upload, so asking again is safe.
        const meta = await rateLimited(() => uploadAttachment(client, channelId, { body, name: file.name }).promise);
        attachmentIds.push(meta.id);
      }
      const payload: ChatSendPayload = {
        channelId,
        content: item.content,
        clientMessageId: randomId(),
        ...(attachmentIds.length ? { attachmentIds } : {}),
        ...(item.conceal ? { conceal: item.conceal } : {}),
        ...(marksForward ? { forward: item.sourceMessageId ? { sourceMessageId: item.sourceMessageId } : {} } : {}),
      };
      // The same clientMessageId makes a retry deliver the message once.
      const message = await rateLimited(() => client.sendRequest<ChatMessage>(MessageType.CHAT_SEND, payload));
      if (message?.channelId === channelId && server.hasPermission(Permission.READ_MESSAGES, channelId)) chat.addMessage(message);
      onProgress(++sent);
    }
    return { sent };
  } catch (error) {
    return { sent, error: error instanceof Error ? error.message : coreText('chat.forwardFailed') };
  }
}

/** A blob's bytes; React Native's Blob has no `arrayBuffer()`, but its Response reads one. */
async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(typeof blob.arrayBuffer === 'function' ? await blob.arrayBuffer() : await new Response(blob).arrayBuffer());
}

/** Sends `items` to a friend in order, each as its own direct message, stopping at the first failure. */
export async function forwardItemsToDm(
  items: readonly ForwardItem[], peer: DmPeerView | undefined,
  dms: { sendMessage(peer: string, content: string, files: DmOutgoingFile[], replyTo: string | null, forwarded: MessageForward | null, conceal: MessageConcealRequest | null): Promise<{ message: string } | null> },
  onProgress: (sent: number) => void = () => undefined,
): Promise<ForwardResult> {
  const blocker = dmForwardBlocker(items, peer);
  if (blocker !== null || !peer) return { sent: 0, error: blocker ?? coreText('chat.forwardNotFriend') };
  let sent = 0;
  try {
    for (const item of items) {
      const files: DmOutgoingFile[] = [];
      for (const file of item.attachments) {
        files.push({ name: file.name, mime: file.mime, data: await blobBytes(await file.load()) });
      }
      const failure = await dms.sendMessage(peer.publicKey, item.content, files, null, { source: item.sourceLabel, createdAt: item.createdAt }, item.conceal ?? null);
      if (failure) return { sent, error: failure.message };
      onProgress(++sent);
    }
    return { sent };
  } catch (error) {
    return { sent, error: error instanceof Error ? error.message : coreText('chat.forwardFailed') };
  }
}
