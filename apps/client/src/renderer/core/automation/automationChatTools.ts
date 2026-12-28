import {
  AUTOMATION_TOOLS, AutomationError, MessageType, Permission, messageLengthLimitFor,
  type AutomationCommand, type AutomationData, type ChatHistoryPayload, type ChatMessage, type ChatMessageUpdatedPayload,
  type MessageSearchResultPayload,
} from '@monky/shared';
import { resolveAttachmentUrl } from '../../utils/attachment';
import { automationMessage, observedAttachment, observedMessage } from './automationProjection';
import type { AutomationSession } from './automationSession';

const CHAT_TOOLS = [
  'read_messages', 'search_messages', 'wait_for_messages', 'read_attachment', 'save_attachment',
  'send_message', 'edit_message', 'delete_message', 'react_to_message',
] as const;
export type ChatCommand = Extract<AutomationCommand, { tool: typeof CHAT_TOOLS[number] }>;
const chatTools: ReadonlySet<string> = new Set(CHAT_TOOLS);

export function isChatCommand(command: AutomationCommand): command is ChatCommand {
  return chatTools.has(command.tool);
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') return false;
  const message: Partial<Record<keyof ChatMessage, unknown>> = value;
  return typeof message.id === 'string' && typeof message.channelId === 'string' && typeof message.userId === 'string'
    && typeof message.content === 'string' && typeof message.createdAt === 'number';
}

/** Only the author's own messages, already shown to the assistant, may be edited or deleted by it. */
function ownMessage(call: AutomationSession, channelId: string, messageId: string): void {
  const observed = observedMessage(call.sessionRef, messageId);
  if (!observed || observed.channelId !== channelId) throw new AutomationError('not_found');
  if (!call.me || observed.userId !== call.me) throw new AutomationError('not_authorized');
}

function checkLength(call: AutomationSession, content: string): void {
  const max = messageLengthLimitFor(call.store.serverDetails);
  if (max > 0 && content.length > max) throw new AutomationError('invalid_input');
}

