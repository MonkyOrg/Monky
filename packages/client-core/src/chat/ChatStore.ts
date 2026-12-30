import {
  LIMITS,
  botFormSchema,
  botMessagePreviewLocalizations,
  survivingNativePollSelection,
  type BotForm,
  type BotFormValues,
  type ChatMessage,
  type NativePoll,
  type ChatSendPayload,
  type MessageConcealRequest,
  type MessageReply,
  type ResolvedMessageBlock,
  type ChatReactionEventPayload,
  type CommandFinishedPayload,
  type CommandFinishReason,
  type CommandInvokedPayload,
  type CommandPromptReceivedPayload,
  type CommandSubmitPayload,
  type SlashCommand,
  type CommandAutocompleteChoice,
  type CommandVoiceRequirement,
  type SoundDownloadResult,
  type BotSettingsSummary,
} from '@monky/shared';
import { initialBotInputValues, seedCommandInputs } from './botInputs';
import {
  commandKey, incrementCommandUsage, readCommandUsage, writeCommandUsage,
  type CommandUsage, type CommandUsageScope, type CommandUsageStorage,
} from './commandCatalog';
import type { AutocompleteInputs } from './commandAutocomplete';
import { coreText as t } from '../i18n/text';
import type { EventChannel } from '../events/EventBus';
import { ChannelTypingStore } from './typing';

export interface ChatEvents {
  'chat.typing_updated': { channelId: string };
  'chat.message_added': ChatMessage;
  'chat.message_updated': ChatMessage;
  'chat.reactions_updated': ChatMessage;
  'chat.history_loaded': { channelId: string; messages?: ChatMessage[]; aroundMessageId?: string };
  'chat.message_edit_updated': { channelId: string };
  'chat.command_draft_updated': { channelId: string };
  'chat.bot_interaction_updated': { channelId: string; invocationId: string };
  'chat.commands_updated': void;
  'chat.mentions_updated': void;
  'chat.unread_updated': void;
  'chat.cleared': void;
}

export interface OutgoingMessage {
  message: ChatMessage;
  payload: ChatSendPayload;
  status: 'sending' | 'failed';
  error?: string;
}

export interface CommandDraft {
  command: SlashCommand;
  values: BotFormValues;
  visibleOptionalNames: string[];
  pending: boolean;
  autocomplete: AutocompleteInputs;
  downloadConsent: boolean;
  touchedFields?: string[];
  error?: string;
  voiceContext?: string;
  voiceContextRevision?: number;
}

export type MessageEditError = 'failed' | 'empty' | 'too-long' | 'in-progress';

export interface MessageEditDraft {
  message: ChatMessage;
  content: string;
  pending: boolean;
  error?: MessageEditError;
}

interface ComposerRecovery {
  outgoing: Map<string, OutgoingMessage>;
  blocks: Map<string, ResolvedMessageBlock[]>;
  drafts: Map<string, string>;
  replies: Map<string, MessageReply>;
  conceals: Map<string, MessageConcealRequest>;
  edits: Map<string, MessageEditDraft>;
  commands: Map<string, CommandDraft>;
}

// A terminal disconnect destroys its session. Keep unfinished edits in memory
// (never on disk), scoped to the same endpoint, server and authenticated user.
const disconnectedComposers = new Map<string, ComposerRecovery>();
const MAX_DISCONNECTED_COMPOSERS = 10;

export interface BotFormState {
  interactionId: string;
  form: BotForm;
  values: BotFormValues;
  status: 'editing' | 'submitting' | 'submitted' | 'closed';
  error?: string;
}

export interface BotInvocation extends CommandInvokedPayload {
  botName: string;
  botAvatarUrl?: string | null;
  createdAt: number;
  expiresAt: number;
  status: 'active' | CommandFinishReason;
  cancelPending: boolean;
  error?: string;
  forms: BotFormState[];
  acknowledged: boolean;
  hasResponse: boolean;
  voiceRequirement?: CommandVoiceRequirement;
  soundDownload?: {
    downloadId: string;
    title: string;
    fileName: string;
    receivedBytes: number;
    totalBytes?: number;
    phase?: 'confirming' | 'downloading';
    result?: SoundDownloadResult;
    resultOrigin?: 'main' | 'client';
  };
}

/** Files picked for something not sent yet. Each app holds them its own way; the store keeps them per channel. */
export interface UnsentFiles {
  /** Lets every file go, cancelling the uploads still running. The holder stays usable. */
  clear(): void;
}

export class ChatStore {
  public readonly typing = new ChannelTypingStore(channelId => this.bus.emit('chat.typing_updated', { channelId }));
  /** See ServerStore.bus: background servers get a silent bus (#400). */
  public bus: EventChannel<ChatEvents>;
  // Public history windows and private responses have separate bounded caches:
  // private responses cannot be fetched again when leaving an old history window.
  private messages: Map<string, ChatMessage[]> = new Map();
  private outgoing = new Map<string, OutgoingMessage>();
  private ephemeralMessages: Map<string, ChatMessage[]> = new Map();
  private historicalChannels = new Set<string>();
  // Text channels with an unread @-mention for the current user (#14).
  private mentionChannels: Set<string> = new Set();
  // Text channels with unread messages for the current user (#263).
  private unreadChannels: Set<string> = new Set();
  // Half-written messages, keyed by channelId (#478). They live in the store
  // instead of the view because the view is torn down and rebuilt whenever the
  // center area switches between chat and the voice stage.
  private drafts: Map<string, string> = new Map();
  private replyDrafts = new Map<string, MessageReply>();
  /** Channels whose next message goes out hidden: lost with the view, the draft would be sent in the open. */
  private concealDrafts = new Map<string, MessageConcealRequest>();
  private blockDrafts = new Map<string, ResolvedMessageBlock[]>();
  /** Files picked and not sent, which outlive the view as the text does. A forum's new post is kept under the forum. */
  private unsentFiles = new Map<string, UnsentFiles>();
  private messageEdits = new Map<string, MessageEditDraft>();
  private composerScope: string | null = null;
  private commands: SlashCommand[] = [];
  private commandBots: readonly BotSettingsSummary[] | null = null;
  private commandDrafts: Map<string, CommandDraft> = new Map();
  private invocations: Map<string, BotInvocation> = new Map();
  private invocationFinished = new Set<(invocation: BotInvocation) => void>();
  private commandUsageScope: CommandUsageScope | null = null;
  private commandUsage: CommandUsage[] = [];
  // Each channel retains at most 250 public and 250 private messages.
  private static readonly MAX_MESSAGES_PER_CHANNEL = 250;
  private static readonly MAX_INVOCATIONS = 50;
  private static readonly MAX_FORMS_PER_INVOCATION = 20;

