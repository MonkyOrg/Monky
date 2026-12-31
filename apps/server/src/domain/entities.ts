import { ChannelType, UserStatus, VoiceMode, type AttachmentRemover, type ServerFilesCursor, type ServerFilesSort } from '@monky/shared';

export type { VoiceRestrictions } from '@monky/shared';

/**
 * The server's settings as `getServer()` reads them: every one holds its
 * value, with the defaults already applied (SERVER_SETTING_DEFAULTS), so no
 * reader repeats them (S-APP-10).
 */
export interface ServerRecord {
  everyonePermissions: number;
  maxMessageLength: number;
  id: string;
  name: string;
  passwordHash: string;
  createdAt: number;
  maxUsers: number;
  ownerUserId: string | null;
  allowSoundboard: boolean;
  dmRelayEnabled: boolean;
  recentSoundCacheEnabled: boolean;
  recentSoundCacheLimit: number;
  /** Whether `@todos` / `@everyone` pings the whole channel (#464). */
  allowEveryoneMention: boolean;
  allowMessageEdit: boolean;
  messageDeleteUndoSeconds: number;
  /**
   * Whether role badges in the member list are shown to everyone (#530).
   * When off, a badge is only visible to members who hold that same role.
   */
  showRoleBadgesToEveryone: boolean;
  /** Voice mode ('p2p' | 'sfu') (#515). */
  voiceMode: VoiceMode;
  iconPath: string | null;
  // Attachment storage limits in bytes (#11); null → shared defaults.
  maxAttachmentFileBytes: number | null;
  maxAttachmentStorageBytes: number | null;
  /** Whether the built-in TURN relay should run alongside the server (#425). */
  turnEnabled: boolean;
  /** Voice channel idle members are moved to; null when the server has none. */
  afkChannelId: string | null;
  /** One of AFK_TIMEOUT_OPTIONS_SECONDS. */
  afkTimeoutSeconds: number;
  /** Maximum number of bots allowed on this server (#569). */
  maxBots: number;
  /**
   * Shared secret backing TURN's REST-API credentials (#425).
   *
   * Never leaves the server: clients only ever receive values derived from it.
   * Null until the relay is enabled for the first time.
   */
  turnSecret: string | null;
}

/** What creating the server takes: the settings left out start at their defaults. */
export type NewServerRecord = Pick<ServerRecord, 'id' | 'name' | 'passwordHash' | 'createdAt' | 'maxUsers'> & Partial<ServerRecord>;

export interface UserRecord {
  guest?: boolean;
  id: string;
  clientId: string;
  publicKey: string | null;
  nickname: string;
  avatarPath: string | null;
  createdAt: number;
  lastSeenAt: number;
}

export interface ChannelRecord {
  permissionOverwrites?: import('@monky/shared').ChannelPermissionOverwrite[];
  forumId?: string | null;
  forumLocked?: boolean;
  forumClosed?: boolean;
  categoryId?: string | null;
  inheritCategoryPermissions?: boolean;
  botCommandsEnabled: boolean;
  id: string;
  serverId: string;
  name: string;
  type: ChannelType;
  position: number;
  createdAt: number;
  /** Voice user limit; 0 means none. */
  maxParticipants: number;
  /** Effective privacy, including inherited category access. */
  isPrivate: boolean;
  /** Effective allowed roles. Repository reads resolve inheritance centrally. */
  allowedRoleIds: string[];
}