/** Waits for messages arriving in one channel, after first catching up on those newer than `after`. */
async function waitForMessages(call: AutomationSession, channelId: string, after: number | undefined, timeoutSeconds: number): Promise<ChatMessage[]> {
  const found = new Map<string, ChatMessage>();
  let wake = (): void => {};
  const arrived = new Promise<void>(resolve => { wake = resolve; });
  // Listening starts before the catch-up, so nothing slips in between the two.
  const stop = call.client.onEvent((event, data) => {
    if (event !== `message.${MessageType.CHAT_MESSAGE}` || !isChatMessage(data) || data.channelId !== channelId) return;
    if (data.isEphemeral || (after !== undefined && data.createdAt <= after)) return;
    found.set(data.id, data);
    wake();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = (): void => wake();
  call.signal.addEventListener('abort', abort, { once: true });
  try {
    if (after !== undefined) {
      const history = await call.requests.send(id => call.client.sendRequest<ChatHistoryPayload>(
        MessageType.CHAT_LOAD_HISTORY, { channelId, limit: 50 }, id));
      for (const message of history.messages) if (message.createdAt > after) found.set(message.id, message);
    }
    if (!found.size) {
      timer = setTimeout(wake, timeoutSeconds * 1000);
      await arrived;
    }
  } finally {
    stop();
    clearTimeout(timer);
    call.signal.removeEventListener('abort', abort);
  }
  return [...found.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-50);
}

export async function runChatTool(call: AutomationSession, command: ChatCommand): Promise<AutomationData> {
  const { client, store } = call;
  const project = (message: ChatMessage) => automationMessage(call.sessionRef, message, call.me);
  switch (command.tool) {
    case 'read_messages': {
      call.requirePermission(Permission.READ_MESSAGES, command.args.channelId);
      const { channelId, limit, beforeTimestamp } = command.args;
      const result = await call.requests.send(id => client.sendRequest<ChatHistoryPayload>(MessageType.CHAT_LOAD_HISTORY, { channelId, limit, beforeTimestamp }, id));
      call.ensureCurrent();
      return AUTOMATION_TOOLS.read_messages.output.parse({
        messages: result.messages.map(project),
        nextBeforeTimestamp: result.messages.length === limit ? Math.min(...result.messages.map(message => message.createdAt)) : null,
      });
    }
    case 'search_messages': {
      call.requireFeature('message-search');
      const { channelId, authorId, mentionsUserId, contains, query, sort, before, after, cursor } = command.args;
      if (channelId) call.requirePermission(Permission.READ_MESSAGES, channelId);
      const result = await call.requests.send(id => client.sendRequest<MessageSearchResultPayload>(MessageType.CHAT_SEARCH, {
        query, sort, before, after, cursor, contains,
        channelIds: channelId ? [channelId] : [], authorIds: authorId ? [authorId] : [], mentionsUserIds: mentionsUserId ? [mentionsUserId] : [],
      }, id));
      call.ensureCurrent();
      return AUTOMATION_TOOLS.search_messages.output.parse({
        messages: result.messages.map(project), total: result.total, nextCursor: result.nextCursor ?? null,
      });
    }
    case 'wait_for_messages': {
      const { channelId, afterTimestamp, timeoutSeconds } = command.args;
      call.requirePermission(Permission.READ_MESSAGES, channelId);
      const messages = await waitForMessages(call, channelId, afterTimestamp, timeoutSeconds);
      call.ensureCurrent();
      return AUTOMATION_TOOLS.wait_for_messages.output.parse({ messages: messages.map(project) });
    }
    case 'read_attachment':
    case 'save_attachment': {
      const observed = observedAttachment(call.sessionRef, command.args.attachmentId);
      if (!observed) throw new AutomationError('not_found');
      call.requirePermission(Permission.READ_MESSAGES, observed.channelId);
      const { meta } = observed;
      const url = meta.evicted ? '' : resolveAttachmentUrl(meta.url, client.getHttpBaseUrl());
      if (!url) throw new AutomationError('not_found');
      return { attachment: { name: meta.originalName, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes }, url };
    }
    case 'send_message': {
      const { channelId, content, clientMessageId, replyToMessageId } = command.args;
      call.requirePermission(Permission.SEND_MESSAGES, channelId);
      call.requireFeature('chat-delivery');
      checkLength(call, content);
      const attachmentIds = await call.upload(channelId);
      const result = await call.requests.send(id => client.sendRequest<ChatMessage>(MessageType.CHAT_SEND, {
        channelId, content, clientMessageId, ...(replyToMessageId ? { replyToMessageId } : {}), ...(attachmentIds ? { attachmentIds } : {}),
      }, id));
      call.ensureCurrent();
      if (result.channelId !== channelId || result.id !== clientMessageId) throw new AutomationError('failed');
      if (store.hasPermission(Permission.READ_MESSAGES, channelId)) call.session.chatStore.addMessage(result);
      return { message: project(result) };
    }
    case 'edit_message':
    case 'delete_message': {
      const { channelId, messageId } = command.args;
      ownMessage(call, channelId, messageId);
      if (command.tool === 'edit_message') {
        call.requirePermission(Permission.SEND_MESSAGES, channelId);
        checkLength(call, command.args.content);
      }
      const result = await call.requests.send(id => command.tool === 'edit_message'
        ? client.sendRequest<ChatMessageUpdatedPayload>(MessageType.CHAT_EDIT, { channelId, messageId, content: command.args.content }, id)
        : client.sendRequest<ChatMessageUpdatedPayload>(MessageType.CHAT_DELETE, { channelId, messageId }, id));
      call.ensureCurrent();
      if (result.message.id !== messageId || result.message.channelId !== channelId) throw new AutomationError('failed');
      if (store.hasPermission(Permission.READ_MESSAGES, channelId)) call.session.chatStore.updateMessage(result.message);
      return { message: project(result.message) };
    }
    case 'react_to_message': {
      const { channelId, messageId, emoji, remove } = command.args;
      call.requirePermission(Permission.SEND_MESSAGES, channelId);
      await call.requests.send(id => client.sendRequest(remove ? MessageType.CHAT_REACTION_REMOVE : MessageType.CHAT_REACTION_ADD,
        { channelId, messageId, emoji }, id));
      return { reacted: !remove };
    }
  }
}
