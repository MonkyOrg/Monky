import { v4 as uuidv4 } from 'uuid';
import { isDeepStrictEqual } from 'node:util';
import {
  AttachmentMeta,
  ChatMessage,
  LIMITS,
  ProtocolErrorCode,
  Permission,
  attachmentCaptionSchema,
  MentionMatcher,
  messageContentSchema,
  createMessageContentSchema,
  messageBlocksSchema,
  messageBlocksContent,
  type MessageBlock,
  type ResolvedMessageBlock,
  chatReactionSchema,
  type ChatReactionEventPayload,
  type MessageReaction,
  type UserSummary,
  type BotCommandContext,
  botCommandContextSchema,
  messageReferenceSchema,
  type MessageReply,
  botMessageLocalizationsSchema,
  botMessagePreviewLocalizations,
  getMessageTexts,
  type BotMessageLocalizations,
  MESSAGE_FORWARD_SOURCE_MAX_LENGTH,
  type MessageForward,
  type MessageConcealRequest,
  messageConcealRequestSchema,
} from '@monky/shared';
import { z } from 'zod';
import { BotRecord, MentionRecord, MessageRecord, NativePollRecord } from '../../domain/entities';
import {
  IChannelRepository,
  IMentionRepository,
  IMessageRepository,
  IServerRepository,
  IUserRepository,
} from '../../domain/repositories';
import { AvatarStorageService } from '../../infrastructure/security/AvatarStorageService';
import { RateLimiter } from '../../infrastructure/security/RateLimiter';
import { Logger } from '../../infrastructure/logger/Logger';
import { AttachmentService } from './AttachmentService';
import type { NativePollService } from './NativePollService';

export type BotMessageResult =
  | { success: true; message: ChatMessage }
  | { success: false; errorCode: ProtocolErrorCode; errorMessage: string };

function isMessageChannel(type: string): boolean {
  return type === 'TEXT' || type === 'VOICE';
}

/**
 * Which messages one reader may see, for the length of one call. Each channel
 * is checked once and the polls of a page are looked up together, instead of a
 * dozen reads for every message (S-APP-5).
 */
interface MessageViewer {
  canView(record: MessageRecord): Promise<boolean>;
  visible(records: MessageRecord[]): Promise<MessageRecord[]>;
}

/**
 * The newest `limit` messages, oldest first, plus the older ones sharing the
 * oldest kept millisecond: that timestamp is the client's next
 * `beforeTimestamp`, which would skip them (S-APP-11).
 */
function newestPage(messages: MessageRecord[], limit: number): MessageRecord[] {
  let start = Math.max(0, messages.length - limit);
  while (start > 0 && messages[start - 1].createdAt === messages[start].createdAt) start--;
  return messages.slice(start);
}

const forwardRequestSchema = z.object({ sourceMessageId: messageReferenceSchema.optional() }).strict();

export class ChatService {
  constructor(
    private messageRepo: IMessageRepository,
    private channelRepo: IChannelRepository,
    private userRepo: IUserRepository,
    private mentionRepo: IMentionRepository,
    private avatarStorage: AvatarStorageService,
    private rateLimiter: RateLimiter,
    private attachmentService: AttachmentService,
    private serverRepo: IServerRepository,
    /**
     * Whether a user may see a channel (#464). Injected as a callback so the
     * chat layer does not have to know about roles and permissions: mentions
     * must never ping people who cannot even see the private channel it was
     * written in.
     */
    private canUserAccessChannel: (userId: string, channelId: string, permission?: Permission) => Promise<boolean>,
    private canUserReadMessages: (userId: string, channelId: string) => Promise<boolean>,
    /**
     * The members among `userIds` who may read a channel, checked together so
     * that an @everyone mention costs the same few reads with any number of
     * members (S-APP-5).
     */
    private readersOf: (channelId: string, userIds: string[]) => Promise<ReadonlySet<string>>,
    private readonly polls?: NativePollService,
  ) {}

