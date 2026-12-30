import { MessageType, Permission, getMessageText } from '@monky/shared';
import type { ChatMessage, ChatMessageUpdatedPayload, NativePoll } from '@monky/shared';
import {
  SERVER_FILES_FAILURE_KEYS, ServerFilesError, ServerFilesSource, canDeleteMessage, canUndoDeletion, concealChannelMessage, concealedMessageText, deleteChannelMessages, extractStickerIds,
  isAbortError, removableAttachments, restoreDeletedMessage, fetchNativePoll, forwardItemOf, forwardSourceLabel,
  isForwardableMessage, isNativePollClosed, messageActionRules, nativePollSelectionBlocker, nativePollVoterProfile, nextNativePollSelection, stripStickerTokens, submitNativePollVote,
} from '@monky/client-core';
import { appEvents } from '../../core/EventBus';
import { getLanguage, t, tCount } from '../../i18n';
import { chatStore } from '../../stores/chatStore';
import { serverStore } from '../../stores/serverStore';
import { fileIconName, formatBytes, getAttachmentUrl } from '../../utils/attachment';
import { reportError } from '../../utils/feedback';
import { downloadFilesWithChoice, type DownloadableFile } from '../../utils/fileDownloads';
import type { MessageClipboardContent, MessageCopyMode } from '../../utils/messageClipboard';
import { archiveDate } from '../../utils/messageForward';
import { formatMessageTime } from '../../utils/messageReply';
import type { ContextMenuEntry } from '../ContextMenu';
import { showErrorToast, showInfoToast, showSuccessToast } from '../CopyToast';
import { showConfirm, showConfirmWithChoice } from '../Dialog';
import { forwardDestinations, openForwardModal } from '../ForwardMessagesModal';
import { askConcealReason, concealMenuItems } from '../MessageConceal';
import { MessageCopy, messageClipboardContent } from '../MessageCopy';
import { MessageSelection, type MessageSelectionAction } from '../MessageSelection';
import { openNativePollVoters } from '../nativePoll';
import { openNativePollWizard } from '../NativePollWizard';
import type { ChatContext } from './chatContext';

/**
 * What can be done with messages already in a channel (R-CHAT-10): the menu
 * of one message, the bar of a multiple selection, forwarding, deleting and
 * undoing a deletion, copying, and voting on or editing polls.
 */
export class ChatMessageActions {
  public readonly copy: MessageCopy;
  public readonly selection: MessageSelection;
  /** Answers shown while a poll vote is in flight, keyed by poll id. */
  private readonly pendingPollVotes = new Map<string, string[]>();

  constructor(private readonly ctx: ChatContext) {
    this.copy = new MessageCopy({
      isActive: () => ctx.isCurrentSession(),
      feed: () => ctx.container.querySelector<HTMLElement>('#chat-messages-feed'),
      content: (messageId) => this.messageClipboard(messageId),
      image: (messageId) => this.messageClipboardImage(messageId),
    });
    this.selection = new MessageSelection({
      feed: () => ctx.container.querySelector<HTMLElement>('#chat-messages-feed'),
      host: () => ctx.container.querySelector<HTMLElement>('.chat-input-container'),
      selectable: (row) => !!this.selectableMessage(row.dataset.messageId ?? ''),
      actions: (ids) => this.selectionActions(ids),
    });
  }

