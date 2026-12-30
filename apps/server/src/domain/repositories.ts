import { AttachmentRecord, BotRecord, ChannelRecord, MentionRecord, MessageRecord, NativePollRecord, NativePollVoterRecord, NewServerRecord, RoleRecord, ServerRecord, StoredFileQuery, StoredFileRecord, UserRecord, UserRoleRecord, VoiceRestrictions } from './entities';
import type { AttachmentRemover, BotSelector, ServerFilesCursor } from '@monky/shared';
import type { BotSettingsRecord } from './entities';

export interface IBotPermissionRepository {
  findById(botId: string): import('@monky/shared').BotPermissions | undefined;
  /** Every bot with its stored state, keyed by bot id. */
  listAll(): Map<string, import('@monky/shared').BotPermissions>;
  save(botId: string, permissions: import('@monky/shared').BotPermissions): void;
  transaction<T>(operation: () => T): T;
}

export interface BotStorageObjectRecord {
  botId: string;
  key: string;
  /** Name of the file in the bot's directory; never derived from the key. */
  filename: string;
  sizeBytes: number;
  contentType: string | null;
  updatedAt: number;
}

export interface IBotStorageRepository {
  find(botId: string, key: string): BotStorageObjectRecord | undefined;
  /** Keys starting with `prefix`, after `after`, in key order. */
  list(botId: string, prefix: string, after: string | undefined, limit: number): BotStorageObjectRecord[];
  usage(botId: string): { usedBytes: number; objectCount: number };
  save(record: BotStorageObjectRecord): void;
  delete(botId: string, key: string): void;
  /** Removes every object of the bot and returns what was removed. */
  deleteAll(botId: string): BotStorageObjectRecord[];
  quota(botId: string): number | undefined;
  setQuota(botId: string, maxBytes: number): void;
  botExists(botId: string): boolean;
  /** Every bot id together with the files its objects reference, for startup reconciliation. */
  references(): Map<string, Set<string>>;
  transaction<T>(operation: () => T): T;
}

export interface IBotSettingsRepository {
  /** Existing bots without a declaration return an empty revision-zero record. */
  findById(botId: string): BotSettingsRecord | undefined;
  save(record: BotSettingsRecord): void;
  transaction<T>(operation: () => T): T;
}

export interface IBotSelectorRepository {
  findById(id: string): BotSelector | undefined;
  list(botId?: string, channelId?: string): BotSelector[];
  listExpired(now: number): BotSelector[];
  countOpen(botId: string): number;
  create(selector: BotSelector): void;
  save(selector: BotSelector): void;
  /** Vote and closing-condition updates must commit together without yielding. */
  transaction<T>(operation: () => T): T;
}

export interface IServerRepository {
  getServer(): Promise<ServerRecord | null>;
  createServer(server: NewServerRecord): Promise<void>;
  updateServer(server: Partial<ServerRecord>): Promise<void>;
}

export interface IServerIdentityRepository {
  /** The server's Ed25519 identity as PKCS#8 DER hex, stored by `createIdentityKey` once (#821). */
  getIdentityKey(): Promise<string | null>;
  /** Stores the identity unless one exists already, and returns the one kept. */
  createIdentityKey(privateKeyHex: string, createdAt: number): Promise<string>;
}

/** The pending owner link (owner-claim): only the SHA-256 of its secret is ever stored. */
export interface IServerOwnerClaimRepository {
  getOwnerClaimHash(): Promise<string | null>;
  /** Replaces the pending claim, so every older owner link stops working. */
  setOwnerClaimHash(hash: string): Promise<void>;
  /**
   * Makes `userId` the owner and clears the claim in one statement, only while
   * `hash` is still the pending claim and nobody owns the server. False when
   * another sign-in got there first.
   */
  consumeOwnerClaim(hash: string, userId: string): Promise<boolean>;
}

export interface ServerAuditQuery {
  before?: number;
  after?: number;
  category?: string;
  /** Already normalized like the stored search text. */
  search?: string;
  /** Entries created before this instant are past retention and never returned. */
  createdSince: number;
  limit: number;
}

/** Synchronous so recording never yields between an action and its audit entry. */
export interface IServerAuditRepository {
  append(entry: Omit<import('@monky/shared').ServerAuditEntry, 'id'>, category: string, searchText: string): void;
  /** Newest first, at most `limit` entries. */
  list(query: ServerAuditQuery): import('@monky/shared').ServerAuditEntry[];
  /**
   * Deletes entries older than `createdBefore`, then keeps only the newest
   * `keepActivity` of `activityActions` and the newest `keepOther` of the rest.
   */
  prune(createdBefore: number, activityActions: readonly string[], keepActivity: number, keepOther: number): void;
}