  public async sendBotMessage(
    bot: BotRecord,
    channelId: string,
    content: string,
    botCommand?: BotCommandContext,
    messageId?: string,
    canSend: () => boolean = () => true,
    accessUserId: string = bot.id,
    replyToMessageId?: string,
    localizations?: BotMessageLocalizations
  ): Promise<BotMessageResult> {
    const server = await this.serverRepo.getServer();
    const parsed = createMessageContentSchema(server?.maxMessageLength ?? LIMITS.MAX_MESSAGE_LENGTH).safeParse(content);
    const variants = botMessageLocalizationsSchema.optional().safeParse(localizations);
    if (variants.success && variants.data && Object.values(variants.data).some(value =>
      value !== undefined && !createMessageContentSchema(server?.maxMessageLength ?? LIMITS.MAX_MESSAGE_LENGTH).safeParse(value).success)) {
      return { success: false, errorCode: ProtocolErrorCode.MESSAGE_TOO_LONG, errorMessage: 'A tradução excede o limite de caracteres do servidor.' };
    }
    if (!parsed.success || !variants.success || typeof channelId !== 'string' || !channelId || channelId.length > 128 ||
        (messageId !== undefined && (!messageId || messageId.length > 128))) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem de bot inválida.' };
    }
    const channel = await this.channelRepo.findById(channelId);
    if (!channel || !isMessageChannel(channel.type) || !(await this.canUserAccessChannel(accessUserId, channelId))) {
      return { success: false, errorCode: ProtocolErrorCode.CHANNEL_NOT_FOUND, errorMessage: 'Canal não encontrado.' };
    }
    if (channel.forumLocked || channel.forumClosed) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Forum post is not accepting replies.' };
    }
    if (!(await this.isValidReply(channelId, replyToMessageId, false, accessUserId))) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem de referência indisponível.' };
    }
    const existing = messageId ? await this.messageRepo.findById(messageId) : null;
    // Posts arrive as CHAT_MESSAGE, which the client announces to whoever they mention, so
    // they record those mentions too, once. Command responses are shown without a cue.
    const mentioned = existing || botCommand ? [] : await this.mentionedMembers(bot.id, channelId,
      getMessageTexts({ content: parsed.data, localizations: variants.data, isBot: true }),
      server?.allowEveryoneMention !== false);
    if (!await this.canUserAccessChannel(accessUserId, channelId, Permission.SEND_MESSAGES)) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Publicação não permitida neste canal.' };
    }
    if (!canSend()) return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Publicação cancelada.' };
    if (existing) {
      if (!existing.botAuthor || existing.userId !== bot.id || existing.channelId !== channelId ||
          existing.content !== parsed.data || existing.deletedAt || existing.replyToMessageId !== replyToMessageId ||
          !isDeepStrictEqual(existing.localizations, variants.data)) {
        return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Identificador de mensagem já utilizado.' };
      }
      return { success: true, message: { ...this.botMessage(existing), reply: await this.resolveReply(existing, accessUserId) } };
    }
    if (!this.rateLimiter.checkLimit(bot.id)) {
      return { success: false, errorCode: ProtocolErrorCode.RATE_LIMITED, errorMessage: 'Aguarde antes de publicar novamente.' };
    }
    const record: MessageRecord = {
      id: messageId ?? uuidv4(), channelId, userId: bot.id, content: parsed.data, createdAt: Date.now(), isSystem: false,
      botAuthor: { id: bot.id, name: bot.name, avatarPath: bot.avatarPath, ownerUserId: bot.createdByUserId },
      botCommand: botCommand ? botCommandContextSchema.parse(botCommand) : undefined,
      replyToMessageId,
      localizations: variants.data,
    };
    const persisted = await this.messageRepo.createBotMessage(record, ChatService.mentionRows(record, mentioned));
    if (!persisted) {
      return { success: false, errorCode: ProtocolErrorCode.UNAUTHORIZED, errorMessage: 'Bot indisponível.' };
    }
    if (!persisted.botAuthor || persisted.userId !== bot.id || persisted.channelId !== channelId ||
        persisted.content !== parsed.data || persisted.deletedAt || persisted.replyToMessageId !== replyToMessageId ||
        !isDeepStrictEqual(persisted.localizations, variants.data)) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Identificador de mensagem já utilizado.' };
    }
    return { success: true, message: { ...this.botMessage(persisted), reply: await this.resolveReply(persisted, accessUserId) } };
  }

  private async canViewMessage(viewerUserId: string | undefined, record: MessageRecord): Promise<boolean> {
    return this.messageViewer(viewerUserId).canView(record);
  }

  private messageViewer(viewerUserId: string | undefined): MessageViewer {
    // Internal reads without a reader see everything.
    if (!viewerUserId) return { canView: async () => true, visible: async (records) => records };
    const userId = viewerUserId;
    const readable = new Map<string, Promise<boolean>>();
    const polls = new Map<string, NativePollRecord | null>();
    const canView = async (record: MessageRecord): Promise<boolean> => {
      let allowed = readable.get(record.channelId);
      if (!allowed) {
        allowed = this.canUserReadMessages(userId, record.channelId);
        readable.set(record.channelId, allowed);
      }
      if (!await allowed) return false;
      if (!this.polls) return true;
      let poll = polls.get(record.id);
      if (poll === undefined) {
        poll = this.polls.repository.findByMessageId(record.id) ?? null;
        polls.set(record.id, poll);
      }
      return !poll || await this.polls.canView(userId, poll);
    };
    return {
      canView,
      visible: async (records) => {
        const unknown = records.filter((record) => !polls.has(record.id));
        if (this.polls && unknown.length > 0) {
          for (const record of unknown) polls.set(record.id, null);
          for (const poll of this.polls.repository.findByMessageIds(unknown.map((record) => record.id))) {
            polls.set(poll.messageId, poll);
          }
        }
        const visible: MessageRecord[] = [];
        for (const record of records) {
          if (await canView(record)) visible.push(record);
        }
        return visible;
      },
    };
  }

  private async isValidReply(
    channelId: string,
    messageId?: string,
    allowDeleted = false,
    viewerUserId?: string,
  ): Promise<boolean> {
    if (messageId === undefined) return true;
    if (!messageReferenceSchema.safeParse(messageId).success) return false;
    const original = await this.messageRepo.findById(messageId);
    return !!original && original.channelId === channelId && !original.isSystem &&
      (allowDeleted || !original.deletedAt) && await this.canViewMessage(viewerUserId, original);
  }

  /**
   * Resolves the "Forwarded" badge (message-forward). A same-server original is
   * named only when the sender can read it and the new message carries exactly
   * its text and files, so the badge cannot be attached to fabricated content.
   * Access is checked before content so a mismatch reveals nothing of unreadable
   * messages. Returns null when the original cannot back the forward.
   */
  private async resolveForward(
    userId: string,
    channelId: string,
    sourceMessageId: string | undefined,
    content: string,
    attachmentIds: string[],
  ): Promise<MessageForward | null> {
    if (sourceMessageId === undefined) return { source: null, createdAt: null };
    const source = await this.messageRepo.findById(sourceMessageId);
    if (!source || source.isSystem || source.deletedAt) return null;
    const sourceChannel = await this.channelRepo.findById(source.channelId);
    if (!sourceChannel || !isMessageChannel(sourceChannel.type) ||
        !await this.canUserAccessChannel(userId, source.channelId) || !await this.canViewMessage(userId, source)) return null;
    if (source.content !== content) return null;
    const originals = ((await this.attachmentService.getForMessages([source.id])).get(source.id) ?? [])
      .filter(file => !file.evicted);
    const copies = await this.attachmentService.getPending(attachmentIds, userId, channelId);
    if (!copies || copies.length !== originals.length || copies.some((copy, index) => {
      const original = originals[index];
      return copy.originalName !== original.originalName || copy.sizeBytes !== original.sizeBytes ||
        copy.mimeType !== original.mimeType;
    })) return null;
    return { source: `#${sourceChannel.name}`.slice(0, MESSAGE_FORWARD_SOURCE_MAX_LENGTH), createdAt: source.createdAt };
  }

  private async resolveBlocks(
    record: MessageRecord, viewerUserId?: string, viewer = this.messageViewer(viewerUserId),
  ): Promise<ResolvedMessageBlock[] | undefined> {
    if (!record.blocks || record.deletedAt) return undefined;
    const resolved: ResolvedMessageBlock[] = [];
    for (const block of record.blocks) {
      if (block.type !== 'reply') {
        resolved.push(block);
        continue;
      }
      const reply = await this.resolveReply({ ...record, replyToMessageId: block.messageId }, viewerUserId, viewer);
      if (reply) resolved.push({ ...block, reply });
    }
    return resolved.length > 0 ? resolved : undefined;
  }

  private async resolveReply(
    record: MessageRecord, viewerUserId?: string, viewer = this.messageViewer(viewerUserId),
  ): Promise<MessageReply | undefined> {
    if (!record.replyToMessageId || record.deletedAt) return undefined;
    const original = await this.messageRepo.findById(record.replyToMessageId);
    // A dangling/cross-channel reference must never reveal any original data.
    if (original && original.channelId === record.channelId && !await viewer.canView(original)) {
      return undefined;
    }
    if (!original || original.channelId !== record.channelId || original.deletedAt) {
      return { messageId: record.replyToMessageId, userNickname: '', content: '', deleted: true, hasAttachments: false };
    }
    const user = original.botAuthor ? null : await this.userRepo.findById(original.userId);
    const concealed = !!original.concealed;
    const attachments = await this.attachmentService.getForMessages([original.id]);
    return {
      messageId: original.id,
      createdAt: original.createdAt,
      userNickname: original.botAuthor?.name ?? user?.nickname ?? 'Usuário Desconhecido',
      content: concealed ? '' : original.content.slice(0, 200),
      ...(original.botAuthor ? { isBot: true } : {}),
      ...(original.botAuthor && !concealed ? { localizations: botMessagePreviewLocalizations(original.localizations) } : {}),
      ...(concealed ? { concealed } : {}),
      deleted: false,
      hasAttachments: (attachments.get(original.id)?.length ?? 0) > 0,
    };
  }

  private botMessage(record: MessageRecord): ChatMessage {
    const author = record.botAuthor;
    if (!author) throw new Error('Expected a persisted bot author.');
    return {
      id: record.id, channelId: record.channelId, userId: author.id, userNickname: author.name,
      userAvatarUrl: this.avatarStorage.getPublicUrl(author.avatarPath), content: record.content,
      localizations: record.localizations,
      createdAt: record.createdAt, isSystem: false, isBot: true, botCommand: record.botCommand,
      editedAt: record.editedAt, deletedAt: record.deletedAt,
      ...(record.concealed ? { concealed: record.concealed } : {}),
    };
  }

  public async setReaction(
    actor: Pick<UserSummary, 'id' | 'nickname'>,
    payload: unknown,
    add: boolean,
    canReact: () => boolean = () => true
  ): Promise<
    | { success: true; event?: ChatReactionEventPayload }
    | { success: false; errorCode: ProtocolErrorCode; errorMessage: string }
  > {
    const userId = actor.id;
    const parsed = chatReactionSchema.safeParse(payload);
    if (!parsed.success) return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Reação inválida.' };
    if (!this.rateLimiter.checkLimit(userId)) {
      return { success: false, errorCode: ProtocolErrorCode.RATE_LIMITED, errorMessage: 'Aguarde antes de reagir novamente.' };
    }
    const { channelId, messageId, emoji } = parsed.data;
    const channel = await this.channelRepo.findById(channelId);
    if (!channel || !isMessageChannel(channel.type) || !(await this.canUserAccessChannel(userId, channelId))) {
      return { success: false, errorCode: ProtocolErrorCode.CHANNEL_NOT_FOUND, errorMessage: 'Canal não encontrado.' };
    }
    const message = await this.messageRepo.findById(messageId);
    if (!message || message.channelId !== channelId || message.isSystem || message.deletedAt ||
        !await this.canViewMessage(userId, message)) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Essa mensagem não pode receber reações.' };
    }
    if (!await this.canUserAccessChannel(userId, channelId, Permission.SEND_MESSAGES)) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Reação não permitida neste canal.' };
    }
    if (!canReact()) return { success: false, errorCode: ProtocolErrorCode.UNAUTHORIZED, errorMessage: 'Conexão encerrada.' };
    const result = await this.messageRepo.setReaction(messageId, userId, emoji, add);
    if (result === 'limit' || result === 'invalid') {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Reação indisponível ou limite de reações atingido.' };
    }
    return { success: true, event: result === 'changed' ? { ...parsed.data, userId, userNickname: actor.nickname } : undefined };
  }

  private async getReactions(messageIds: string[]): Promise<Map<string, MessageReaction[]>> {
    const result = new Map<string, MessageReaction[]>();
    for (const row of await this.messageRepo.listReactions(messageIds)) {
      let reactions = result.get(row.messageId);
      if (!reactions) { reactions = []; result.set(row.messageId, reactions); }
      let reaction = reactions.find((entry) => entry.emoji === row.emoji);
      if (!reaction) { reaction = { emoji: row.emoji, users: [] }; reactions.push(reaction); }
      reaction.users.push({ userId: row.userId, userNickname: row.userNickname });
    }
    return result;
  }

  public async sendMessage(
    userId: string,
    channelId: string,
    content: string,
    attachmentIds?: string[],
    replyToMessageId?: string,
    rawBlocks?: unknown,
    clientMessageId?: string,
    canSend: () => boolean = () => true,
    forward?: unknown,
    conceal?: unknown,
  ): Promise<{
    success: boolean;
    errorCode?: ProtocolErrorCode;
    errorMessage?: string;
    message?: ChatMessage;
    mentionedUserIds?: string[];
    replayed?: boolean;
  }> {
    // Check rate limit
    if (!this.rateLimiter.checkLimit(userId)) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.RATE_LIMITED,
        errorMessage: 'Você está enviando mensagens muito rápido. Aguarde alguns segundos.',
      };
    }

    if (clientMessageId !== undefined && !messageReferenceSchema.safeParse(clientMessageId).success) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Identificador de mensagem inválido.' };
    }
    if (attachmentIds !== undefined && (!Array.isArray(attachmentIds) ||
        attachmentIds.length > LIMITS.MAX_ATTACHMENTS_PER_MESSAGE ||
        new Set(attachmentIds).size !== attachmentIds.length ||
        attachmentIds.some(id => !messageReferenceSchema.safeParse(id).success))) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Anexos inválidos.' };
    }
    const parsedForward = forwardRequestSchema.optional().safeParse(forward);
    if (!parsedForward.success) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Encaminhamento inválido.' };
    }
    const parsedConceal = messageConcealRequestSchema.optional().safeParse(conceal);
    if (!parsedConceal.success) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Motivo da mensagem oculta inválido.' };
    }
    const channel = await this.channelRepo.findById(channelId);
    if (!channel || !isMessageChannel(channel.type) || !(await this.canUserAccessChannel(userId, channelId))) {
      return { success: false, errorCode: ProtocolErrorCode.CHANNEL_NOT_FOUND, errorMessage: 'Canal de conversa não encontrado' };
    }
    if (channel.forumLocked || channel.forumClosed) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Forum post is not accepting replies.' };
    }
    const replay = async (existing: MessageRecord) => {
      if (existing.userId !== userId || existing.channelId !== channelId || existing.isSystem || existing.botAuthor) {
        return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Identificador de mensagem já utilizado.' };
      }
      const [message] = await this.loadHistory(channelId, 1, undefined, existing.id, userId);
      return { success: true, message, replayed: true };
    };
    const existing = clientMessageId ? await this.messageRepo.findById(clientMessageId) : null;
    if (existing) return replay(existing);

    // Validate content. Attachment messages may carry an empty caption; plain
    // text messages must be non-empty (#11).
    const hasAttachments = !!(attachmentIds && attachmentIds.length > 0);
    const parsedBlocks = messageBlocksSchema.optional().safeParse(rawBlocks);
    if (!parsedBlocks.success) return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Blocos de mensagem inválidos.' };
    const blocks = parsedBlocks.data;
    if (blocks) {
      content = messageBlocksContent(blocks);
      replyToMessageId = blocks.find(block => block.type === 'reply')?.messageId;
      for (const block of blocks) {
        if (block.type === 'reply' && !(await this.isValidReply(channelId, block.messageId, true, userId))) {
          return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem de referência indisponível.' };
        }
      }
    }
    const server = await this.serverRepo.getServer();
    const schema = createMessageContentSchema(server?.maxMessageLength ?? LIMITS.MAX_MESSAGE_LENGTH, hasAttachments || !!blocks?.some(block => block.type === 'reply'));
    const parseResult = schema.safeParse(content ?? '');
    if (!parseResult.success) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.MESSAGE_TOO_LONG,
        errorMessage: parseResult.error.errors[0]?.message || 'Mensagem inválida',
      };
    }

    if (!(await this.isValidReply(channelId, replyToMessageId, !!blocks, userId))) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem de referência indisponível.' };
    }

    const forwarded = parsedForward.data
      ? await this.resolveForward(userId, channelId, parsedForward.data.sourceMessageId, parseResult.data, attachmentIds ?? [])
      : undefined;
    if (forwarded === null) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem encaminhada indisponível.' };
    }

    const user = await this.userRepo.findById(userId);
    if (!user) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.UNAUTHORIZED,
        errorMessage: 'Usuário não autenticado',
      };
    }

    const now = Date.now();
    const messageRecord: MessageRecord = {
      id: clientMessageId ?? uuidv4(),
      channelId,
      userId: user.id,
      content: parseResult.data,
      blocks,
      replyToMessageId,
      createdAt: now,
      isSystem: false,
      forwarded,
      concealed: parsedConceal.data,
    };

    const mentions = ChatService.mentionRows(messageRecord,
      await this.mentionedMembers(user.id, channelId, [messageRecord.content], server?.allowEveryoneMention !== false));
    if (!await this.canUserAccessChannel(userId, channelId, Permission.SEND_MESSAGES) ||
        attachmentIds?.length && !await this.canUserAccessChannel(userId, channelId, Permission.ATTACH_FILES)) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Envio não permitido neste canal.' };
    }
    if (attachmentIds?.length && !await this.attachmentService.canStore(attachmentIds)) {
      return { success: false, errorCode: ProtocolErrorCode.STORAGE_FULL,
        errorMessage: 'Os anexos não cabem no armazenamento do servidor. Se há mensagens apagadas que ainda podem ser restauradas, tente novamente após o prazo.' };
    }
    if (!canSend()) return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Access changed.' };
    const committed = await this.messageRepo.createChatMessage(messageRecord, attachmentIds ?? [], mentions);
    if (!committed) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Anexo indisponível. Selecione o arquivo novamente.' };
    }
    if (!committed.created) return replay(committed.message);
    if (attachmentIds?.length) {
      // The message is already sent: a cleanup that fails is retried by the next one with files.
      await this.attachmentService.makeRoomFor(messageRecord.id)
        .catch((error) => Logger.error('ATTACHMENT', 'Could not make room for the files of a message.', error));
    }
    const attachments = (await this.attachmentService.getForMessages([messageRecord.id])).get(messageRecord.id) ?? [];

    const chatMessage: ChatMessage = {
      id: messageRecord.id,
      channelId: messageRecord.channelId,
      userId: user.id,
      userNickname: user.nickname,
      userAvatarUrl: this.avatarStorage.getPublicUrl(user.avatarPath),
      content: messageRecord.content,
      createdAt: messageRecord.createdAt,
      isSystem: false,
      attachments: attachments.length > 0 ? attachments : undefined,
      reply: await this.resolveReply(messageRecord, userId),
      blocks: await this.resolveBlocks(messageRecord, userId),
      ...(messageRecord.forwarded ? { forwarded: messageRecord.forwarded } : {}),
      ...(messageRecord.concealed ? { concealed: messageRecord.concealed } : {}),
    };

    return {
      success: true,
      message: chatMessage,
      mentionedUserIds: mentions.map(mention => mention.userId),
    };
  }

  /**
   * Rewrites a message the caller wrote (#504).
   *
   * Only the author may edit, and only while the server allows it: editing
   * rewrites what other people already read, so it is a server-level decision
   * rather than a per-user one. System messages and already-deleted messages
   * are never editable.
   *
   * Mentions are deliberately *not* recomputed: pinging someone by editing a
   * message they already scrolled past would be a notification they cannot
   * trace back to anything they saw arrive.
   */
  public async editMessage(
    userId: string,
    channelId: string,
    messageId: string,
    content: string,
    canEdit: () => boolean = () => true,
  ): Promise<{ success: boolean; errorCode?: ProtocolErrorCode; errorMessage?: string; message?: ChatMessage }> {
    const server = await this.serverRepo.getServer();
    if (server?.allowMessageEdit === false) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.PERMISSION_DENIED,
        errorMessage: 'A edição de mensagens está desabilitada neste servidor.',
      };
    }

    const existing = await this.messageRepo.findById(messageId);
    if (this.polls?.repository.findByMessageId(messageId)) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Poll messages cannot be edited.' };
    }
    if (!existing || existing.channelId !== channelId || !await this.canViewMessage(userId, existing)) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.BAD_REQUEST,
        errorMessage: 'Mensagem não encontrada.',
      };
    }
    if (existing.isSystem || existing.deletedAt) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.BAD_REQUEST,
        errorMessage: 'Essa mensagem não pode ser editada.',
      };
    }
    if (existing.userId !== userId) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.PERMISSION_DENIED,
        errorMessage: 'Você só pode editar as suas próprias mensagens.',
      };
    }

    // An attachment message may end up with an empty caption; a plain text
    // message may not be emptied by an edit — that is what deleting is for.
    const attachments = (await this.attachmentService.getForMessages([messageId])).get(messageId) ?? [];
    const schema = createMessageContentSchema(server?.maxMessageLength ?? LIMITS.MAX_MESSAGE_LENGTH, attachments.length > 0);
    const parseResult = schema.safeParse(content ?? '');
    if (!parseResult.success) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.MESSAGE_TOO_LONG,
        errorMessage: parseResult.error.errors[0]?.message || 'Mensagem inválida',
      };
    }

    const editedAt = Date.now();
    const blocks: MessageBlock[] | undefined = existing.blocks
      ? [...existing.blocks.filter(block => block.type === 'reply'), { type: 'text', text: parseResult.data }] : undefined;
    if (!await this.canUserAccessChannel(userId, channelId, Permission.SEND_MESSAGES) || !canEdit()) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Edição não permitida neste canal.' };
    }
    await this.messageRepo.updateContent(messageId, parseResult.data, editedAt, blocks);

    const [message] = await this.loadHistory(channelId, 1, undefined, messageId, userId);
    if (!message || message.deletedAt) return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST,
      errorMessage: 'Essa mensagem não pode ser editada.' };
    return { success: true, message };
  }

  /**
   * Hides a sent message, changes its reason or shows it again (message-conceal).
   * Like deleting, the author does it to their own and a moderator to anyone's;
   * what a moderator hid, its author cannot show again.
   */
  public async concealMessage(
    userId: string,
    channelId: string,
    messageId: string,
    conceal: MessageConcealRequest | null,
    canModerate: boolean,
    canChange: () => boolean = () => true,
  ): Promise<BotMessageResult> {
    const existing = await this.messageRepo.findById(messageId);
    if (!existing || existing.channelId !== channelId || !await this.canViewMessage(userId, existing)) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem não encontrada.' };
    }
    if (existing.isSystem || existing.deletedAt) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Essa mensagem não pode ser ocultada.' };
    }
    const own = existing.userId === userId;
    if (!own && !canModerate) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Você só pode ocultar as suas próprias mensagens.' };
    }
    if (existing.concealed?.byModerator && !canModerate) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Um moderador ocultou essa mensagem.' };
    }
    if (!canChange()) return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED, errorMessage: 'Access changed.' };
    if (conceal || existing.concealed) {
      await this.messageRepo.updateConceal(messageId, conceal && { ...conceal, ...(own ? {} : { byModerator: true as const }) });
    }
    const [message] = await this.loadHistory(channelId, 1, undefined, messageId, userId);
    if (!message || message.deletedAt) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Essa mensagem não pode ser ocultada.' };
    }
    return { success: true, message };
  }

  /**
   * Deletes a message (#504). The row survives with an empty content and a
   * `deletedAt` stamp so readers see a "message deleted" placeholder where it
   * was, instead of the conversation silently reshuffling around a gap.
   *
   * `canModerate` is resolved by the caller from the permission layer, so this
   * service stays unaware of roles: authors delete their own, moderators delete
   * anyone's.
   */
  public async deleteMessage(
    userId: string,
    channelId: string,
    messageId: string,
    canModerate: boolean
  ): Promise<{ success: boolean; errorCode?: ProtocolErrorCode; errorMessage?: string; message?: ChatMessage }> {
    const existing = await this.messageRepo.findById(messageId);
    if (!existing || existing.channelId !== channelId || !await this.canViewMessage(userId, existing)) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.BAD_REQUEST,
        errorMessage: 'Mensagem não encontrada.',
      };
    }
    if (existing.isSystem) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.BAD_REQUEST,
        errorMessage: 'Mensagens do sistema não podem ser apagadas.',
      };
    }
    if (existing.userId !== userId && !canModerate) {
      return {
        success: false,
        errorCode: ProtocolErrorCode.PERMISSION_DENIED,
        errorMessage: 'Você só pode apagar as suas próprias mensagens.',
      };
    }

    // Already deleted: report success so a double click (or two moderators at
    // once) settles on the same state instead of raising an error.
    if (!existing.deletedAt) {
      const server = await this.serverRepo.getServer();
      const deletedAt = Date.now();
      await this.messageRepo.markDeleted(messageId, deletedAt, userId,
        deletedAt + (server?.messageDeleteUndoSeconds ?? LIMITS.MESSAGE_DELETE_UNDO_SECONDS) * 1000);
      this.polls?.closeForMessage(messageId, deletedAt);
    }

    const [message] = await this.loadHistory(channelId, 1, undefined, messageId, userId);
    return { success: true, message };
  }

  public async restoreMessage(
    userId: string, channelId: string, messageId: string, deletedAt: number, revision: number, canModerate: boolean,
  ): Promise<BotMessageResult> {
    if (!messageReferenceSchema.safeParse(messageId).success || !messageReferenceSchema.safeParse(channelId).success
      || !Number.isSafeInteger(deletedAt) || !Number.isSafeInteger(revision) || deletedAt <= 0 || revision < 1) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Restauração inválida.' };
    }
    const existing = await this.messageRepo.findById(messageId);
    if (!existing || existing.channelId !== channelId || existing.isSystem
      || !await this.canViewMessage(userId, existing)
      || !(await this.canUserAccessChannel(userId, channelId)) || !(await this.canUserReadMessages(userId, channelId))) {
      return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem indisponível.' };
    }
    if (existing.deletedByUserId !== userId || (existing.userId !== userId && !canModerate)) {
      return { success: false, errorCode: ProtocolErrorCode.PERMISSION_DENIED,
        errorMessage: 'Somente quem fez a exclusão pode desfazê-la, mantendo a permissão original.' };
    }
    const restored = await this.messageRepo.restoreDeleted(messageId, userId, deletedAt, revision, Date.now());
    if (!restored) return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST,
      errorMessage: 'O prazo para desfazer expirou ou a mensagem já mudou.' };
    const [message] = await this.loadHistory(channelId, 1, undefined, messageId, userId);
    if (!message) return { success: false, errorCode: ProtocolErrorCode.BAD_REQUEST, errorMessage: 'Mensagem indisponível.' };
    return { success: true, message };
  }

  public async expireDeletedMessages(): Promise<void> {
    const now = Date.now();
    const messageIds = await this.messageRepo.listExpiredDeletionMessageIds(now);
    // Swept every few seconds; an undo backup only expires with its message (S-APP-3).
    if (messageIds.length === 0) return;
    this.polls?.deleteForMessages(messageIds);
    // Before the purge below stops listing them, so a failure is retried on the next sweep.
    await this.attachmentService.purgeForMessages(messageIds);
    await this.messageRepo.purgeExpiredDeletions(now);
  }

  /**
   * The members a message mentions (#14), among those who may read its channel, never
   * its author. `MentionMatcher` is the same rule the client uses for the cue, the @
   * badge and the highlight, over the same names — members only, so presence never
   * changes who a message mentions — and whoever is pinged sees the mention marked.
   * Whoever any of `texts` mentions counts: a bot may word a post differently in
   * each language.
   *
   * `@todos` / `@everyone` mentions everyone who can see the channel, when the
   * server allows it (#464).
   */
  private async mentionedMembers(
    authorId: string,
    channelId: string,
    texts: readonly string[],
    allowEveryone: boolean,
  ): Promise<string[]> {
    const written = texts.filter(text => text.includes('@'));
    if (!written.length) return [];

    const allUsers = await this.userRepo.listAll();
    const matcher = new MentionMatcher(allUsers.map(candidate => candidate.nickname), { everyone: allowEveryone });
    const found = written.flatMap(text => matcher.find(text));
    if (!found.length) return [];
    const mentionsEveryone = found.some(mention => mention.everyone);
    const named = new Set(found.map(mention => mention.name.toLowerCase()));

    const candidates = allUsers.filter(candidate => candidate.id !== authorId
      && (mentionsEveryone || named.has(candidate.nickname.trim().toLowerCase())));
    const readers = await this.readersOf(channelId, candidates.map(candidate => candidate.id));
    return candidates.filter(candidate => readers.has(candidate.id)).map(candidate => candidate.id);
  }

  /** The unread mention rows (#14) a stored message leaves for these members. */
  private static mentionRows(message: MessageRecord, userIds: readonly string[]): MentionRecord[] {
    return userIds.map(userId => ({
      id: uuidv4(), userId, channelId: message.channelId, messageId: message.id, createdAt: message.createdAt,
    }));
  }

  /** Clears unread mentions for a user in a channel when they open it (#14). */
  public async markMentionsRead(userId: string, channelId: string): Promise<void> {
    await this.mentionRepo.clearForUserChannel(userId, channelId);
  }

  public async loadHistory(
    channelId: string,
    limit: number = LIMITS.MAX_HISTORY_MESSAGES_INITIAL,
    beforeTimestamp?: number,
    aroundMessageId?: string,
    viewerUserId?: string,
  ): Promise<ChatMessage[]> {
    const boundedLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(LIMITS.MAX_HISTORY_MESSAGES_INITIAL, Math.floor(limit)))
      : LIMITS.MAX_HISTORY_MESSAGES_INITIAL;
    const viewer = this.messageViewer(viewerUserId);
    const target = aroundMessageId ? await this.messageRepo.findById(aroundMessageId) : null;
    if (aroundMessageId && (!target || target.channelId !== channelId || !await viewer.canView(target))) return [];
    const rawMessages = target
      ? [...(boundedLimit > 1
        ? await this.messageRepo.listByChannel(channelId, LIMITS.MAX_HISTORY_MESSAGES_INITIAL, target.createdAt)
        : []), target]
      : await this.messageRepo.listByChannel(channelId, LIMITS.MAX_HISTORY_MESSAGES_INITIAL, beforeTimestamp);
    return this.hydrateVisible(newestPage(await viewer.visible(rawMessages), boundedLimit), viewerUserId, viewer);
  }

  /** Shared by history and search so replies, blocks and deleted content have one policy. */
  public async hydrateMessages(rawMessages: MessageRecord[], viewerUserId?: string): Promise<ChatMessage[]> {
    const viewer = this.messageViewer(viewerUserId);
    return this.hydrateVisible(await viewer.visible(rawMessages), viewerUserId, viewer);
  }

  /**
   * Messages that are not deleted, by id, as their channel sees them: for
   * changes nobody made through the message itself, such as a file removed.
   */
  public async loadMessages(messageIds: readonly string[]): Promise<ChatMessage[]> {
    const records = await Promise.all(messageIds.map((id) => this.messageRepo.findById(id)));
    return this.hydrateMessages(records.filter((record): record is MessageRecord => record !== null && !record.deletedAt));
  }

  private async hydrateVisible(
    visibleMessages: MessageRecord[], viewerUserId: string | undefined, viewer: MessageViewer,
  ): Promise<ChatMessage[]> {
    const uniqueUserIds = [...new Set(visibleMessages.map((m) => m.userId))];
    const users = await this.userRepo.findByIds(uniqueUserIds);
    const userMap = new Map(users.map((u) => [u.id, u]));

    const attachmentsByMessage = await this.attachmentService.getForMessages(visibleMessages.map((m) => m.id));
    const reactionsByMessage = await this.getReactions(visibleMessages.filter((m) => !m.deletedAt && !m.isSystem).map((m) => m.id));
    const pollsByMessage = await this.polls?.pollsForMessages(
      visibleMessages.filter(message => !message.deletedAt).map(message => message.id),
      viewerUserId,
    ) ?? new Map();

    return Promise.all(visibleMessages.map(async (m) => {
      const user = userMap.get(m.userId);
      // A deleted message keeps its row but nothing of its content: its files
      // must not travel to clients either (#504).
      const attachments = m.deletedAt ? undefined : attachmentsByMessage.get(m.id);
      return {
        id: m.id,
        channelId: m.channelId,
        userId: m.userId,
        userNickname: m.botAuthor?.name ?? user?.nickname ?? 'Usuário Desconhecido',
        userAvatarUrl: this.avatarStorage.getPublicUrl(m.botAuthor?.avatarPath ?? user?.avatarPath),
        isBot: !!m.botAuthor,
        botCommand: m.botCommand,
        content: m.deletedAt ? '' : m.content,
        localizations: m.deletedAt ? undefined : m.localizations,
        createdAt: m.createdAt,
        isSystem: m.isSystem,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
        editedAt: m.editedAt ?? null,
        deletedAt: m.deletedAt ?? null,
        revision: m.revision ?? 0,
        deletedByUserId: m.deletedByUserId,
        deleteUndoUntil: m.deleteUndoUntil,
        reactions: reactionsByMessage.get(m.id) ?? [],
        reply: await this.resolveReply(m, viewerUserId, viewer),
        blocks: await this.resolveBlocks(m, viewerUserId, viewer),
        poll: pollsByMessage.get(m.id),
        ...(m.forwarded ? { forwarded: m.forwarded } : {}),
        ...(m.concealed && !m.deletedAt ? { concealed: m.concealed } : {}),
      };
    }));
  }
}