  /**
   * The entries offered in the menu of one message (#504).
   *
   * Editing belongs to the author alone and only while the server allows it;
   * deleting is the author's too, plus anyone with MANAGE_SERVER, who needs to
   * be able to clean up after other people. Deleted and system messages offer
   * nothing.
   */
  public menuItems(messageId: string | null): ContextMenuEntry[] {
    const channelId = this.ctx.channelId;
    if (!messageId || !channelId) return [];
    const message = chatStore.getMessages(channelId).find((m) => m.id === messageId);
    const rules = message && messageActionRules(message, serverStore, channelId, !!this.ctx.store.getOutgoing(message.id));
    if (!message || !rules) return [];

    const items: ContextMenuEntry[] = [];
    if (rules.react) {
      items.push({
        label: t('chat.emojiAction'), icon: 'add_reaction',
        onClick: () => this.ctx.container.querySelector<HTMLButtonElement>(
          `.chat-message-row[data-message-id="${CSS.escape(message.id)}"] .chat-reaction-add`
        )?.click(),
      });
      if (rules.reply && !this.ctx.composer.messageEdit) {
        items.push({ label: t('chat.replyMessage'), icon: 'reply', onClick: () => this.ctx.composer.startReply(message.id) });
      }
    }
    items.push(this.copy.menuItem(message.id));
    if (rules.forward) {
      items.push({ label: t('chat.forwardMessage'), icon: 'forward', onClick: () => void this.forwardSelected([message.id]) });
    }
    items.push({ label: t('chat.selectMessages'), icon: 'checklist', onClick: () => this.selection.start(message.id) });
    const poll = message.poll;
    if (poll && rules.editPoll) {
      items.push({ label: t('poll.edit'), icon: 'edit', onClick: () => this.editPoll(poll.id) });
    } else if (rules.edit) {
      items.push({
        label: t('chat.editMessage'),
        icon: 'edit',
        onClick: () => this.ctx.composer.startEditingMessage(message.id),
      });
    }
    if (rules.conceal) items.push(...concealMenuItems(message.concealed, rules.concealBlocker, {
      ask: () => void this.changeConceal(message.id, true),
      reveal: () => void this.changeConceal(message.id, false),
    }));
    if (rules.delete) {
      items.push({
        label: t('chat.deleteMessage'),
        icon: 'delete',
        danger: true,
        onClick: () => void this.confirmDeleteMessage(message.id),
      });
    }
    if (rules.deleteFiles) {
      items.push({
        label: t(removableAttachments(message).length > 1 ? 'chat.deleteFiles' : 'chat.deleteFile'),
        icon: 'folder_delete',
        danger: true,
        onClick: () => void this.confirmDeleteFiles(message.id),
      });
    }
    return items;
  }

  public canUndoDeletion(message: ChatMessage): boolean {
    return canUndoDeletion(message, this.ctx.server);
  }

  public async undoDeletion(messageId: string, button: HTMLButtonElement): Promise<void> {
    const channelId = this.ctx.channelId;
    if (!this.ctx.composer.isCurrent() || !channelId) return;
    const message = this.ctx.store.getMessages(channelId).find(entry => entry.id === messageId);
    const deletedAt = message?.deletedAt, revision = message?.revision;
    if (!message || !deletedAt || revision === undefined || !this.canUndoDeletion(message) || button.disabled) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    const restored = await restoreDeletedMessage({ client: this.ctx.client, server: this.ctx.server, chat: this.ctx.store }, message);
    if (!restored && button.isConnected) reportError(t('chat.undoDeleteFailed'));
    if (button.isConnected) { button.disabled = !this.canUndoDeletion(message); button.removeAttribute('aria-busy'); }
  }

  public findPollMessage(pollId: string | undefined): ChatMessage | undefined {
    const channelId = this.ctx.channelId;
    if (!pollId || !channelId) return undefined;
    return this.ctx.store.getMessages(channelId).find(message => message.poll?.id === pollId);
  }

  /** The answers to show for a poll whose vote is still on its way. */
  public pendingVote(pollId: string): string[] | undefined {
    return this.pendingPollVotes.get(pollId);
  }

  /** Each click sends the member's complete answer set; the card shows it at once and ignores clicks until confirmed. */
  public votePoll(pollId: string, optionId: string): void {
    const message = this.findPollMessage(pollId);
    if (!message?.poll || this.pendingPollVotes.has(pollId)) return;
    const optionIds = nextNativePollSelection(message.poll, optionId);
    const blocker = nativePollSelectionBlocker(optionIds, this.ctx.server.serverDetails?.protocol?.features);
    if (blocker) {
      showInfoToast(blocker);
      return;
    }
    this.pendingPollVotes.set(pollId, optionIds);
    this.ctx.feed.replaceRow(message);
    void submitNativePollVote(this.ctx.client, pollId, optionIds)
      .then(
        poll => {
          this.pendingPollVotes.delete(pollId);
          this.ctx.store.updatePoll(poll);
        },
        (error: unknown) => showErrorToast(error instanceof Error ? error.message : t('poll.voteFailed')),
      )
      .finally(() => {
        this.pendingPollVotes.delete(pollId);
        const current = this.findPollMessage(pollId);
        // An older revision than the one already shown is not re-rendered by the store.
        if (current && this.ctx.container.isConnected && this.ctx.container.querySelector(
          `.chat-message-row[data-message-id="${CSS.escape(current.id)}"] [data-native-poll-card][aria-busy]`,
        )) this.ctx.feed.replaceRow(current);
      });
  }