  constructor(bus: EventChannel<ChatEvents>, private usageStorage?: CommandUsageStorage) {
    this.bus = bus;
  }

  public setCommandUsageScope(scope: CommandUsageScope): void {
    if (!scope.serverId || scope.serverId.length > 128 || !scope.callerId || scope.callerId.length > 128) return;
    if (this.commandUsageScope?.serverId === scope.serverId && this.commandUsageScope.callerId === scope.callerId) return;
    this.commandUsageScope = { serverId: scope.serverId, callerId: scope.callerId };
    this.commandUsage = readCommandUsage(this.commandUsageScope, this.usageStorage);
    this.bus.emit('chat.commands_updated');
  }

  public getCommandUsage(): CommandUsage[] {
    const combined = new Map(this.commandUsage.map((entry) => [
      commandKey({ botId: entry.botId, name: entry.commandName }), entry,
    ]));
    // Two host aliases may point to the same stable server. Read before an ACK
    // so one session cannot overwrite successful usage recorded by the other.
    for (const entry of this.commandUsageScope ? readCommandUsage(this.commandUsageScope, this.usageStorage) : []) {
      const key = commandKey({ botId: entry.botId, name: entry.commandName });
      const current = combined.get(key);
      if (!current || entry.count > current.count || (entry.count === current.count && entry.lastUsedAt > current.lastUsedAt)) combined.set(key, entry);
    }
    return [...combined.values()].map((entry) => ({ ...entry }));
  }