export interface MessageRecord {
  blocks?: import('@monky/shared').MessageBlock[];
  localizations?: import('@monky/shared').BotMessageLocalizations;
  replyToMessageId?: string;
  /** The owner backs the existing user FK; readers expose the bot's real ID. */
  botAuthor?: { id: string; name: string; avatarPath: string | null; ownerUserId: string };
  botCommand?: import('@monky/shared').BotCommandContext;
  id: string;
  channelId: string;
  userId: string;
  content: string;
  createdAt: number;
  isSystem?: boolean;
  /** Set when the author rewrote the message (#504). */
  editedAt?: number | null;
  /** Set when the message was deleted; its content is blanked at the same time (#504). */
  deletedAt?: number | null;
  revision?: number;
  deletedByUserId?: string | null;
  deleteUndoUntil?: number | null;
  /** Set when the message was forwarded (message-forward); resolved by the server at send time. */
  forwarded?: import('@monky/shared').MessageForward;
  /** Set while the message is hidden (message-conceal). */
  concealed?: import('@monky/shared').MessageConceal;
}

export interface NativePollRecord {
  id: string;
  messageId: string;
  channelId: string;
  creatorUserId: string;
  question: string;
  allowMultiple: boolean;
  /** Voters stay hidden from every member, including the creator. */
  anonymousVotes: boolean;
  imagePaths: string[];
  options: Array<{ id: string; label: string; emoji: string | null }>;
  allowChange: boolean;
  closesAt: number | null;
  maxVoters: number | null;
  closedAt: number | null;
  liveAction: boolean;
  createdAt: number;
  revision: number;
  audience: import('@monky/shared').ResourceAudience;
}

export interface NativePollVoterRecord {
  userId: string;
  nickname: string;
  avatarPath: string | null;
}

export interface MentionRecord {
  id: string;
  userId: string;
  channelId: string;
  messageId: string;
  createdAt: number;
}

export interface MessageReactionRecord {
  messageId: string;
  userId: string;
  userNickname: string;
  emoji: string;
}

// A file attached to a chat message (#11). `messageId` is null while the upload
// is pending (before the message is sent). `filename` is the on-disk name, empty
// once the row has been evicted: by the FIFO storage cleanup or by a manager,
// as `removedBy` says.
export interface AttachmentRecord {
  id: string;
  messageId: string | null;
  channelId: string;
  userId: string;
  kind: 'image' | 'video' | 'file';
  filename: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  evicted?: boolean;
  removedBy?: AttachmentRemover | null;
  createdAt: number;
}

/** A file the server keeps, as its managers list it. */
export interface StoredFileRecord extends AttachmentRecord {
  messageId: string;
  uploaderName: string | null;
}

/** How the managers' list is read: its order, a part of the name, where the page starts and which channels it covers. */
export interface StoredFileQuery {
  sort: ServerFilesSort;
  query?: string;
  after?: ServerFilesCursor;
  channelIds: readonly string[];
  limit: number;
}

export interface RoleRecord {
  id: string;
  name: string;
  color: string | null;
  position: number;
  /** Bits the role grants on top of Everyone. */
  permissions: number;
  isDefault: boolean;
  createdAt: number;
}

export interface UserRoleRecord {
  userId: string;
  roleId: string;
}

/** A bot account registered on the server (#569). */
export interface BotRecord {
  id: string;
  /** Human-readable name shown in the member list. */
  name: string;
  /** True until a newly reserved manual link receives the bot's identity. */
  profilePending: boolean;
  /** Token hash (bcrypt or sha256-hex); the plain token is never stored. */
  tokenHash: string;
  avatarPath: string | null;
  /** The public key bound on first connection (TOFU). Null until bound. */
  boundPublicKey: string | null;
  /** The user who created this bot. */
  createdByUserId: string;
  createdAt: number;
  /** Last protocol presented by this bound bot; null for pre-migration links. */
  lastProtocolVersion?: number | null;
  /** Manifest URL used to install this bot; null for token links and bots installed before migration 052. */
  manifestUrl?: string | null;
  /** Proved it holds its private key once (bot-key-proof), so it may never sign in without that proof again. */
  keyProofRequired?: boolean;
}

export interface BotSettingsRecord {
  botId: string;
  definition: import('@monky/shared').BotSettingsDefinition;
  serverOverrides: import('@monky/shared').BotFormValues;
  schemaRevision: number;
  revision: number;
  downloadsSound: boolean;
}