  public openPollVoters(poll: NativePoll, optionId?: string): void {
    openNativePollVoters(this.ctx.client, poll, {
      optionId,
      profile: nativePollVoterProfile(serverStore.knownMembers),
      subscribe: listener => appEvents.on('chat.message_updated', (message: ChatMessage) => {
        if (message.poll) listener(message.poll);
      }),
    });
  }

  public messageClipboard(messageId: string): MessageClipboardContent | null {
    const channelId = this.ctx.channelId;
    const message = channelId ? chatStore.getMessages(channelId).find((entry) => entry.id === messageId) : undefined;
    if (!message || message.deletedAt || message.isSystem) return null;
    // Copying a covered message must not hand over what the reader has not opened.
    if (message.concealed && !this.ctx.feed.isRevealed(messageId)) return { text: concealedMessageText(message.concealed) };
    const messageText = getMessageText(message, getLanguage());
    const stickerIds = extractStickerIds(messageText).filter((id) =>
      message.attachments?.some((attachment) => attachment.id === id && attachment.kind === 'image'));
    const content = stripStickerTokens(messageText, stickerIds);
    return messageClipboardContent(this.ctx.container, messageId, content,
      message.attachments?.map((entry) => entry.originalName) ?? []);
  }

  public copyMessage(messageId: string, mode: MessageCopyMode = 'formatted', selection: MessageClipboardContent | null = null): Promise<void> {
    return this.copy.copyMessage(messageId, mode, selection);
  }

  public copyAttachmentImage(image: HTMLImageElement): Promise<void> {
    return this.copy.copyImage(image);
  }

  private messageClipboardImage(messageId: string): HTMLImageElement | null {
    const channelId = this.ctx.channelId;
    const message = channelId && this.ctx.store.getMessages(channelId).find(entry => entry.id === messageId);
    if (!message || stripStickerTokens(message.content, extractStickerIds(message.content)).trim() || message.deletedAt) return null;
    return this.ctx.container.querySelector<HTMLElement>(`.chat-message-row[data-message-id="${CSS.escape(messageId)}"]`)
      ?.querySelector<HTMLImageElement>('.chat-sticker img, img.chat-sticker, .chat-attachment-image img, img.chat-attachment-image, .chat-sticker-image') ?? null;
  }

  private selectableMessage(messageId: string): ChatMessage | undefined {
    const channelId = this.ctx.channelId;
    if (!channelId) return undefined;
    const { store } = this.ctx;
    const message = store.getMessages(channelId).find((entry) => entry.id === messageId);
    return message && !message.isSystem && !message.isEphemeral && !message.deletedAt && !store.getOutgoing(message.id)
      ? message : undefined;
  }

  private selectedMessages(ids: string[]): ChatMessage[] {
    return ids.flatMap((id) => {
      const message = this.selectableMessage(id);
      return message ? [message] : [];
    });
  }

  private archiveName(): string {
    const channel = serverStore.getChannel(this.ctx.channelId ?? '')?.name;
    return [channel, archiveDate()].filter(Boolean).join(' - ');
  }

  private selectionActions(ids: string[]): MessageSelectionAction[] {
    const { server, composer } = this.ctx;
    const messages = this.selectedMessages(ids);
    const channelId = this.ctx.channelId;
    const canSend = !!channelId && server.hasPermission(Permission.SEND_MESSAGES, channelId);
    const replyBlocks = !!server.serverDetails?.protocol?.features.includes('chat-blocks');
    const files: DownloadableFile[] = messages.flatMap((message) => (message.attachments ?? []).flatMap((attachment) => {
      const url = attachment.evicted ? '' : getAttachmentUrl(attachment.url);
      return url ? [{ url, fileName: attachment.originalName }] : [];
    }));
    return [
      {
        id: 'reply', icon: 'reply', label: t('chat.replyMessage'),
        unavailable: !canSend ? t('chat.sendPermissionDenied')
          : composer.messageEdit ? t('chat.selectionReplyWhileEditing')
            : messages.length > 1 && !replyBlocks ? t('chat.selectionReplyOne') : undefined,
        run: () => {
          this.selection.stop();
          // With chat-blocks every reply becomes its own quote in the composer.
          for (const message of messages) composer.startReply(message.id);
          composer.focus();
        },
      },
      {
        id: 'forward', icon: 'forward', label: t('chat.forwardAction'),
        unavailable: messages.every((message) => isForwardableMessage(message)) ? undefined : t('chat.selectionForwardUnsupported'),
        run: () => this.forwardSelected(messages.map((message) => message.id)),
      },
      {
        id: 'copy', icon: 'content_copy', label: t('chat.copyMessage'),
        run: async () => {
          await this.copy.copyMessages(messages.map((message) => ({
            messageId: message.id, heading: `${message.userNickname} — ${formatMessageTime(message.createdAt)}`,
          })));
          this.selection.stop();
        },
      },
      {
        id: 'download', icon: 'download', label: t('common.download'),
        unavailable: files.length ? undefined : t('chat.selectionNoFiles'),
        run: () => downloadFilesWithChoice(files, this.archiveName()),
      },
      {
        id: 'delete', icon: 'delete', label: t('chat.deleteMessage'), danger: true,
        unavailable: messages.every((message) => canDeleteMessage(message, server)) ? undefined : t('chat.selectionDeleteDenied'),
        run: () => this.deleteSelected(messages.map((message) => message.id)),
      },
    ];
  }