  public setHistory(channelId: string, msgs: ChatMessage[], aroundMessageId?: string): void {
    for (const message of msgs) this.acknowledgeOutgoing(message);
    // History can arrive after a live response, and never contains private
    // messages. Preserve those rows without duplicating public bot results.
    const current = aroundMessageId ? [] : this.messages.get(channelId) ?? [];
    if (aroundMessageId) this.historicalChannels.add(channelId);
    else this.historicalChannels.delete(channelId);
    const edit = this.messageEdits.get(channelId);
    const known = new Map((this.messages.get(channelId) ?? []).map(message => [message.id, message]));
    const publicHistory = msgs.filter((message) => !message.isEphemeral).map(message => {
      const previous = known.get(message.id) ?? (edit?.message.id === message.id ? edit.message : undefined);
      if (previous?.revision !== undefined && previous.revision > (message.revision ?? -1)) return previous;
      if (previous?.deletedAt && !message.deletedAt && (message.revision ?? 0) <= (previous.revision ?? 0)) return previous;
      return message;
    });
    const publicIds = new Set(publicHistory.map((message) => message.id));
    const privateMessages = new Map((this.ephemeralMessages.get(channelId) ?? [])
      .filter((message) => !publicIds.has(message.id))
      .map((message) => [message.id, message]));
    for (const message of msgs) {
      if (message.isEphemeral && !publicIds.has(message.id)) {
        privateMessages.set(message.id, message);
        this.recordBotResponse(message);
      }
    }
    if (privateMessages.size) {
      this.ephemeralMessages.set(channelId, [...privateMessages.values()]
        .sort((a, b) => a.createdAt - b.createdAt).slice(-ChatStore.MAX_MESSAGES_PER_CHANNEL));
    } else this.ephemeralMessages.delete(channelId);
    const newestHistory = msgs.reduce((latest, message) => Math.max(latest, message.createdAt), 0);
    const merged = new Map(current
      .filter((message) => message.isBot || message.isEphemeral || message.createdAt > newestHistory)
      .map((message) => [message.id, message]));
    for (const message of publicHistory) {
      const previous = merged.get(message.id);
      merged.set(message.id, {
        ...message,
        ...(previous?.isBot && previous.userId === message.userId
          ? { isBot: true, botCommand: message.botCommand ?? previous.botCommand } : {}),
      });
    }
    const trimmed = [...merged.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(-ChatStore.MAX_MESSAGES_PER_CHANNEL);
    this.messages.set(channelId, trimmed);
    const editingId = this.messageEdits.get(channelId)?.message.id;
    const editedMessage = editingId ? publicHistory.find((message) => message.id === editingId) : undefined;
    if (editedMessage) this.refreshMessageEdit(editedMessage);
    for (const message of trimmed) this.recordBotResponse(message);
    this.bus.emit('chat.history_loaded', { channelId, messages: this.getMessages(channelId), aroundMessageId });
  }

  public addMessage(message: ChatMessage): void {
    this.typing.clearChannel(message.channelId, message.userId);
    const acknowledged = this.acknowledgeOutgoing(message);
    this.recordBotResponse(message);
    if (this.messages.get(message.channelId)?.some((entry) => entry.id === message.id) ||
        this.ephemeralMessages.get(message.channelId)?.some((entry) => entry.id === message.id)) return;
    const cache = message.isEphemeral ? this.ephemeralMessages : this.messages;
    let list = cache.get(message.channelId);
    if (!list) {
      list = [];
      cache.set(message.channelId, list);
    }
    list.push(message);
    // Keep only the most recent messages to prevent unbounded memory growth.
    if (list.length > ChatStore.MAX_MESSAGES_PER_CHANNEL) {
      list.splice(0, list.length - ChatStore.MAX_MESSAGES_PER_CHANNEL);
    }
    if (!message.isEphemeral || !this.historicalChannels.has(message.channelId)) {
      this.bus.emit(acknowledged ? 'chat.message_updated' : 'chat.message_added', message);
    }
  }

  public enqueueMessage(payload: ChatSendPayload, message: ChatMessage): OutgoingMessage {
    if (this.outgoing.size >= ChatStore.MAX_MESSAGES_PER_CHANNEL) throw new Error(t('chat.deliveryQueueFull'));
    if (payload.clientMessageId !== message.id || payload.channelId !== message.channelId || this.outgoing.has(message.id)) {
      throw new Error(t('chat.deliveryFailed'));
    }
    const outgoing: OutgoingMessage = { payload: structuredClone(payload), message: structuredClone(message), status: 'sending' };
    this.outgoing.set(message.id, outgoing);
    this.bus.emit('chat.message_added', outgoing.message);
    return outgoing;
  }

  public getOutgoing(messageId: string): OutgoingMessage | undefined {
    return this.outgoing.get(messageId);
  }

  public retryOutgoing(messageId: string): OutgoingMessage | undefined {
    const outgoing = this.outgoing.get(messageId);
    if (!outgoing || outgoing.status !== 'failed') return undefined;
    outgoing.status = 'sending';
    outgoing.error = undefined;
    this.bus.emit('chat.message_updated', outgoing.message);
    return outgoing;
  }

  public failOutgoing(outgoing: OutgoingMessage, error: string): void {
    if (this.outgoing.get(outgoing.message.id) !== outgoing) return;
    outgoing.status = 'failed';
    outgoing.error = error;
    this.bus.emit('chat.message_updated', outgoing.message);
  }

  private acknowledgeOutgoing(message: ChatMessage): boolean {
    const outgoing = this.outgoing.get(message.id);
    if (!outgoing || outgoing.message.channelId !== message.channelId || outgoing.message.userId !== message.userId) return false;
    return this.outgoing.delete(message.id);
  }

  private recordBotResponse(message: ChatMessage): void {
    const invocation = message.isBot && message.botCommand
      ? this.invocations.get(message.botCommand.invocationId)
      : undefined;
    if (!invocation || invocation.hasResponse ||
        invocation.botId !== message.userId || invocation.channelId !== message.channelId) return;
    invocation.hasResponse = true;
    if (invocation.status === 'completed') this.notifyInvocation(invocation);
  }

  /**
   * Replaces a message already in the feed with its edited/deleted state (#504).
   * Unloaded originals still refresh references, without creating phantom rows.
   */
  public updateMessage(message: ChatMessage): void {
    const privateMessages = this.ephemeralMessages.get(message.channelId);
    const list = privateMessages?.some((entry) => entry.id === message.id)
      ? privateMessages : this.messages.get(message.channelId) ?? [];
    const index = list.findIndex((entry) => entry.id === message.id);
    const edit = this.messageEdits.get(message.channelId);
    const previousState = list[index] ?? (edit?.message.id === message.id ? edit.message : undefined);
    if (previousState?.revision !== undefined && (message.revision ?? -1) < previousState.revision) return;
    // Only a newer server revision can restore a deletion; a delayed edit ACK cannot.
    if (!message.deletedAt && previousState?.deletedAt
      && (message.revision === undefined || message.revision <= (previousState.revision ?? 0))) return;
    this.refreshMessageEdit(message);
    const reply = this.messageReply(message);
    let updatesBlockDraft = false;
    for (const block of this.getBlockDraft(message.channelId)) {
      if (block.type === 'reply' && block.messageId === message.id) { block.reply = reply; updatesBlockDraft = true; }
    }

    const updatesDraft = this.replyDrafts.get(message.channelId)?.messageId === message.id;
    if (updatesDraft) {
      this.replyDrafts.set(message.channelId, reply);
    }
    for (const entry of list) {
      let blocksChanged = false;
      for (const block of entry.blocks ?? []) {
        if (block.type === 'reply' && block.messageId === message.id) { block.reply = reply; blocksChanged = true; }
      }
      if (blocksChanged) this.bus.emit('chat.message_updated', entry);
      if (entry.reply?.messageId === message.id) {
        entry.reply = reply;
        this.bus.emit('chat.message_updated', entry);
      }
    }
    if (index === -1) {
      if (updatesDraft || updatesBlockDraft) this.bus.emit('chat.message_updated', message);
      return;
    }
    const previous = list[index];
    // Broadcast polls carry no personal vote: keep the member's own selection, as poll updates do.
    const poll = message.poll && message.poll.myVoteOptionIds === null && previous.poll
      ? { ...message.poll, myVoteOptionIds: survivingNativePollSelection(message.poll, previous.poll.myVoteOptionIds) }
      : message.poll;
    list[index] = {
      ...message,
      ...(poll ? { poll } : {}),
      ...(previous.isEphemeral ? { isEphemeral: true } : {}),
      ...(previous.isBot && previous.userId === message.userId
        ? { isBot: true, botCommand: message.botCommand ?? previous.botCommand } : {}),
    };
    this.bus.emit('chat.message_updated', list[index]);
  }

  public updatePoll(poll: NativePoll): void {
    const collections = [...this.messages.values(), ...this.ephemeralMessages.values()];
    for (const outgoing of this.outgoing.values()) collections.push([outgoing.message]);
    for (const list of collections) {
      const message = list.find(entry => entry.poll?.id === poll.id);
      if (!message?.poll || poll.revision < message.poll.revision) continue;
      message.poll = {
        ...poll,
        myVoteOptionIds: poll.myVoteOptionIds ?? survivingNativePollSelection(poll, message.poll.myVoteOptionIds),
      };
      this.bus.emit('chat.message_updated', message);
    }
  }

  public getMessages(channelId: string): ChatMessage[] {
    const publicMessages = this.messages.get(channelId) ?? [];
    return [...publicMessages, ...(this.historicalChannels.has(channelId) ? [] : this.ephemeralMessages.get(channelId) ?? []),
      ...[...this.outgoing.values()].filter(entry => entry.message.channelId === channelId).map(entry => entry.message)]
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  public messageReply(message: ChatMessage): MessageReply {
    const withheld = !!message.deletedAt || !!message.concealed;
    return {
      messageId: message.id,
      ...(message.deletedAt ? {} : { createdAt: message.createdAt }),
      userNickname: message.deletedAt ? '' : message.userNickname,
      content: withheld ? '' : message.content.slice(0, 200),
      ...(message.isBot && !message.deletedAt
        ? { isBot: true, ...(withheld ? {} : { localizations: botMessagePreviewLocalizations(message.localizations) }) } : {}),
      ...(message.concealed && !message.deletedAt ? { concealed: true as const } : {}),
      deleted: !!message.deletedAt,
      hasAttachments: !message.deletedAt && !!message.attachments?.length,
    };
  }

  public setReplyDraft(channelId: string, message?: ChatMessage): void {
    if (!message) this.replyDrafts.delete(channelId);
    else if (message.channelId === channelId && !message.isSystem && !message.isEphemeral && !message.deletedAt) {
      this.replyDrafts.set(channelId, this.messageReply(message));
    }
  }

  public getReplyDraft(channelId: string): MessageReply | undefined {
    return this.replyDrafts.get(channelId);
  }

  public getConcealDraft(channelId: string): MessageConcealRequest | undefined {
    return this.concealDrafts.get(channelId);
  }

  public setConcealDraft(channelId: string, conceal?: MessageConcealRequest): void {
    if (conceal) this.concealDrafts.set(channelId, conceal);
    else this.concealDrafts.delete(channelId);
  }

  /** What `channelId` holds unsent, as a `Kind`: created on the first visit, the same one on the next. */
  public unsentFilesOf<T extends UnsentFiles>(channelId: string, Kind: new () => T): T {
    const kept = this.unsentFiles.get(channelId);
    if (kept instanceof Kind) return kept;
    kept?.clear();
    const created = new Kind();
    this.unsentFiles.set(channelId, created);
    return created;
  }

  /** The holders stay in place: a view still on screen keeps using the one it has. */
  private clearUnsentFiles(): void {
    for (const files of this.unsentFiles.values()) files.clear();
  }

  public getBlockDraft(channelId: string): ResolvedMessageBlock[] {
    return this.blockDrafts.get(channelId) ?? [];
  }

  public setBlockDraft(channelId: string, blocks: ResolvedMessageBlock[]): void {
    if (blocks.length) this.blockDrafts.set(channelId, blocks);
    else this.blockDrafts.delete(channelId);
  }

  public updateReaction(event: ChatReactionEventPayload, add: boolean): void {
    const message = this.messages.get(event.channelId)?.find((entry) => entry.id === event.messageId);
    if (!message || message.deletedAt || message.isSystem || message.isEphemeral) return;
    const reactions = message.reactions ?? (message.reactions = []);
    let reaction = reactions.find((entry) => entry.emoji === event.emoji);
    if (add) {
      if (!reaction) { reaction = { emoji: event.emoji, users: [] }; reactions.push(reaction); }
      if (!reaction.users.some((user) => user.userId === event.userId)) {
        reaction.users.push({ userId: event.userId, userNickname: event.userNickname });
      }
    } else if (reaction) {
      reaction.users = reaction.users.filter((user) => user.userId !== event.userId);
      if (reaction.users.length === 0) reactions.splice(reactions.indexOf(reaction), 1);
    }
    this.bus.emit('chat.reactions_updated', message);
  }

  /** Flag a text channel as having an unread @-mention (#14). */
  public markMention(channelId: string): void {
    if (this.mentionChannels.has(channelId)) return;
    this.mentionChannels.add(channelId);
    this.bus.emit('chat.mentions_updated');
  }

  /**
   * Replace the whole set of channels with unread @-mentions, e.g. when seeding
   * from ServerDetails on (re)connect so mentions received while offline show up
   * (#14).
   */
  public setMentions(channelIds: string[]): void {
    this.mentionChannels = new Set(channelIds);
    this.bus.emit('chat.mentions_updated');
  }

  /** Clear the unread @-mention flag for a channel (e.g. when opened). */
  public clearMention(channelId: string): void {
    if (!this.mentionChannels.delete(channelId)) return;
    this.bus.emit('chat.mentions_updated');
  }

  public hasMention(channelId: string): boolean {
    return this.mentionChannels.has(channelId);
  }

  /** Flag a text channel as having unread messages (#263). */
  public markUnread(channelId: string): void {
    if (this.unreadChannels.has(channelId)) return;
    this.unreadChannels.add(channelId);
    this.bus.emit('chat.unread_updated');
  }

  /** Clear the unread flag for a channel (opened or marked as read) (#263). */
  public clearUnread(channelId: string): void {
    if (!this.unreadChannels.delete(channelId)) return;
    this.bus.emit('chat.unread_updated');
  }

  public hasUnread(channelId: string): boolean {
    return this.unreadChannels.has(channelId);
  }

  /**
   * Clears every unread and mention flag at once ("mark server as read").
   * Returns the channels that held a mention so the caller can clear them on
   * the server too, otherwise they come back as unread on the next reconnect.
   */
  public markAllRead(): string[] {
    const mentions = [...this.mentionChannels];
    const hadUnread = this.unreadChannels.size > 0;
    this.mentionChannels.clear();
    this.unreadChannels.clear();
    if (mentions.length) this.bus.emit('chat.mentions_updated');
    if (hadUnread) this.bus.emit('chat.unread_updated');
    return mentions;
  }

  /** Whether anything is unread anywhere, used by the server rail badge (#400). */
  public hasAnyUnread(): boolean {
    return this.unreadChannels.size > 0 || this.mentionChannels.size > 0;
  }

  /**
   * Whether any channel holds an unread @-mention. The rail badge separates it
   * from plain unread so a mention shows up in red instead of white (#479).
   */
  public hasAnyMention(): boolean {
    return this.mentionChannels.size > 0;
  }

  /**
   * Remembers what the user had typed but not sent in a channel, so leaving for
   * the voice stage or another channel doesn't throw the text away (#478).
   */
  public setDraft(channelId: string, text: string): void {
    if (text.length === 0) {
      this.drafts.delete(channelId);
      return;
    }
    this.drafts.set(channelId, text);
  }

  public getDraft(channelId: string): string {
    return this.drafts.get(channelId) || '';
  }

  public clearDraft(channelId: string): void {
    this.drafts.delete(channelId);
  }

  public setComposerScope(scope: { sessionKey: string; serverId: string; userId: string }): void {
    const key = JSON.stringify([scope.sessionKey, scope.serverId, scope.userId]);
    if (key === this.composerScope) return;
    if (this.composerScope !== null) {
      this.retainDisconnectedComposer();
      this.drafts.clear();
      this.replyDrafts.clear();
      this.concealDrafts.clear();
      this.blockDrafts.clear();
      this.messageEdits.clear();
      this.commandDrafts.clear();
      this.outgoing.clear();
      this.clearUnsentFiles();
    }
    this.composerScope = key;
    const recovered = disconnectedComposers.get(key);
    if (!recovered) return;
    disconnectedComposers.delete(key);
    this.drafts = recovered.drafts;
    this.replyDrafts = recovered.replies;
    this.concealDrafts = recovered.conceals;
    this.blockDrafts = recovered.blocks;
    this.messageEdits = recovered.edits;
    this.commandDrafts = recovered.commands;
    this.outgoing = recovered.outgoing;
  }

  public beginMessageEdit(message: ChatMessage): MessageEditDraft | undefined {
    if (message.isSystem || message.isEphemeral || message.deletedAt) return;
    const current = this.messageEdits.get(message.channelId);
    if (current) return current;
    const edit: MessageEditDraft = { message, content: message.content, pending: false };
    this.messageEdits.set(message.channelId, edit);
    this.bus.emit('chat.message_edit_updated', { channelId: message.channelId });
    return edit;
  }

  public getMessageEdit(channelId: string): MessageEditDraft | undefined {
    return this.messageEdits.get(channelId);
  }

  private refreshMessageEdit(message: ChatMessage): void {
    const edit = this.messageEdits.get(message.channelId);
    if (edit?.message.id !== message.id || (edit.message.deletedAt && !message.deletedAt)) return;
    edit.message = message;
    this.bus.emit('chat.message_edit_updated', { channelId: message.channelId });
  }

  public setMessageEditContent(channelId: string, content: string): void {
    const edit = this.messageEdits.get(channelId);
    if (!edit || edit.pending || edit.content === content) return;
    edit.content = content;
    edit.error = undefined;
    this.bus.emit('chat.message_edit_updated', { channelId });
  }

  public setMessageEditPending(channelId: string, edit: MessageEditDraft, pending: boolean, error?: MessageEditError): void {
    if (this.messageEdits.get(channelId) !== edit) return;
    edit.pending = pending;
    edit.error = error;
    this.bus.emit('chat.message_edit_updated', { channelId });
  }

  public finishMessageEdit(channelId: string, edit: MessageEditDraft): void {
    if (this.messageEdits.get(channelId) !== edit) return;
    this.messageEdits.delete(channelId);
    this.bus.emit('chat.message_edit_updated', { channelId });
  }

  private retainDisconnectedComposer(): void {
    if (!this.composerScope || (this.messageEdits.size === 0 && this.blockDrafts.size === 0 && this.outgoing.size === 0)) return;
    disconnectedComposers.delete(this.composerScope);
    disconnectedComposers.set(this.composerScope, {
      outgoing: new Map([...this.outgoing].map(([id, outgoing]) => [
        id, { ...structuredClone(outgoing), status: 'failed', error: outgoing.status === 'sending' ? undefined : outgoing.error },
      ])),
      drafts: new Map(this.drafts),
      replies: new Map(this.replyDrafts),
      conceals: new Map(this.concealDrafts),
      blocks: new Map([...this.blockDrafts].map(([channel, blocks]) => [channel, blocks.map(block => ({ ...block }))])),
      edits: new Map([...this.messageEdits].map(([channelId, edit]) => [
        channelId, { ...edit, pending: false, error: edit.pending ? 'failed' : edit.error },
      ])),
      commands: new Map([...this.commandDrafts].map(([channelId, draft]) => [
        channelId, { ...draft, pending: false },
      ])),
    });
    while (disconnectedComposers.size > MAX_DISCONNECTED_COMPOSERS) {
      const oldest = disconnectedComposers.keys().next().value;
      if (oldest !== undefined) disconnectedComposers.delete(oldest);
    }
  }

  public setCommands(commands: SlashCommand[]): void {
    const previousCommands = this.commands;
    this.commands = commands;
    for (const [channelId, draft] of this.commandDrafts) {
      const current = commands.find((command) =>
        command.botId === draft.command.botId && command.name === draft.command.name);
      const wasAvailable = previousCommands.some((command) =>
        command.botId === draft.command.botId && command.name === draft.command.name);
      const changed = wasAvailable !== !!current ||
        (current !== undefined && JSON.stringify(current) !== JSON.stringify(draft.command));
      if (current) {
        if (JSON.stringify(current.options) !== JSON.stringify(draft.command.options)) draft.autocomplete = {};
        draft.command = current;
        draft.visibleOptionalNames = draft.visibleOptionalNames.filter((name) =>
          current.options?.some((option) => option.name === name && !option.required));
        const values: BotFormValues = {};
        for (const option of current.options ?? []) {
          const value = draft.values[option.name];
          if (value !== undefined) values[option.name] = value;
        }
        draft.values = values;
      }
      if (changed) this.bus.emit('chat.command_draft_updated', { channelId });
    }
    this.bus.emit('chat.commands_updated');
  }

  public getCommands(): SlashCommand[] {
    return this.commands;
  }

  public setCommandBots(bots: readonly BotSettingsSummary[] | null): void {
    this.commandBots = bots;
    this.bus.emit('chat.commands_updated');
  }

  public getCommandBots(): readonly BotSettingsSummary[] | null {
    return this.commandBots;
  }

  public removeCommandBot(botId: string): void {
    if (this.commandBots) this.setCommandBots(this.commandBots.filter(bot => bot.botId !== botId));
  }

  public isCommandAvailable(command: SlashCommand): boolean {
    return this.commands.some((entry) => entry.botId === command.botId && entry.name === command.name);
  }

  public selectCommand(channelId: string, command: SlashCommand, text = '', downloadConsent = false): void {
    if (this.messageEdits.has(channelId) || this.commandDrafts.get(channelId)?.pending) return;
    const values = seedCommandInputs(command, text);
    const first = command.options?.[0];
    const autocomplete: AutocompleteInputs = first?.autocomplete ? { [first.name]: { query: text } } : {};
    const visibleOptionalNames = (command.options ?? [])
      .filter((option) => !option.required && (values[option.name] !== undefined || !!autocomplete[option.name]?.query))
      .map((option) => option.name);
    this.commandDrafts.set(channelId, { command, values, visibleOptionalNames, pending: false, autocomplete, downloadConsent });
    this.clearDraft(channelId);
    this.bus.emit('chat.command_draft_updated', { channelId });
  }

  public getCommandDraft(channelId: string): CommandDraft | undefined {
    if (this.messageEdits.has(channelId)) return;
    return this.commandDrafts.get(channelId);
  }

  public setCommandValues(channelId: string, values: BotFormValues): void {
    const draft = this.commandDrafts.get(channelId);
    if (!draft || draft.pending) return;
    draft.values = values;
    draft.error = undefined;
  }

  public touchCommandField(channelId: string, name: string): void {
    const draft = this.commandDrafts.get(channelId);
    if (!draft || draft.pending || !draft.command.options?.some((option) => option.name === name)) return;
    draft.touchedFields ??= [];
    if (!draft.touchedFields.includes(name)) draft.touchedFields.push(name);
  }

  public setCommandQuery(channelId: string, name: string, query: string): void {
    const draft = this.commandDrafts.get(channelId);
    if (!draft || draft.pending) return;
    draft.autocomplete[name] = { query };
    delete draft.values[name];
    draft.error = undefined;
  }

  public selectCommandChoice(channelId: string, name: string, choice: CommandAutocompleteChoice): void {
    const draft = this.commandDrafts.get(channelId);
    if (!draft || draft.pending || !draft.command.options?.some((option) => option.name === name && option.autocomplete)) return;
    draft.autocomplete[name] = { query: choice.label, selected: { ...choice } };
    draft.values[name] = choice.value;
    draft.error = undefined;
  }

  public setCommandVoiceContext(channelId: string, context: string): boolean {
    const draft = this.commandDrafts.get(channelId);
    if (!draft?.command.voiceRequirement || draft.voiceContext === context) return false;
    draft.voiceContext = context;
    draft.voiceContextRevision = (draft.voiceContextRevision ?? 0) + 1;
    for (const [name, input] of Object.entries(draft.autocomplete)) {
      draft.autocomplete[name] = { query: input.query };
      delete draft.values[name];
    }
    return true;
  }

  public refreshVoiceCommandContexts(contextFor: (command: SlashCommand) => string): void {
    for (const [channelId, draft] of this.commandDrafts) {
      if (!draft.command.voiceRequirement || !this.setCommandVoiceContext(channelId, contextFor(draft.command))) continue;
      draft.pending = false;
      draft.error = undefined;
      this.bus.emit('chat.command_draft_updated', { channelId });
    }
  }

  public onInvocationFinished(listener: (invocation: BotInvocation) => void): () => void {
    this.invocationFinished.add(listener);
    return () => this.invocationFinished.delete(listener);
  }

  public updateSoundDownload(invocationId: string, download: NonNullable<BotInvocation['soundDownload']>): boolean {
    const invocation = this.invocations.get(invocationId);
    if (!invocation || invocation.soundDownload?.result ||
        (invocation.soundDownload && invocation.soundDownload.downloadId !== download.downloadId)) return false;
    invocation.soundDownload = download;
    this.notifyInvocation(invocation);
    return true;
  }

  public completeSoundDownload(invocation: BotInvocation, downloadId: string, result: SoundDownloadResult): boolean {
    const download = invocation.soundDownload;
    if (this.invocations.get(invocation.invocationId) !== invocation || !download ||
        download.downloadId !== downloadId || download.resultOrigin === 'main') return false;
    // A network cancellation can overtake the IPC reply after the file was committed.
    // Only that operation's Main reply may replace a provisional client result.
    invocation.soundDownload = { ...download, result, resultOrigin: 'main' };
    this.notifyInvocation(invocation);
    return true;
  }

  public setCommandOptionVisible(channelId: string, name: string, visible: boolean): boolean {
    const draft = this.commandDrafts.get(channelId);
    if (!draft || draft.pending || !draft.command.options?.some((option) => option.name === name && !option.required)) return false;
    const names = new Set(draft.visibleOptionalNames);
    if (visible) names.add(name);
    else names.delete(name);
    draft.visibleOptionalNames = [...names];
    draft.error = undefined;
    this.bus.emit('chat.command_draft_updated', { channelId });
    return true;
  }

  public setCommandPending(channelId: string, draft: CommandDraft, pending: boolean, error?: string): boolean {
    if (this.commandDrafts.get(channelId) !== draft) return false;
    draft.pending = pending;
    draft.error = error;
    this.bus.emit('chat.command_draft_updated', { channelId });
    return true;
  }

  public clearCommand(channelId: string, expected?: CommandDraft): void {
    if (expected && this.commandDrafts.get(channelId) !== expected) return;
    this.commandDrafts.delete(channelId);
    this.bus.emit('chat.command_draft_updated', { channelId });
  }

  public acknowledgeCommand(payload: CommandInvokedPayload, command?: SlashCommand, now = Date.now()): BotInvocation {
    const invocation = this.ensureInvocation(payload, command, now);
    if (invocation.botId !== payload.botId || invocation.channelId !== payload.channelId) return invocation;
    invocation.commandName = payload.commandName;
    const definition = command ?? this.commands.find((entry) => entry.botId === payload.botId && entry.name === payload.commandName);
    invocation.voiceRequirement = definition?.voiceRequirement ?? invocation.voiceRequirement;
    if (!invocation.acknowledged) {
      invocation.acknowledged = true;
      const known = this.commands.find((entry) => entry.botId === payload.botId && entry.name === payload.commandName);
      if (known && this.commandUsageScope) {
        this.commandUsage = incrementCommandUsage(this.getCommandUsage(), known, now);
        writeCommandUsage(this.commandUsageScope, this.commandUsage, this.usageStorage);
        this.bus.emit('chat.commands_updated');
      }
    }
    this.notifyInvocation(invocation);
    return invocation;
  }

  private ensureInvocation(payload: CommandInvokedPayload, command?: SlashCommand, now = Date.now()): BotInvocation {
    const existing = this.invocations.get(payload.invocationId);
    if (existing) return existing;
    const selected = command ?? this.commandDrafts.get(payload.channelId)?.command;
    const definition = selected?.botId === payload.botId && selected.name === payload.commandName
      ? selected
      : this.commands.find((entry) => entry.botId === payload.botId && entry.name === payload.commandName);
    const invocation: BotInvocation = {
      invocationId: payload.invocationId,
      channelId: payload.channelId,
      botId: payload.botId,
      commandName: payload.commandName,
      botName: definition?.botName ?? payload.commandName,
      botAvatarUrl: definition?.botAvatarUrl,
      voiceRequirement: definition?.voiceRequirement,
      createdAt: now,
      expiresAt: now + LIMITS.BOT_INTERACTION_TIMEOUT_MS,
      status: 'active',
      cancelPending: false,
      forms: [],
      acknowledged: false,
      hasResponse: this.getMessages(payload.channelId).some((message) =>
        message.isBot && message.userId === payload.botId && message.botCommand?.invocationId === payload.invocationId),
    };
    this.invocations.set(payload.invocationId, invocation);
    this.pruneInvocations();
    this.notifyInvocation(invocation);
    return invocation;
  }

  public receivePrompt(payload: CommandPromptReceivedPayload): void {
    const parsed = botFormSchema.safeParse(payload.form);
    if (!parsed.success) return;
    const invocation = this.invocations.get(payload.invocationId) ?? this.ensureInvocation({
      invocationId: payload.invocationId,
      channelId: payload.channelId,
      botId: payload.botId,
      commandName: '',
    });
    if (invocation.status !== 'active' || invocation.channelId !== payload.channelId ||
        invocation.botId !== payload.botId || invocation.forms.some((form) => form.interactionId === payload.interactionId)) return;
    for (const form of invocation.forms) {
      if (form.status === 'editing' || form.status === 'submitting') form.status = 'closed';
    }
    invocation.botName = payload.botName;
    invocation.botAvatarUrl = payload.botAvatarUrl;
    invocation.expiresAt = payload.expiresAt;
    invocation.error = undefined;
    invocation.forms.push({
      interactionId: payload.interactionId,
      form: parsed.data,
      values: initialBotInputValues(parsed.data.fields),
      status: 'editing',
    });
    if (invocation.forms.length > ChatStore.MAX_FORMS_PER_INVOCATION) {
      invocation.forms.splice(0, invocation.forms.length - ChatStore.MAX_FORMS_PER_INVOCATION);
    }
    this.expireInvocations();
    this.notifyInvocation(invocation);
  }

  public getInvocations(channelId: string): BotInvocation[] {
    return [...this.invocations.values()].filter((invocation) => invocation.channelId === channelId);
  }

  public getInvocation(invocationId: string): BotInvocation | undefined {
    return this.invocations.get(invocationId);
  }

  public setFormValues(invocationId: string, interactionId: string, values: BotFormValues): void {
    const invocation = this.invocations.get(invocationId);
    const form = invocation?.forms.find((entry) => entry.interactionId === interactionId);
    if (invocation?.status !== 'active' || invocation.cancelPending || form?.status !== 'editing') return;
    form.values = values;
    form.error = undefined;
  }

  public beginFormSubmit(invocationId: string, interactionId: string): boolean {
    this.expireInvocations();
    const invocation = this.invocations.get(invocationId);
    const form = invocation?.forms.find((entry) => entry.interactionId === interactionId);
    if (invocation?.status !== 'active' || invocation.cancelPending || form?.status !== 'editing') return false;
    form.status = 'submitting';
    form.error = undefined;
    this.notifyInvocation(invocation);
    return true;
  }

  public failFormSubmit(invocationId: string, interactionId: string, error: string): void {
    const invocation = this.invocations.get(invocationId);
    const form = invocation?.forms.find((entry) => entry.interactionId === interactionId);
    if (invocation?.status !== 'active' || !form || form.status === 'submitted' || form.status === 'closed') return;
    form.status = 'editing';
    form.error = error;
    this.notifyInvocation(invocation);
  }

  public acknowledgeForm(payload: CommandSubmitPayload): void {
    const invocation = this.invocations.get(payload.invocationId);
    const form = invocation?.forms.find((entry) => entry.interactionId === payload.interactionId);
    if (!invocation || !form || (invocation.status !== 'active' && form.status !== 'submitted')) return;
    // Keep the consumed interaction ID for replay protection, not its input.
    form.values = {};
    form.status = 'submitted';
    form.error = undefined;
    this.notifyInvocation(invocation);
  }

  public setCancelPending(invocationId: string, pending: boolean, error?: string): boolean {
    const invocation = this.invocations.get(invocationId);
    if (!invocation || invocation.status !== 'active' || (pending && invocation.cancelPending)) return false;
    invocation.cancelPending = pending;
    invocation.error = error;
    this.notifyInvocation(invocation);
    return true;
  }

  public finishInvocation(payload: CommandFinishedPayload): void {
    const invocation = this.invocations.get(payload.invocationId);
    if (!invocation || invocation.channelId !== payload.channelId || invocation.status !== 'active') return;
    invocation.status = payload.reason;
    for (const listener of this.invocationFinished) listener(invocation);
    invocation.cancelPending = false;
    invocation.error = undefined;
    for (const form of invocation.forms) {
      if (form.status !== 'submitted') form.status = 'closed';
      form.error = undefined;
    }
    this.notifyInvocation(invocation);
  }

  public finishBotInvocations(botId: string): void {
    this.setCommands(this.commands.filter((command) => command.botId !== botId));
    for (const invocation of this.invocations.values()) {
      if (invocation.botId === botId) this.finishInvocation({ ...invocation, reason: 'bot_disconnected' });
    }
  }

  public finishChannelInvocations(channelId: string): void {
    this.clearCommand(channelId);
    for (const invocation of this.getInvocations(channelId)) {
      this.finishInvocation({ ...invocation, reason: 'cancelled' });
    }
  }

  public revokeChannel(channelId: string): void {
    this.typing.clearChannel(channelId);
    this.finishChannelInvocations(channelId);
    for (const [id, invocation] of this.invocations) {
      if (invocation.channelId === channelId) this.invocations.delete(id);
    }
    for (const [id, outgoing] of this.outgoing) {
      if (outgoing.payload.channelId === channelId) this.outgoing.delete(id);
    }
    this.messages.delete(channelId);
    this.ephemeralMessages.delete(channelId);
    this.historicalChannels.delete(channelId);
    this.replyDrafts.delete(channelId);
    this.concealDrafts.delete(channelId);
    this.blockDrafts.delete(channelId);
    this.messageEdits.delete(channelId);
    this.drafts.delete(channelId);
    this.unsentFiles.get(channelId)?.clear();
    if (this.mentionChannels.delete(channelId)) this.bus.emit('chat.mentions_updated');
    if (this.unreadChannels.delete(channelId)) this.bus.emit('chat.unread_updated');
    this.bus.emit('chat.history_loaded', { channelId });
  }

  public finishAllInvocations(reason: CommandFinishReason): void {
    for (const invocation of this.invocations.values()) this.finishInvocation({ ...invocation, reason });
    for (const [channelId, draft] of this.commandDrafts) {
      this.setCommandPending(channelId, draft, false);
    }
  }

  public expireInvocations(now = Date.now()): void {
    for (const invocation of this.invocations.values()) {
      if (invocation.status === 'active' && invocation.expiresAt <= now) {
        this.finishInvocation({ ...invocation, reason: 'expired' });
      }
    }
  }

  private notifyInvocation(invocation: BotInvocation): void {
    this.bus.emit('chat.bot_interaction_updated', {
      channelId: invocation.channelId,
      invocationId: invocation.invocationId,
    });
  }

  private pruneInvocations(): void {
    for (const [id, invocation] of this.invocations) {
      if (this.invocations.size <= ChatStore.MAX_INVOCATIONS) break;
      if (invocation.status !== 'active') this.invocations.delete(id);
    }
  }

  public clear(): void {
    this.typing.clear();
    this.retainDisconnectedComposer();
    this.outgoing.clear();
    this.finishAllInvocations('caller_disconnected');
    this.ephemeralMessages.clear();
    this.historicalChannels.clear();
    this.replyDrafts.clear();
    this.concealDrafts.clear();
    this.blockDrafts.clear();
    this.messages.clear();
    this.mentionChannels.clear();
    this.unreadChannels.clear();
    this.drafts.clear();
    this.clearUnsentFiles();
    this.messageEdits.clear();
    this.composerScope = null;
    this.commands = [];
    this.commandBots = null;
    this.commandDrafts.clear();
    this.invocations.clear();
    this.commandUsageScope = null;
    this.commandUsage = [];
    this.bus.emit('chat.cleared');
  }
}