export interface IUserRepository {
  findById(id: string): Promise<UserRecord | null>;
  findByClientId(clientId: string): Promise<UserRecord | null>;
  findByPublicKey(publicKey: string): Promise<UserRecord | null>;
  findByNickname(nickname: string): Promise<UserRecord | null>;
  create(user: UserRecord): Promise<void>;
  update(id: string, updates: Partial<UserRecord>): Promise<void>;
  delete(id: string): Promise<void>;
  findByIds(ids: string[]): Promise<UserRecord[]>;
  listAll(): Promise<UserRecord[]>;
  /** Registered members, which is what the membership cap counts (#403). */
  count(): Promise<number>;
  /** Whether the member signed in bound to this server's key once, and must from now on (#821). */
  requiresServerKey(id: string): Promise<boolean>;
  requireServerKey(id: string): Promise<void>;
}

export interface IVoiceRestrictionRepository {
  // Synchronous reads/writes keep admission and moderation atomic with the live voice roster.
  getForUser(userId: string): VoiceRestrictions;
  save(userId: string, restrictions: VoiceRestrictions): void;
}

export interface IChannelRepository {
  findById(id: string): Promise<ChannelRecord | null>;
  listByServerId(serverId: string): Promise<ChannelRecord[]>;
  create(channel: ChannelRecord): Promise<void>;
  /** Applies a partial edit; `allowedRoleIds`, when given, replaces the set (#384). */
  update(id: string, updates: Partial<Omit<ChannelRecord, 'id' | 'serverId'>>): Promise<void>;
  delete(id: string): Promise<void>;
  updatePosition(id: string, position: number): Promise<void>;
  updatePositions?(positions: Array<{ channelId: string; position: number }>): Promise<void>;
}

export interface ICategoryRepository {
  listByServerId(serverId: string): Promise<import('@monky/shared').ChannelCategory[]>;
  findById(id: string): Promise<import('@monky/shared').ChannelCategory | null>;
  create(category: import('@monky/shared').ChannelCategory): Promise<void>;
  update(id: string, updates: Partial<Pick<import('@monky/shared').ChannelCategory, 'name' | 'isPrivate' | 'allowedRoleIds' | 'permissionOverwrites'>>): Promise<void>;
  /** Detaches children and snapshots inherited ACLs in the same transaction. */
  deletePreservingAccess(id: string): Promise<void>;
  reorder(orderedIds: string[]): Promise<void>;
  /** Writes root positions shared with loose channels, in one transaction. */
  updatePositions(positions: Array<{ categoryId: string; position: number }>): Promise<void>;
}

export interface IMessageRepository {
  /** Atomically commits a human message, its attachments and mentions; retries do not repeat side effects. */
  createChatMessage(message: MessageRecord, attachmentIds: string[], mentions: MentionRecord[]): Promise<{
    message: MessageRecord; created: boolean;
  } | null>;
  /** Stores a bot post with its mentions; a retry returns the first copy without recording them again. */
  createBotMessage(message: MessageRecord, mentions?: MentionRecord[]): Promise<MessageRecord | null>;
  setReaction(messageId: string, userId: string, emoji: string, add: boolean): Promise<'changed' | 'unchanged' | 'limit' | 'invalid'>;
  listReactions(messageIds: string[]): Promise<import('./entities').MessageReactionRecord[]>;
  create(message: MessageRecord): Promise<void>;
  findById(messageId: string): Promise<MessageRecord | null>;
  listByChannel(channelId: string, limit: number, beforeTimestamp?: number): Promise<MessageRecord[]>;
  /** Rewrites the content of a message and stamps it as edited (#504). */
  updateContent(messageId: string, content: string, editedAt: number, blocks?: import('@monky/shared').MessageBlock[]): Promise<void>;
  /** Hides a message, changes its reason or, with null, shows it again (message-conceal). */
  updateConceal(messageId: string, conceal: import('@monky/shared').MessageConceal | null): Promise<void>;
  /** Blanks a message's content and stamps it as deleted, keeping the row (#504). */
  markDeleted(messageId: string, deletedAt: number, actorId?: string, undoUntil?: number): Promise<void>;
  restoreDeleted(messageId: string, actorId: string, deletedAt: number, revision: number, now: number): Promise<boolean>;
  listExpiredDeletionMessageIds(now: number): Promise<string[]>;
  purgeExpiredDeletions(now: number): Promise<void>;
  deleteByChannel(channelId: string): Promise<void>;
  countAll(): Promise<number>;
}

export interface INativePollRepository {
  messageExists(messageId: string): boolean;
  findById(id: string): NativePollRecord | undefined;
  findByMessageId(messageId: string): NativePollRecord | undefined;
  findByMessageIds(messageIds: string[]): NativePollRecord[];
  listByChannel(channelId: string): NativePollRecord[];
  listActiveLiveActions(now: number): NativePollRecord[];
  createWithMessage(poll: NativePollRecord, message: MessageRecord): { poll: NativePollRecord; created: boolean };
  vote(id: string, userId: string, optionIds: string[], now: number): NativePollRecord | undefined;
  /** Stores an edited open poll; votes for answers outside `poll.options` are discarded. */
  edit(poll: NativePollRecord, singleAnswer: boolean, now: number): NativePollRecord | undefined;
  closeExpired(now: number): NativePollRecord[];
  closeById(id: string, now: number): NativePollRecord | undefined;
  closeByMessageId(messageId: string, now: number): NativePollRecord | undefined;
  deleteByMessageIds(messageIds: string[]): void;
  voteCounts(id: string): Map<string, number>;
  voterCount(id: string): number;
  votesForUser(id: string, userId: string): string[];
  /** Voters per answer in voting order, at most `limitPerOption` each when given. */
  votersByOption(id: string, limitPerOption?: number): Map<string, NativePollVoterRecord[]>;
}