  private async forwardSelected(ids: string[]): Promise<void> {
    const messages = this.selectedMessages(ids).filter((message) => isForwardableMessage(message));
    if (messages.length === 0) return;
    const channelId = this.ctx.channelId ?? '';
    const source = forwardSourceLabel(this.ctx.server, channelId);
    const items = messages.map((message) => forwardItemOf(message, source, (url) => getAttachmentUrl(url) || null));
    if (await openForwardModal({ items, ...forwardDestinations({ kind: 'channel', channelId }) })) {
      this.selection.stop();
    }
  }

  private async deleteSelected(ids: string[]): Promise<void> {
    const { client, server, store } = this.ctx;
    const channelId = this.ctx.channelId;
    if (!channelId || ids.length === 0 || !this.ctx.composer.isCurrent()) return;
    const connectionId = client.getConnectionId();
    const confirmed = await showConfirm({
      title: tCount('chat.deleteMessagesTitle', ids.length),
      message: tCount('chat.deleteMessagesConfirm', ids.length),
      confirmLabel: t('chat.deleteMessage'),
      variant: 'danger',
    });
    if (!confirmed || !this.ctx.composer.isCurrent() || this.ctx.channelId !== channelId ||
        client.getConnectionId() !== connectionId || client.getStatus() !== 'CONNECTED') return;
    const failed = await deleteChannelMessages({ client, server, chat: store }, channelId, ids);
    this.selection.stop();
    if (failed > 0 && this.ctx.isCurrentSession()) {
      showErrorToast(t('chat.deleteSomeFailed', { failed, total: ids.length }), 7000);
    }
  }

  private async confirmDeleteMessage(messageId: string): Promise<void> {
    const { client, server, store } = this.ctx;
    const channelId = this.ctx.channelId;
    if (!this.ctx.composer.isCurrent() || !channelId) return;
    const message = store.getMessages(channelId).find((m) => m.id === messageId);
    if (!message) return;
    const connectionId = client.getConnectionId();

    const confirmed = await showConfirm({
      title: t('chat.deleteMessageTitle'),
      message: t('chat.deleteMessageConfirm'),
      confirmLabel: t('chat.deleteMessage'),
      variant: 'danger',
    });
    if (!confirmed || !this.ctx.composer.isCurrent() || this.ctx.channelId !== channelId ||
        client.getConnectionId() !== connectionId || client.getStatus() !== 'CONNECTED') return;

    try {
      const result = await client.sendRequest<ChatMessageUpdatedPayload>(MessageType.CHAT_DELETE, {
        channelId: message.channelId, messageId,
      });
      if (server.hasPermission(Permission.READ_MESSAGES, message.channelId)) store.updateMessage(result.message);
    } catch {
      if (this.ctx.isCurrentSession()) reportError(t('chat.deleteFailed'));
    }
  }

  /** Hides a message already sent (or changes why), or shows it to everyone again. */
  private async changeConceal(messageId: string, hide: boolean): Promise<void> {
    const { client, server, store } = this.ctx;
    const channelId = this.ctx.channelId;
    if (!this.ctx.composer.isCurrent() || !channelId) return;
    const message = store.getMessages(channelId).find((m) => m.id === messageId);
    if (!message) return;
    const connectionId = client.getConnectionId();
    const conceal = hide ? await askConcealReason(message.concealed ?? null) : null;
    if ((hide && !conceal) || !this.ctx.composer.isCurrent() || this.ctx.channelId !== channelId ||
        client.getConnectionId() !== connectionId || client.getStatus() !== 'CONNECTED') return;
    try {
      await concealChannelMessage({ client, server, chat: store }, message, conceal);
    } catch {
      if (this.ctx.isCurrentSession()) reportError(t('chat.concealFailed'));
    }
  }

  /**
   * A server manager removes the files of a message, which stays with a
   * placeholder for each (server-files). With several files, they pick which.
   */
  private async confirmDeleteFiles(messageId: string): Promise<void> {
    const { client, server, store } = this.ctx;
    const channelId = this.ctx.channelId;
    if (!this.ctx.composer.isCurrent() || !channelId) return;
    const message = store.getMessages(channelId).find((m) => m.id === messageId);
    const files = message ? removableAttachments(message) : [];
    if (files.length === 0) return;
    const connectionId = client.getConnectionId();
    let chosen = files;
    if (files.length === 1) {
      const [file] = files;
      const confirmed = await showConfirm({
        title: tCount('serverFiles.confirmTitle', 1),
        message: tCount('serverFiles.confirmMessage', 1, { name: file.originalName, size: formatBytes(file.sizeBytes) }),
        confirmLabel: t('serverFiles.delete'),
        variant: 'danger',
        focusCancel: true,
      });
      if (!confirmed) return;
    } else {
      const all = '*';
      const { confirmed, choice } = await showConfirmWithChoice<string>({
        title: t('chat.deleteFiles'),
        message: t('chat.deleteFilesConfirm'),
        confirmLabel: t('serverFiles.delete'),
        variant: 'danger',
        choices: {
          legend: t('chat.deleteFilesLegend'),
          selected: all,
          options: [
            { value: all, icon: 'select_all', label: t('chat.deleteFilesAll', { count: files.length }),
              description: formatBytes(files.reduce((sum, file) => sum + file.sizeBytes, 0)) },
            ...files.map((file) => ({
              value: file.id, icon: fileIconName(file.kind, file.mimeType, file.originalName),
              label: file.originalName, description: formatBytes(file.sizeBytes),
            })),
          ],
        },
      });
      if (!confirmed || !choice) return;
      chosen = choice === all ? files : files.filter((file) => file.id === choice);
    }
    if (chosen.length === 0 || !this.ctx.composer.isCurrent() || this.ctx.channelId !== channelId ||
        client.getConnectionId() !== connectionId || client.getStatus() !== 'CONNECTED') return;
    const source = new ServerFilesSource(client, server, () => this.ctx.isCurrentSession());
    try {
      // The message itself comes back changed to everyone in the channel, this member included.
      const result = await source.remove(chosen.map((file) => file.id));
      server.setAttachmentStorage(result.storage);
      const removed = new Set(result.removed);
      const freed = chosen.filter((file) => removed.has(file.id)).reduce((sum, file) => sum + file.sizeBytes, 0);
      if (removed.size === 0) showInfoToast(t('serverFiles.nothingDeleted'));
      else showSuccessToast(tCount('serverFiles.deleted', removed.size, { size: formatBytes(freed) }));
    } catch (error) {
      if (!isAbortError(error) && this.ctx.isCurrentSession()) {
        reportError(error instanceof ServerFilesError ? t(SERVER_FILES_FAILURE_KEYS[error.reason])
          : t('serverFiles.deleteFailed', { error: error instanceof Error ? error.message : '' }));
      }
    } finally {
      source.dispose();
    }
  }

  private editPoll(pollId: string): void {
    const poll = this.findPollMessage(pollId)?.poll;
    if (!poll || isNativePollClosed(poll)) return;
    // The chat copy lacks the revealed audience and may hold stale counts: edit from the current poll.
    void fetchNativePoll(this.ctx.client, poll.id).then(current => {
      this.ctx.store.updatePoll(current);
      if (isNativePollClosed(current) || !this.ctx.container.isConnected) return;
      openNativePollWizard(this.ctx.client, this.ctx.server, current.channelId, {
        edit: current,
        onSaved: saved => this.ctx.store.updatePoll(saved),
      });
    }, (error: unknown) => showErrorToast(error instanceof Error ? error.message : t('poll.editLoadFailed')));
  }
}