export interface IMentionRepository {
  add(mention: MentionRecord): Promise<void>;
  /** Distinct channel ids where the user currently has unread mentions. */
  listChannelIdsForUser(userId: string): Promise<string[]>;
  /** Clears all unread mentions for a user in a specific channel (channel opened). */
  clearForUserChannel(userId: string, channelId: string): Promise<void>;
}

export interface IAttachmentRepository {
  create(att: AttachmentRecord): Promise<void>;
  findByIds(ids: string[]): Promise<AttachmentRecord[]>;
  listByMessageIds(messageIds: string[]): Promise<AttachmentRecord[]>;
  /** Bytes the files of sent messages take — the current storage usage. An upload counts only once its message is sent. */
  sumActiveBytes(): Promise<number>;
  /** Bytes of files the cleanup may not take: their message was deleted, but can still be restored. */
  sumRestorableBytes(): Promise<number>;
  /** Oldest files of sent messages first, for FIFO eviction, leaving out those of `exceptMessageId`. */
  listOldestActive(limit: number, exceptMessageId?: string): Promise<AttachmentRecord[]>;
  /** Bytes of the uploads still waiting for their message. */
  sumPendingBytes(): Promise<number>;
  /** The waiting uploads that add up to at least `bytes`: those of `userId` first, then the oldest. */
  listPendingToFree(bytes: number, userId: string): Promise<AttachmentRecord[]>;
  /**
   * Removes files whose message stays: clears filename, sets evicted=1 and who
   * removed them, and advances the revision of their messages, so a client
   * keeps this state over an older copy of the message. Rows already evicted
   * are left as they are. Returns the rows it changed, as they were.
   */
  markRemoved(ids: readonly string[], removedBy: AttachmentRemover): Promise<AttachmentRecord[]>;
  /**
   * Where, in the order of `listOldestActive`, the cleanup that has to free
   * `bytes` stops: the date and id of the last file it would remove, or null
   * when there is nothing to remove.
   */
  removalCutoff(bytes: number): Promise<ServerFilesCursor | null>;
  /** A page of the files kept by sent messages that are not deleted, in the channels given. */
  listStored(query: StoredFileQuery): Promise<StoredFileRecord[]>;
  /** How many of those files match, and their size, regardless of the page. */
  countStored(query: Omit<StoredFileQuery, 'after' | 'limit'>): Promise<{ count: number; bytes: number }>;
  /** Pending uploads (never linked to a message) older than a cutoff. */
  listPendingBefore(timestamp: number): Promise<AttachmentRecord[]>;
  /** Hard-deletes a row. */
  deleteById(id: string): Promise<void>;
  /** Hard-deletes an upload that is still waiting for its message; false when it was sent meanwhile. */
  deletePending(id: string): Promise<boolean>;
  /** All on-disk filenames still referenced by non-evicted rows (reconciliation). */
  listActiveFilenames(): Promise<string[]>;
  /** Everything posted in a channel and, for a forum, in its topics. */
  listByChannelWithTopics(channelId: string): Promise<AttachmentRecord[]>;
  /**
   * Rows nothing can show anymore: their channel (or a topic's forum) is gone,
   * or their message is gone or deleted beyond its undo window at `now`.
   */
  listUnreachable(now: number): Promise<AttachmentRecord[]>;
}

export interface IRoleRepository {
  findById(id: string): Promise<RoleRecord | null>;
  findByName(name: string): Promise<RoleRecord | null>;
  listAll(): Promise<RoleRecord[]>;
  listRolesForUser(userId: string): Promise<RoleRecord[]>;
  listUserRoles(): Promise<UserRoleRecord[]>;
  getDefaultRoles(): Promise<RoleRecord[]>;
  create(role: RoleRecord): Promise<void>;
  update(roleId: string, updates: Partial<RoleRecord>): Promise<void>;
  delete(roleId: string): Promise<void>;
  assignRole(userId: string, roleId: string): Promise<void>;
  unassignRole(userId: string, roleId: string): Promise<void>;
  hasRole(userId: string, roleId: string): Promise<boolean>;
}

export interface IBotRepository {
  create(bot: BotRecord): Promise<void>;
  findById(id: string): Promise<BotRecord | null>;
  findByTokenHash(tokenHash: string): Promise<BotRecord | null>;
  listAll(): Promise<BotRecord[]>;
  /** Update selected fields (e.g. binding the public key on TOFU). */
  update(id: string, updates: Partial<BotRecord>): Promise<void>;
  delete(id: string): Promise<void>;
  count(): Promise<number>;
}
