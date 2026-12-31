import { AttachmentStorageInfo, BotCommandContext, BotInfo, ChannelSummary, ChannelType, ChatMessage, CommandOption, CustomStatus, Role, RtcTransportPurpose, ServerDetails, SlashCommand, TurnAvailability, TurnInstallStage, UserActivity, UserRoleSummary, UserSummary, VoiceMode, VoiceParticipantState, VoiceRestrictions, WebRtcSignalPayload } from './models.js';
import type {
  BotForm, BotFormValues, BotSettingsContext, BotSettingsDefinition, BotSettingsListResponse,
  BotSettingsPatch, BotSettingsSnapshot, BotServerSettingsSnapshot, CommandAutocompleteResult, CommandValues,
} from './botInteractions.js';
import type { SoundDownloadRequest, SoundDownloadResult } from './soundDownloads.js';
import type { CommandCallerContext, LocalCommandPreparation } from './localExecutionProtocol.js';
import type { ServerShutdownReason } from './serverLifecycle.js';
import type { BotCapability, BotPermissions } from './botPermissions.js';
import type { NativeScreenSource } from './screenSharing.js';
import type { SfuDtlsParameters, SfuMediaAppData } from './validators.js';

export enum ProtocolErrorCode {
  IDENTITY_BANNED = 'IDENTITY_BANNED',
  GUEST_OWNER_REQUIRED = 'GUEST_OWNER_REQUIRED',
  /** The owner link (owner-claim) is wrong, already used, or the server already has an owner. */
  OWNER_CLAIM_INVALID = 'OWNER_CLAIM_INVALID',
  AUTH_INVALID_PASSWORD = 'AUTH_INVALID_PASSWORD',
  NICKNAME_ALREADY_EXISTS = 'NICKNAME_ALREADY_EXISTS',
  NICKNAME_INVALID = 'NICKNAME_INVALID',
  CHANNEL_NOT_FOUND = 'CHANNEL_NOT_FOUND',
  CHANNEL_FULL = 'CHANNEL_FULL',
  MESSAGE_TOO_LONG = 'MESSAGE_TOO_LONG',
  RATE_LIMITED = 'RATE_LIMITED',
  /**
   * Tentativas de conexão limitadas por IP (#372). Separado de RATE_LIMITED
   * porque o cliente traduz por código: reusar aquele mostraria "você está
   * enviando mensagens rápido demais" para quem nem entrou no servidor.
   */
  AUTH_RATE_LIMITED = 'AUTH_RATE_LIMITED',
  AVATAR_TOO_LARGE = 'AVATAR_TOO_LARGE',
  AVATAR_INVALID_TYPE = 'AVATAR_INVALID_TYPE',
  ATTACHMENT_TOO_LARGE = 'ATTACHMENT_TOO_LARGE',
  ATTACHMENT_INVALID_TYPE = 'ATTACHMENT_INVALID_TYPE',
  STORAGE_FULL = 'STORAGE_FULL',
  SERVER_FULL = 'SERVER_FULL',
  PROTOCOL_VERSION_UNSUPPORTED = 'PROTOCOL_VERSION_UNSUPPORTED',
  /** The app or the server is too old for this feature: updating one of them makes it work. */
  FEATURE_REQUIRES_UPDATE = 'FEATURE_REQUIRES_UPDATE',
  /**
   * This server does not offer the feature at all (it was started without the service behind it),
   * so updating changes nothing. Sent only to peers that announce `feature-unavailable`; older ones
   * keep the code each route answered before.
   */
  FEATURE_UNAVAILABLE = 'FEATURE_UNAVAILABLE',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
  UNAUTHORIZED = 'UNAUTHORIZED',
  PERMISSION_DENIED = 'PERMISSION_DENIED',
  BAD_REQUEST = 'BAD_REQUEST',
  COMMUNITY_INVALID = 'COMMUNITY_INVALID',
  COMMUNITY_CONFLICT = 'COMMUNITY_CONFLICT',
  FORUM_INVALID = 'FORUM_INVALID',
  MESSAGE_SEARCH_INVALID = 'MESSAGE_SEARCH_INVALID',
  BOT_OFFLINE = 'BOT_OFFLINE',
  DM_RELAY_DISABLED = 'DM_RELAY_DISABLED',
  BOT_COMMAND_NOT_FOUND = 'BOT_COMMAND_NOT_FOUND',
  BOT_INVALID_OPTIONS = 'BOT_INVALID_OPTIONS',
  BOT_INTERACTION_EXPIRED = 'BOT_INTERACTION_EXPIRED',
  BOT_INTERACTION_INVALID = 'BOT_INTERACTION_INVALID',
  BOT_SCREEN_CONFLICT = 'BOT_SCREEN_CONFLICT',
  BOT_SCREEN_NOT_FOUND = 'BOT_SCREEN_NOT_FOUND',
  MINIAPP_BROWSER_DESKTOP_REQUIRED = 'MINIAPP_BROWSER_DESKTOP_REQUIRED',
  BOT_COMMAND_BUSY = 'BOT_COMMAND_BUSY',
  BOT_VOICE_REQUIRED = 'BOT_VOICE_REQUIRED',
  BOT_VOICE_CHANNEL_MISMATCH = 'BOT_VOICE_CHANNEL_MISMATCH',
  BOT_INVALID_PROFILE = 'BOT_INVALID_PROFILE',
  BOT_SETTINGS_INVALID = 'BOT_SETTINGS_INVALID',
  BOT_SETTINGS_CONFLICT = 'BOT_SETTINGS_CONFLICT',
  BOT_PERMISSIONS_REQUIRED = 'BOT_PERMISSIONS_REQUIRED',
  BOT_CAPABILITIES_INVALID = 'BOT_CAPABILITIES_INVALID',
  BOT_PERMISSIONS_CONFLICT = 'BOT_PERMISSIONS_CONFLICT',
  BOT_MANIFEST_CHANGED = 'BOT_MANIFEST_CHANGED',
  /**
   * The relay cannot run on the host. Kept apart from BAD_REQUEST so the
   * client can explain what to do instead of showing a generic message (#429).
   */
  TURN_UNAVAILABLE = 'TURN_UNAVAILABLE',
  /**
   * The SFU cannot carry media on this host — typically a media port that is
   * blocked or already taken. Same intent as TURN_UNAVAILABLE: the switch is
   * refused with an actionable reason instead of being accepted and silently
   * degrading to P2P (#515).
   */
  SFU_UNAVAILABLE = 'SFU_UNAVAILABLE',
  VOICE_RECONNECT_EXPIRED = 'VOICE_RECONNECT_EXPIRED',
  /** A join following a move that a later move replaced: the connection stays where the later one put it. */
  VOICE_MOVE_SUPERSEDED = 'VOICE_MOVE_SUPERSEDED',
}

export enum MessageType {
  COMMUNITY_GET = 'COMMUNITY_GET',
  COMMUNITY_IMAGE_UPLOAD = 'COMMUNITY_IMAGE_UPLOAD',
  COMMUNITY_UPDATE_SETTINGS = 'COMMUNITY_UPDATE_SETTINGS',
  COMMUNITY_SNAPSHOT = 'COMMUNITY_SNAPSHOT',
  COMMUNITY_ACK = 'COMMUNITY_ACK',
  EVENT_SAVE = 'EVENT_SAVE',
  EVENT_GET = 'EVENT_GET',
  EVENT_HISTORY_GET = 'EVENT_HISTORY_GET',
  EVENT_HISTORY_LIST = 'EVENT_HISTORY_LIST',
  EVENT_GET_INTERESTED = 'EVENT_GET_INTERESTED',
  EVENT_INTERESTED_LIST = 'EVENT_INTERESTED_LIST',
  EVENT_SAVED = 'EVENT_SAVED',
  EVENT_CONTROL = 'EVENT_CONTROL',
  EVENT_INTEREST = 'EVENT_INTEREST',
  EVENT_STARTED = 'EVENT_STARTED',
  LIVE_ACTION_CREATE = 'LIVE_ACTION_CREATE',
  LIVE_ACTION_UPDATE = 'LIVE_ACTION_UPDATE',
  LIVE_ACTION_CLOSE = 'LIVE_ACTION_CLOSE',
  LIVE_ACTION_LIST = 'LIVE_ACTION_LIST',
  LIVE_ACTION_LIST_RESULT = 'LIVE_ACTION_LIST_RESULT',
  LIVE_ACTION_SNAPSHOT = 'LIVE_ACTION_SNAPSHOT',
  LIVE_ACTION_SUBMIT = 'LIVE_ACTION_SUBMIT',
  LIVE_ACTION_SUBMITTED = 'LIVE_ACTION_SUBMITTED',
  NATIVE_FORM_CREATE = 'NATIVE_FORM_CREATE',
  NATIVE_FORM_SUBMIT = 'NATIVE_FORM_SUBMIT',
  NATIVE_FORM_CLOSE = 'NATIVE_FORM_CLOSE',
  NATIVE_FORM_RESULTS = 'NATIVE_FORM_RESULTS',
  NATIVE_FORM_SNAPSHOT = 'NATIVE_FORM_SNAPSHOT',
  NATIVE_FORM_RESULTS_RESULT = 'NATIVE_FORM_RESULTS_RESULT',
  FORUM_LIST = 'FORUM_LIST',
  FORUM_LIST_RESULT = 'FORUM_LIST_RESULT',
  FORUM_CREATE_POST = 'FORUM_CREATE_POST',
  FORUM_UPDATE_POST = 'FORUM_UPDATE_POST',
  FORUM_DELETE_POST = 'FORUM_DELETE_POST',
  FORUM_POST_SAVED = 'FORUM_POST_SAVED',
  CHAT_SEARCH = 'CHAT_SEARCH',
  CHAT_SEARCH_RESULTS = 'CHAT_SEARCH_RESULTS',
  SELECTOR_CREATE = 'SELECTOR_CREATE',
  SELECTOR_LIST = 'SELECTOR_LIST',
  SELECTOR_UPDATE = 'SELECTOR_UPDATE',
  SELECTOR_CLOSE = 'SELECTOR_CLOSE',
  SELECTOR_RESPOND = 'SELECTOR_RESPOND',
  SELECTOR_RESPONDED = 'SELECTOR_RESPONDED',
  SELECTOR_FINALIZE = 'SELECTOR_FINALIZE',
  SELECTOR_SNAPSHOT = 'SELECTOR_SNAPSHOT',
  SELECTOR_LIST_RESULT = 'SELECTOR_LIST_RESULT',
  BOT_SCREEN_CREATE = 'BOT_SCREEN_CREATE',
  BOT_SCREEN_UPDATE = 'BOT_SCREEN_UPDATE',
  BOT_SCREEN_CLOSE = 'BOT_SCREEN_CLOSE',
  BOT_SCREEN_END = 'BOT_SCREEN_END',
  BOT_BROWSER_PUBLISH = 'BOT_BROWSER_PUBLISH',
  BOT_SCREEN_LIST = 'BOT_SCREEN_LIST',
  BOT_SCREEN_SNAPSHOT = 'BOT_SCREEN_SNAPSHOT',
  BOT_SCREEN_LIST_RESULT = 'BOT_SCREEN_LIST_RESULT',
  BOT_SCREEN_ACTION = 'BOT_SCREEN_ACTION',
  BOT_SCREEN_ACTION_EVENT = 'BOT_SCREEN_ACTION_EVENT',
  BOT_SCREEN_REMOVED = 'BOT_SCREEN_REMOVED',
  /** Bot -> server (`server_storage`): objects kept by the bot on the Monky server. */
  BOT_STORAGE_PUT = 'BOT_STORAGE_PUT',
  BOT_STORAGE_SAVED = 'BOT_STORAGE_SAVED',
  BOT_STORAGE_GET = 'BOT_STORAGE_GET',
  BOT_STORAGE_GET_RESULT = 'BOT_STORAGE_GET_RESULT',
  BOT_STORAGE_DELETE = 'BOT_STORAGE_DELETE',
  BOT_STORAGE_DELETED = 'BOT_STORAGE_DELETED',
  BOT_STORAGE_LIST = 'BOT_STORAGE_LIST',
  BOT_STORAGE_LIST_RESULT = 'BOT_STORAGE_LIST_RESULT',
  BOT_STORAGE_USAGE = 'BOT_STORAGE_USAGE',
  BOT_STORAGE_USAGE_RESULT = 'BOT_STORAGE_USAGE_RESULT',
  /** Client -> server (`bot-storage`): usage and grants of one bot's storage. */
  BOT_STORAGE_INFO_GET = 'BOT_STORAGE_INFO_GET',
  /** Client -> server (`bot-storage`, MANAGE_BOTS). */
  BOT_STORAGE_LIMIT_UPDATE = 'BOT_STORAGE_LIMIT_UPDATE',
  /** Client -> server (`bot-storage`, MANAGE_BOTS): deletes everything the bot keeps on the server. */
  BOT_STORAGE_CLEAR = 'BOT_STORAGE_CLEAR',
  BOT_STORAGE_INFO = 'BOT_STORAGE_INFO',
  /** Server -> clients (`bot-storage`): a bot's server storage changed warning level. */
  BOT_STORAGE_LEVEL = 'BOT_STORAGE_LEVEL',
  BOT_VOICE_CONTEXT = 'BOT_VOICE_CONTEXT',
  BOT_VOICE_CONTEXT_RESULT = 'BOT_VOICE_CONTEXT_RESULT',
  BOT_LOCAL_SOURCE_REQUEST = 'BOT_LOCAL_SOURCE_REQUEST',
  BOT_LOCAL_SOURCE_RESULT = 'BOT_LOCAL_SOURCE_RESULT',
  BOT_LOCAL_TASK_REQUEST = 'BOT_LOCAL_TASK_REQUEST',
  BOT_LOCAL_TASK_OFFER = 'BOT_LOCAL_TASK_OFFER',
  BOT_LOCAL_TASK_ACCEPT = 'BOT_LOCAL_TASK_ACCEPT',
  BOT_LOCAL_TASK_CONTROL = 'BOT_LOCAL_TASK_CONTROL',
  BOT_LOCAL_TASK_EVENT = 'BOT_LOCAL_TASK_EVENT',
  BOT_LOCAL_MEDIA_SIGNAL = 'BOT_LOCAL_MEDIA_SIGNAL',
  // Client -> Server
  AUTH_CONNECT = 'AUTH_CONNECT',
  AUTH_CHALLENGE_RESPONSE = 'AUTH_CHALLENGE_RESPONSE',
  CHAT_SEND = 'CHAT_SEND',
  CHAT_TYPING = 'CHAT_TYPING',
  CHAT_REACTION_ADD = 'CHAT_REACTION_ADD',
  CHAT_REACTION_REMOVE = 'CHAT_REACTION_REMOVE',
  CHAT_REACTION_ADDED = 'CHAT_REACTION_ADDED',
  CHAT_REACTION_REMOVED = 'CHAT_REACTION_REMOVED',
  CHAT_LOAD_HISTORY = 'CHAT_LOAD_HISTORY',
  CHAT_MENTIONS_READ = 'CHAT_MENTIONS_READ',
  /** Client -> server: rewrite the content of a message the caller wrote (#504). */
  CHAT_EDIT = 'CHAT_EDIT',
  /** Client -> server: delete a message (own, or anyone's with MANAGE_SERVER) (#504). */
  CHAT_DELETE = 'CHAT_DELETE',
  CHAT_RESTORE = 'CHAT_RESTORE',
  /** Client -> server (`message-conceal`): hide a sent message, change its reason or show it to everyone again. */
  CHAT_CONCEAL = 'CHAT_CONCEAL',
  CHAT_REQUEST_UPLOAD_TOKEN = 'CHAT_REQUEST_UPLOAD_TOKEN',
  CHANNEL_CREATE = 'CHANNEL_CREATE',
  CHANNEL_UPDATE = 'CHANNEL_UPDATE',
  CHANNEL_DELETE = 'CHANNEL_DELETE',
  CHANNEL_REORDER = 'CHANNEL_REORDER',
  CATEGORY_CREATE = 'CATEGORY_CREATE',
  CATEGORY_UPDATE = 'CATEGORY_UPDATE',
  CATEGORY_DELETE = 'CATEGORY_DELETE',
  CATEGORY_REORDER = 'CATEGORY_REORDER',
  CATEGORIES_UPDATED = 'CATEGORIES_UPDATED',
  USER_CHANGE_NICKNAME = 'USER_CHANGE_NICKNAME',
  USER_UPDATE_AVATAR = 'USER_UPDATE_AVATAR',
  SERVER_UPDATE_SETTINGS = 'SERVER_UPDATE_SETTINGS',
  ROLE_CREATE = 'ROLE_CREATE',
  ROLE_UPDATE = 'ROLE_UPDATE',
  ROLE_DELETE = 'ROLE_DELETE',
  ROLE_ASSIGN = 'ROLE_ASSIGN',
  ROLE_UNASSIGN = 'ROLE_UNASSIGN',
  VOICE_JOIN = 'VOICE_JOIN',
  VOICE_RECONNECT = 'VOICE_RECONNECT',
  VOICE_RECONNECTED = 'VOICE_RECONNECTED',
  VOICE_LEAVE = 'VOICE_LEAVE',
  VOICE_STATE_UPDATE = 'VOICE_STATE_UPDATE',
  VOICE_AFK = 'VOICE_AFK',
  ADMIN_MUTE_USER = 'ADMIN_MUTE_USER',
  ADMIN_DEAFEN_USER = 'ADMIN_DEAFEN_USER',
  ADMIN_GET_VOICE_RESTRICTIONS = 'ADMIN_GET_VOICE_RESTRICTIONS',
  ADMIN_KICK_VOICE = 'ADMIN_KICK_VOICE',
  ADMIN_MOVE_USER = 'ADMIN_MOVE_USER',
  MEMBER_KICK = 'MEMBER_KICK',
  IDENTITY_SESSIONS_GET = 'IDENTITY_SESSIONS_GET',
  IDENTITY_SESSION_DISCONNECT = 'IDENTITY_SESSION_DISCONNECT',
  IDENTITY_BAN = 'IDENTITY_BAN',
  IDENTITY_UNBAN = 'IDENTITY_UNBAN',
  IDENTITY_BANS_GET = 'IDENTITY_BANS_GET',
  IDENTITY_BAN_HISTORY_GET = 'IDENTITY_BAN_HISTORY_GET',
  RTC_SIGNAL = 'RTC_SIGNAL',
  NATIVE_SCREEN_SIGNAL = 'NATIVE_SCREEN_SIGNAL',
  NATIVE_SCREEN_SIGNAL_ACK = 'NATIVE_SCREEN_SIGNAL_ACK',
  SCREEN_VIEWERS_GET = 'SCREEN_VIEWERS_GET',
  SCREEN_VIEWERS_RESULT = 'SCREEN_VIEWERS_RESULT',
  RTC_DIAGNOSTICS_REPORT = 'RTC_DIAGNOSTICS_REPORT',
  PING = 'PING',
  USER_LOGOUT = 'USER_LOGOUT',
  SOUNDBOARD_PLAY = 'SOUNDBOARD_PLAY',
  RECENT_SOUND_RECORD = 'RECENT_SOUND_RECORD',
  RECENT_SOUNDS_LIST = 'RECENT_SOUNDS_LIST',
  RECENT_SOUND_DOWNLOAD = 'RECENT_SOUND_DOWNLOAD',
  DM_RELAY_SEND = 'DM_RELAY_SEND',
  /**
   * Client -> server, when the person who triggered a sound stops it. The audio
   * is broadcast once and then played by each listener on their own, so a stop
   * has to travel the same way or only the sender would fall silent (#499).
   */
  SOUNDBOARD_STOP = 'SOUNDBOARD_STOP',
  /** Client -> server: toggle appear-offline visibility while connected (#561). */
  USER_UPDATE_VISIBILITY = 'USER_UPDATE_VISIBILITY',
  /** Client -> server: publish (or clear, with null) the game being played (#675). */
  USER_UPDATE_ACTIVITY = 'USER_UPDATE_ACTIVITY',
  /** Client -> server: turn the "be right back" status on or off (user-brb). */
  USER_UPDATE_BRB = 'USER_UPDATE_BRB',
  /** Client -> server: set (or clear, with null) the person's custom status (custom-status). */
  USER_UPDATE_CUSTOM_STATUS = 'USER_UPDATE_CUSTOM_STATUS',
  /** Client -> server: ask a player in the same voice channel to share their game window (#763). */
  GAME_SHARE_REQUEST = 'GAME_SHARE_REQUEST',
  /** Server -> requester: the ask reached the player; carries the id the answer will refer to (#763). */
  GAME_SHARE_REQUEST_SENT = 'GAME_SHARE_REQUEST_SENT',
  /** Server -> player: someone asked to watch the game (#763). */
  GAME_SHARE_REQUESTED = 'GAME_SHARE_REQUESTED',
  /** Client -> server: the player's answer (#763). */
  GAME_SHARE_RESPONSE = 'GAME_SHARE_RESPONSE',
  /** Server -> requester: accepted or not; a refusal and a timeout look the same on purpose (#763). */
  GAME_SHARE_ANSWERED = 'GAME_SHARE_ANSWERED',
  /** Server -> player: the ask is over (answered elsewhere, expired, already sharing), close the prompt (#763). */
  GAME_SHARE_CLOSED = 'GAME_SHARE_CLOSED',
  /** Client -> server: call the attention of someone in the same voice channel (voice-attention). */
  VOICE_ATTENTION_SEND = 'VOICE_ATTENTION_SEND',
  /** Server -> caller: the call reached the person, or they turned the calls off (voice-attention). */
  VOICE_ATTENTION_SENT = 'VOICE_ATTENTION_SENT',
  /** Server -> called person: someone in the call wants their attention (voice-attention). */
  VOICE_ATTENTION_RECEIVED = 'VOICE_ATTENTION_RECEIVED',
  /** Client -> server: this device receives attention calls, or not (voice-attention). */
  VOICE_ATTENTION_PREFERENCE = 'VOICE_ATTENTION_PREFERENCE',
  /** Client -> server: invite someone who is in no voice channel to the one the caller is in (voice-invite). */
  VOICE_INVITE_SEND = 'VOICE_INVITE_SEND',
  /** Server -> caller: the invitation reached the person, or they turned the calls off (voice-invite). */
  VOICE_INVITE_SENT = 'VOICE_INVITE_SENT',
  /** Server -> invited person: someone invites them to a voice channel (voice-invite). */
  VOICE_INVITE_RECEIVED = 'VOICE_INVITE_RECEIVED',
  /** Client -> server: mute someone's microphone, or deafen them, in a way they can undo themselves (voice-soft-mute). */
  ADMIN_SOFT_MUTE_USER = 'ADMIN_SOFT_MUTE_USER',
  /** Server -> moderator: the person was asked to mute or deafen, or already was (voice-soft-mute). */
  ADMIN_SOFT_MUTE_RESULT = 'ADMIN_SOFT_MUTE_RESULT',
  /** Server -> person: a moderator muted or deafened this device; turning it back on is up to them (voice-soft-mute). */
  VOICE_SOFT_MUTED = 'VOICE_SOFT_MUTED',
  /** Client -> server: put a sound in the server's pack, replacing the app's default for everyone (server-sound-pack). */
  SERVER_SOUND_SET = 'SERVER_SOUND_SET',
  /** Client -> server: take a sound out of the server's pack, so the app's default plays again (server-sound-pack). */
  SERVER_SOUND_REMOVE = 'SERVER_SOUND_REMOVE',
  /** Server -> members: the server's whole sound pack, after any change to it (server-sound-pack). */
  SERVER_SOUND_PACK_UPDATED = 'SERVER_SOUND_PACK_UPDATED',
  SERVER_GET_INVITE_INFO = 'SERVER_GET_INVITE_INFO',

  // SFU Client <-> Server Messages (#515)
  SFU_GET_ROUTER_RTP_CAPABILITIES = 'SFU_GET_ROUTER_RTP_CAPABILITIES',
  SFU_ROUTER_RTP_CAPABILITIES = 'SFU_ROUTER_RTP_CAPABILITIES',
  SFU_CREATE_WEBRTC_TRANSPORT = 'SFU_CREATE_WEBRTC_TRANSPORT',
  SFU_WEBRTC_TRANSPORT_CREATED = 'SFU_WEBRTC_TRANSPORT_CREATED',
  SFU_CONNECT_WEBRTC_TRANSPORT = 'SFU_CONNECT_WEBRTC_TRANSPORT',
  SFU_WEBRTC_TRANSPORT_CONNECTED = 'SFU_WEBRTC_TRANSPORT_CONNECTED',
  SFU_CLOSE_WEBRTC_TRANSPORT = 'SFU_CLOSE_WEBRTC_TRANSPORT',
  SFU_WEBRTC_TRANSPORT_CLOSED = 'SFU_WEBRTC_TRANSPORT_CLOSED',
  SFU_PRODUCE = 'SFU_PRODUCE',
  SFU_PRODUCED = 'SFU_PRODUCED',
  SFU_CONSUME = 'SFU_CONSUME',
  SFU_CONSUMED = 'SFU_CONSUMED',
  SFU_PRODUCER_CLOSED = 'SFU_PRODUCER_CLOSED',
  SFU_PRODUCER_SET_PAUSED = 'SFU_PRODUCER_SET_PAUSED',
  SFU_CONSUMER_CLOSED = 'SFU_CONSUMER_CLOSED',
  SFU_CONSUMER_SET_PAUSED = 'SFU_CONSUMER_SET_PAUSED',
  SFU_NEW_PRODUCER = 'SFU_NEW_PRODUCER',
  SFU_GET_PRODUCERS = 'SFU_GET_PRODUCERS',
  SFU_PRODUCERS_LIST = 'SFU_PRODUCERS_LIST',

  // Bot & Slash Command Messages (#569)
  /** Admin -> server: create a new bot account. */
  BOT_CREATE = 'BOT_CREATE',
  /** Server -> admin: bot created with its one-time token. */
  BOT_CREATED = 'BOT_CREATED',
  /** Admin -> server: list all bots on this server. */
  BOT_LIST = 'BOT_LIST',
  /** Server -> admin: the bot list. */
  BOT_LIST_RESPONSE = 'BOT_LIST_RESPONSE',
  /** Admin -> server: revoke a bot's token and disconnect it. */
  BOT_REVOKE = 'BOT_REVOKE',
  /** Server -> members and the affected bot: its installation was revoked. */
  BOT_REVOKED = 'BOT_REVOKED',
  BOT_UPDATE_PROFILE = 'BOT_UPDATE_PROFILE',
  BOT_PROFILE_UPDATED = 'BOT_PROFILE_UPDATED',
  BOT_SETTINGS_LIST = 'BOT_SETTINGS_LIST',
  BOT_SETTINGS_LIST_RESPONSE = 'BOT_SETTINGS_LIST_RESPONSE',
  BOT_SETTINGS_GET = 'BOT_SETTINGS_GET',
  BOT_SETTINGS_UPDATE = 'BOT_SETTINGS_UPDATE',
  BOT_SETTINGS_SNAPSHOT = 'BOT_SETTINGS_SNAPSHOT',
  BOT_PERMISSIONS_GET = 'BOT_PERMISSIONS_GET',
  BOT_PERMISSIONS_UPDATE = 'BOT_PERMISSIONS_UPDATE',
  BOT_PERMISSIONS_SNAPSHOT = 'BOT_PERMISSIONS_SNAPSHOT',
  BOT_INSTALL_PREVIEW = 'BOT_INSTALL_PREVIEW',
  BOT_INSTALL_PREVIEW_RESULT = 'BOT_INSTALL_PREVIEW_RESULT',
  /**
   * Bot runtime CLI -> server, before authentication (protocol 37): checks the
   * credential and reaches the bot's declared public ports without opening a
   * bot session, so a running bot is never replaced.
   */
  BOT_DIAGNOSTIC = 'BOT_DIAGNOSTIC',
  BOT_DIAGNOSTIC_RESULT = 'BOT_DIAGNOSTIC_RESULT',
  /** Bot -> server: register slash commands. */
  COMMAND_REGISTER = 'COMMAND_REGISTER',
  /** Server -> bot: commands were registered. */
  COMMAND_REGISTERED = 'COMMAND_REGISTERED',
  /** Client -> server: discover available commands. */
  COMMANDS_LIST = 'COMMANDS_LIST',
  /** Server -> client: available slash commands. */
  COMMANDS_LIST_RESPONSE = 'COMMANDS_LIST_RESPONSE',
  COMMAND_AUTOCOMPLETE = 'COMMAND_AUTOCOMPLETE',
  COMMAND_AUTOCOMPLETE_RESULT = 'COMMAND_AUTOCOMPLETE_RESULT',
  COMMAND_AUTOCOMPLETE_CANCEL = 'COMMAND_AUTOCOMPLETE_CANCEL',
  COMMAND_AUDIO_PREVIEW = 'COMMAND_AUDIO_PREVIEW',
  COMMAND_AUDIO_PREVIEW_RESULT = 'COMMAND_AUDIO_PREVIEW_RESULT',
  COMMAND_AUDIO_PREVIEW_CANCEL = 'COMMAND_AUDIO_PREVIEW_CANCEL',
  /** Client -> server: invoke a slash command. */
  COMMAND_INVOKE = 'COMMAND_INVOKE',
  COMMAND_INVOKED = 'COMMAND_INVOKED',
  COMMAND_PROMPT = 'COMMAND_PROMPT',
  COMMAND_SOUND_DOWNLOAD = 'COMMAND_SOUND_DOWNLOAD',
  COMMAND_SOUND_DOWNLOAD_RESULT = 'COMMAND_SOUND_DOWNLOAD_RESULT',
  COMMAND_SOUND_DOWNLOAD_CANCEL = 'COMMAND_SOUND_DOWNLOAD_CANCEL',
  COMMAND_SUBMIT = 'COMMAND_SUBMIT',
  COMMAND_SUBMITTED = 'COMMAND_SUBMITTED',
  COMMAND_CANCEL = 'COMMAND_CANCEL',
  COMMAND_FINISH = 'COMMAND_FINISH',
  COMMAND_FINISHED = 'COMMAND_FINISHED',
  /** Server -> client (from bot): command response (may be ephemeral). */
  COMMAND_RESPONSE = 'COMMAND_RESPONSE',
  /** Client -> server: install a bot from a manifest URL (#578). */
  BOT_INSTALL = 'BOT_INSTALL',
  /** Server -> client: bot was installed from manifest (#578). */
  BOT_INSTALLED = 'BOT_INSTALLED',

  // Server -> Client
  AUTH_CHALLENGE = 'AUTH_CHALLENGE',
  AUTH_SUCCESS = 'AUTH_SUCCESS',
  AUTH_FAILED = 'AUTH_FAILED',
  SERVER_STATE = 'SERVER_STATE',
  ROLES_LIST = 'ROLES_LIST',
  SERVER_SETTINGS_UPDATED = 'SERVER_SETTINGS_UPDATED',
  SERVER_MONITOR_GET = 'SERVER_MONITOR_GET',
  SERVER_MONITOR_SNAPSHOT = 'SERVER_MONITOR_SNAPSHOT',
  /** Client -> server (`server-audit`): one page of the server audit log. */
  SERVER_AUDIT_GET = 'SERVER_AUDIT_GET',
  SERVER_AUDIT_PAGE = 'SERVER_AUDIT_PAGE',
  /** Client -> server (`server-files`): one page of the chat files the server keeps. */
  SERVER_FILES_LIST = 'SERVER_FILES_LIST',
  SERVER_FILES_PAGE = 'SERVER_FILES_PAGE',
  /** Client -> server (`server-files`): a manager removes files; their messages keep a placeholder. */
  SERVER_FILES_DELETE = 'SERVER_FILES_DELETE',
  SERVER_FILES_DELETED = 'SERVER_FILES_DELETED',
  /**
   * Server -> client, while coturn is being installed (#438). Purely
   * informational: a client that does not know it simply ignores it.
   */
  TURN_INSTALL_PROGRESS = 'TURN_INSTALL_PROGRESS',
  SERVER_INVITE_INFO = 'SERVER_INVITE_INFO',
  SERVER_SHUTDOWN = 'SERVER_SHUTDOWN',
  USER_JOINED = 'USER_JOINED',
  USER_LEFT = 'USER_LEFT',
  MEMBER_KICKED = 'MEMBER_KICKED',
  IDENTITY_SESSIONS = 'IDENTITY_SESSIONS',
  IDENTITY_SESSION_DISCONNECTED = 'IDENTITY_SESSION_DISCONNECTED',
  IDENTITY_BANS = 'IDENTITY_BANS',
  IDENTITY_BAN_HISTORY = 'IDENTITY_BAN_HISTORY',
  IDENTITY_BANNED = 'IDENTITY_BANNED',
  USER_UPDATED = 'USER_UPDATED',
  USER_CONNECTION_STATE = 'USER_CONNECTION_STATE',
  CHANNEL_CREATED = 'CHANNEL_CREATED',
  CHANNEL_UPDATED = 'CHANNEL_UPDATED',
  CHANNEL_DELETED = 'CHANNEL_DELETED',
  CHANNELS_REORDERED = 'CHANNELS_REORDERED',
  CHAT_MESSAGE = 'CHAT_MESSAGE',
  CHAT_HISTORY = 'CHAT_HISTORY',
  /** Server -> clients: an existing message was edited or deleted (#504). */
  CHAT_MESSAGE_UPDATED = 'CHAT_MESSAGE_UPDATED',
  CHAT_UPLOAD_TOKEN = 'CHAT_UPLOAD_TOKEN',
  POLL_CREATE = 'POLL_CREATE',
  POLL_VOTE = 'POLL_VOTE',
  POLL_CLOSE = 'POLL_CLOSE',
  POLL_UPDATED = 'POLL_UPDATED',
  /** Client -> server (`poll-voters`): complete voter list of a poll with public votes. */
  POLL_VOTERS = 'POLL_VOTERS',
  POLL_VOTERS_RESULT = 'POLL_VOTERS_RESULT',
  /** Client -> server (`poll-edit`): changes an open poll; answered with POLL_UPDATED. */
  POLL_EDIT = 'POLL_EDIT',
  /** Client -> server (`poll-edit`): the requester's current view of one poll, answered with POLL_UPDATED. */
  POLL_GET = 'POLL_GET',
  VOICE_USER_JOINED = 'VOICE_USER_JOINED',
  VOICE_USER_LEFT = 'VOICE_USER_LEFT',
  VOICE_STATE_CHANGED = 'VOICE_STATE_CHANGED',
  VOICE_RESTRICTIONS_UPDATED = 'VOICE_RESTRICTIONS_UPDATED',
  SOUNDBOARD_PLAYED = 'SOUNDBOARD_PLAYED',
  RECENT_SOUND_ADDED = 'RECENT_SOUND_ADDED',
  RECENT_SOUNDS_RESULT = 'RECENT_SOUNDS_RESULT',
  RECENT_SOUND_DATA = 'RECENT_SOUND_DATA',
  DM_RELAY_ACK = 'DM_RELAY_ACK',
  DM_RELAY_DELIVER = 'DM_RELAY_DELIVER',
  /** Server -> clients in the channel: drop this user's ongoing sound (#499). */
  SOUNDBOARD_STOPPED = 'SOUNDBOARD_STOPPED',
  SERVER_ERROR = 'SERVER_ERROR',
  PONG = 'PONG',
}

/** A message as it travels. The maps in protocolPayloads.ts name the payload of each type. */
export interface ProtocolMessage<T = unknown> {
  type: MessageType;
  requestId?: string;
  payload: T;
}

// Client Payloads
export interface AuthConnectPayload {
  guest?: boolean;
  protocolVersion: number;
  protocolOffer?: import('./protocolCompatibility.js').ProtocolOffer;
  publicKey: string;
  nickname: string;
  password?: string;
  /**
   * Random id persisted per installation, letting the server tell "the same
   * device reconnecting" (replace the stale socket) from "another device of the
   * same person" (keep both) (#309).
   */
  deviceId?: string;
  /**
   * When true the user wants to appear offline to everyone else (#561).
   * The server suppresses USER_JOINED broadcasts and masks the status in
   * member lists sent to other clients.
   */
  appearOffline?: boolean;
  /**
   * The user is "be right back" (user-brb). Servers without the feature drop
   * the unknown field, so it is safe to send before negotiation.
   */
  brb?: boolean;
  /** This device turned "Chamar a atenção" off (voice-attention); dropped the same way by servers without it. */
  voiceAttentionOff?: boolean;
  /** The user's custom status (custom-status); dropped the same way by servers without it. */
  customStatus?: CustomStatus;
  /**
   * Bot authentication token (#569). Mutually exclusive with `publicKey` /
   * challenge-response: a bot sends its token here and the server verifies it
   * directly, skipping the nonce/signature handshake.
   */
  botToken?: string;
  /**
   * The secret of an owner link (owner-claim): 32 lowercase hex digits. While the
   * server has no owner and keeps this secret's hash, it makes this identity the
   * owner, once; otherwise the sign-in is refused with OWNER_CLAIM_INVALID.
   * Servers that predate it drop the field and admit an ordinary member.
   */
  ownerClaim?: string;
}

export interface AuthChallengePayload {
  /** Required before a guest signs: old servers otherwise register a permanent member. */
  protocol?: import('./protocolCompatibility.js').ProtocolAgreement;
  nonce: string;
  /** server-key-auth: the server's identity and its signature of serverAuthChallenge(), always together. */
  serverKey?: string;
  serverSignature?: string;
}

export interface AuthChallengeResponsePayload {
  signature: string;
}

export interface AuthFailedPayload {
  ban?: import('./identityAccess.js').IdentityBanNotice;
  code?: ProtocolErrorCode;
  message: string;
}

export interface ChatSendPayload {
  /** Stable message ID, reused on explicit retries when chat-delivery is negotiated. */
  clientMessageId?: string;
  blocks?: import('./messageBlocks.js').MessageBlock[];
  /** Bot-authored variants; rejected for human messages. */
  localizations?: import('./botMessages.js').BotMessageLocalizations;
  replyToMessageId?: string;
  channelId: string;
  content: string;
  // Ids of files already uploaded via POST /attachments to be linked to this
  // message (#11). `content` may be empty when the message is only attachments.
  attachmentIds?: string[];
  /**
   * Marks the message as forwarded (message-forward). With `sourceMessageId` the
   * original must be a readable message of this server whose text and files
   * match; the server then names its channel. Without it the original came from
   * outside the server (a DM) and the badge names no source.
   */
  forward?: { sourceMessageId?: string };
  /** Hides the message until each reader chooses to see it (message-conceal). */
  conceal?: import('./messageConceal.js').MessageConcealRequest;
}

// Client asks the server for a short-lived token authorizing an HTTP upload (#11).
export interface ChatRequestUploadTokenPayload {
  channelId: string;
}

// Server reply carrying the short-lived upload token and its expiry (#11).
export interface ChatUploadTokenPayload {
  token: string;
  expiresAt: number;
}

export interface ChatLoadHistoryPayload {
  /** Fetch a history window ending at this message, including the target. */
  aroundMessageId?: string;
  channelId: string;
  beforeTimestamp?: number;
  limit?: number;
}

// Sent when the user opens a text channel, clearing any unread @-mentions for
// that user in that channel on the server so they are not re-delivered (#14).
export interface ChatMentionsReadPayload {
  channelId: string;
}

export interface ChannelCreatePayload {
  permissionOverwrites?: import('./permissions.js').ChannelPermissionOverwrite[];
  categoryId?: string | null;
  inheritCategoryPermissions?: boolean;
  botCommandsEnabled?: boolean;
  name: string;
  type: ChannelType;
  maxParticipants?: number;
  isPrivate?: boolean;
  allowedRoleIds?: string[];
}

/**
 * Edits an existing channel (#384). Every field but `channelId` is optional and
 * only the ones present are changed, so the caller can flip privacy without
 * resending the name.
 */
export interface ChannelUpdatePayload {
  permissionOverwrites?: import('./permissions.js').ChannelPermissionOverwrite[];
  categoryId?: string | null;
  /** Explicit ACL fields imply an override unless this is explicitly true. */
  inheritCategoryPermissions?: boolean;
  botCommandsEnabled?: boolean;
  channelId: string;
  name?: string;
  maxParticipants?: number;
  isPrivate?: boolean;
  allowedRoleIds?: string[];
}

export interface ChannelDeletePayload {
  channelId: string;
}

/**
 * Reorders a mixed category, with type-scoped ordering retained for callers.
 *
 * The whole list is sent rather than a single "move this one here": the client
 * already knows the order it is showing, and sending it whole means the server
 * never has to guess what the other positions became.
 */
export interface ChannelReorderPayload {
  type?: ChannelType;
  /**
   * The category being reordered. `null` is the root: with `channel-tree-order`
   * it lists loose channels and categories together, in display order.
   */
  categoryId?: string | null;
  /** Every channel of the selected category or type, in display order. */
  orderedIds: string[];
}

export interface CategoryCreatePayload {
  permissionOverwrites?: import('./permissions.js').ChannelPermissionOverwrite[];
  name: string;
  isPrivate?: boolean;
  allowedRoleIds?: string[];
}

export interface CategoryUpdatePayload {
  permissionOverwrites?: import('./permissions.js').ChannelPermissionOverwrite[];
  categoryId: string;
  name?: string;
  isPrivate?: boolean;
  allowedRoleIds?: string[];
}

export interface CategoryDeletePayload { categoryId: string }
export interface CategoryReorderPayload { orderedIds: string[] }
export interface CategoriesUpdatedPayload { categories: import('./models.js').ChannelCategory[] }

/**
 * The new positions, broadcast after a reorder (#471). Only the channels the
 * recipient can already see are included, so a private channel is not revealed
 * by its position alone.
 */
export interface ChannelsReorderedPayload {
  positions: Array<{ channelId: string; position: number }>;
}

export interface UserChangeNicknamePayload {
  newNickname: string;
}

export interface UserUpdateAvatarPayload {
  avatarBase64: string | null; // Data URL, pure base64, or null to remove
  mimeType?: string;
}

export interface ServerUpdateSettingsPayload {
  maxMessageLength?: number;
  name?: string;
  password?: string | null; // null or empty string removes the password
  allowSoundboard?: boolean;
  recentSoundCacheEnabled?: boolean;
  recentSoundCacheLimit?: number;
  dmRelayEnabled?: boolean;
  /** Enables or disables the `@todos` / `@everyone` mention (#464). */
  allowEveryoneMention?: boolean;
  /** Enables or disables editing of already-sent messages (#504). */
  allowMessageEdit?: boolean;
  messageDeleteUndoSeconds?: number;
  /** Shows role badges to every member, or only to who holds the role (#530). */
  showRoleBadgesToEveryone?: boolean;
  iconBase64?: string | null; // Data URL, pure base64, or null to remove
  // Attachment storage limits in bytes (#11).
  maxAttachmentFileBytes?: number;
  maxAttachmentStorageBytes?: number;
  // Membership cap counted in registered members, or LIMITS.MAX_USERS_UNLIMITED
  // to remove the cap entirely (#403).
  maxUsers?: number;
  /** Voice topology mode: 'p2p' (mesh) or 'sfu' (selective forwarding unit) (#515). */
  voiceMode?: VoiceMode;
  /** Turn the host's TURN relay on or off (#425). Linux-only; see CoturnManager. */
  turnEnabled?: boolean;
  /** Creates (true) or removes (false) the AFK voice channel (`afk-channel`). */
  afkChannelEnabled?: boolean;
  /** Name of the AFK channel, used when creating it and to rename it afterwards. */
  afkChannelName?: string;
  /** One of AFK_TIMEOUT_OPTIONS_SECONDS. */
  afkTimeoutSeconds?: number;
}

export interface RoleCreatePayload {
  name: string;
  color?: string | null;
  /** Granted bits; a full mask when sent by a client before 36.1. */
  permissions: number;
  /** Required by 36.1 servers; newer servers ignore it. */
  deny?: number;
  position?: number;
  isDefault?: boolean;
}

export interface RoleUpdatePayload {
  roleId: string;
  name?: string;
  color?: string | null;
  /** Granted bits; a full mask when sent by a client before 36.1. */
  permissions?: number;
  /** Required by 36.1 servers; newer servers ignore it. */
  deny?: number;
  position?: number;
  isDefault?: boolean;
}

export interface RoleDeletePayload {
  roleId: string;
}

export interface RoleAssignPayload {
  userId: string;
  roleId: string;
}

export interface RoleUnassignPayload {
  userId: string;
  roleId: string;
}

export interface ChatEditPayload {
  channelId: string;
  messageId: string;
  content: string;
}

export interface ChatDeletePayload {
  channelId: string;
  messageId: string;
}

export interface ChatConcealPayload extends ChatDeletePayload {
  /** The new reason, or null to show the message to everyone. */
  conceal: import('./messageConceal.js').MessageConcealRequest | null;
}

export interface ChatRestorePayload extends ChatDeletePayload {
  deletedAt: number;
  revision: number;
}

export interface SoundboardPlayPayload {
  channelId: string;
  soundName: string;
  audioBase64: string;
  mimeType?: string;
}

export interface RecentSoundRecordPayload {
  soundName: string;
  audioBase64: string;
  mimeType?: string;
}

export interface SoundboardStopPayload {
  channelId: string;
}

export type DmRelayKind = 'friend' | 'envelope' | 'file' | 'signal';

export interface DmRelayItem {
  /** Recipient full normalized Ed25519 SPKI public key hex. */
  to: string;
  kind: DmRelayKind;
  /** Opaque end-to-end encrypted client data. */
  data: string;
}

export interface DmRelaySendPayload {
  relayId: string;
  items: DmRelayItem[];
}

export interface DmRelayAckPayload {
  relayId: string;
  accepted: number;
}

export interface DmRelayDeliverPayload {
  /** Sender full normalized authenticated Ed25519 SPKI public key hex. */
  from: string;
  kind: DmRelayKind;
  data: string;
}

export interface VoiceJoinPayload {
  channelId: string;
  isMuted?: boolean;
  isDeafened?: boolean;
  /** Bot-only admission scoped to the originating command invocation. */
  invocationId?: string;
  /** Bot-only opt-in, requiring the separate receive_voice capability. */
  receiveAudio?: boolean;
  /**
   * `voice-move-id`: the ADMIN_MOVE_USER this join follows. The server answers
   * VOICE_MOVE_SUPERSEDED, leaving the connection where it is, when a later
   * move replaced it.
   */
  moveId?: string;
}

export interface VoiceModeTransition {
  id: string;
  from: 'sfu';
  to: 'p2p';
}

/** One-use admission after a server-requested clean transport teardown (#607). */
export interface VoiceReconnectPayload extends VoiceJoinPayload {
  transitionId: string;
}

export interface VoiceLeavePayload {
  channelId: string;
}

export interface VoiceStateUpdatePayload {
  isMuted?: boolean;
  isDeafened?: boolean;
  isSpeaking?: boolean;
  isCameraOn?: boolean;
  isScreenSharing?: boolean;
  isSharingScreenAudio?: boolean;
  /** See VoiceParticipantState.screenShareIds (#253). */
  screenShareIds?: string[];
  nativeScreenShares?: NativeScreenSource[];
}

/**
 * Client -> server: this connection went idle in `channelId` (`afk-channel`).
 * The server moves it to the AFK channel and announces it with ADMIN_MOVE_USER,
 * like any other move. Naming the room keeps a late report from moving someone
 * who has changed rooms in the meantime.
 */
export interface VoiceAfkPayload {
  channelId: string;
}

export interface AdminMuteUserPayload {
  targetUserId: string;
  muted: boolean;
}

export interface AdminDeafenUserPayload {
  targetUserId: string;
  deafened: boolean;
}

export interface AdminVoiceRestrictionsGetPayload {
  targetUserId: string;
}

export interface AdminKickVoicePayload {
  targetSessionId: string;
}

export interface AdminMoveUserPayload {
  targetSessionId: string;
  channelId: string;
  /** Server -> moved client, `voice-move-id`: repeated in the VOICE_JOIN that follows this move. */
  moveId?: string;
}

export interface MemberKickPayload {
  targetUserId: string;
}

export interface MemberKickedPayload {
  userId: string;
  nickname: string;
}

/** Sent by a client when all P2P recovery attempts with a peer are exhausted. */
export interface RtcDiagnosticsReportPayload {
  targetSessionId: string;
  /** Why recovery was abandoned (e.g. 'ice_failed', 'watchdog_timeout'). */
  reason: string;
  iceGatheringState: string;
  signalingState: string;
  iceRestartAttempts: number;
  hardReconnectAttempts: number;
  localCandidate: RtcCandidateInfo | null;
  remoteCandidate: RtcCandidateInfo | null;
}

export interface RtcCandidateInfo {
  type: string;
  address?: string;
  port?: number;
  protocol?: string;
}

// Server Responses & Broadcast Payloads

/**
 * One ICE server the client should dial, shaped exactly like the browser's
 * `RTCIceServer` so it can be handed to `RTCPeerConnection` untouched (#425).
 *
 * TURN entries carry ephemeral credentials derived per user, so this is
 * deliberately sent in `AUTH_SUCCESS` (addressed to one client) rather than in
 * `ServerDetails`, which is broadcast.
 */
export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface AuthSuccessPayload {
  server: ServerDetails;
  currentUser: UserSummary;
  /** Identity-level policy on this server, including when not in voice. */
  voiceRestrictions: VoiceRestrictions;
  roles?: Role[];
  userRoles?: UserRoleSummary[];
  ownerId?: string | null;
  myPermissions?: number;
  /**
   * STUN/TURN servers for this client's WebRTC connections (#425).
   *
   * Optional: servers released before TURN support omit it, and clients fall
   * back to their built-in STUN list, which is the previous behaviour.
   */
  iceServers?: IceServerConfig[];
}

export interface ServerErrorPayload {
  code: ProtocolErrorCode;
  message: string;
  requestId?: string;
  relayId?: string;
  /**
   * Protocol version the server speaks, sent with
   * `PROTOCOL_VERSION_UNSUPPORTED` so the client can say *who* is outdated
   * instead of a generic "incompatible" message (#355). Optional because
   * servers released before this change never send it.
   */
  serverProtocolVersion?: number;
}

export interface ServerSettingsUpdatedPayload {
  maxMessageLength?: number;
  name: string;
  hasPassword: boolean;
  allowSoundboard?: boolean;
  recentSoundCacheEnabled?: boolean;
  recentSoundCacheLimit?: number;
  dmRelayEnabled?: boolean;
  /** Current state of the `@todos` / `@everyone` mention (#464). */
  allowEveryoneMention?: boolean;
  /** Current state of the message-editing switch (#504). */
  allowMessageEdit?: boolean;
  messageDeleteUndoSeconds?: number;
  /** Current state of the role badge visibility switch (#530). */
  showRoleBadgesToEveryone?: boolean;
  /** Current state of the voice/video topology mode ('p2p' | 'sfu') (#515). */
  voiceMode?: VoiceMode;
  voiceTransition?: VoiceModeTransition;
  iconUrl?: string | null;
  // Current attachment-storage limits + usage, so the settings UI stays in sync (#11).
  attachmentStorage?: AttachmentStorageInfo;
  // Membership cap in registered members; LIMITS.MAX_USERS_UNLIMITED means none (#403).
  maxUsers?: number;
  /** Current state of the host's TURN relay (#425). */
  turnEnabled?: boolean;
  /** The AFK voice channel, or null once it is removed (`afk-channel`). */
  afkChannelId?: string | null;
  afkTimeoutSeconds?: number;
  /**
   * Relay availability as it stands *after* this update (#438).
   *
   * Switching the relay on can install coturn, which changes the answer to
   * "can this host relay?". Without sending it back, clients would keep the
   * availability from login and go on offering to install what is already
   * installed.
   */
  turnAvailability?: TurnAvailability;
}

/** Progress of an automatic coturn installation (#438). */
export interface TurnInstallProgressPayload {
  /** Steps already finished. */
  completed: number;
  total: number;
  /** Whole percent, so the client does not have to compute it. */
  percent: number;
  stage: TurnInstallStage;
}

/** The message in its state after the edit or deletion (#504). */
export interface ChatMessageUpdatedPayload {
  message: ChatMessage;
}

export interface SoundboardPlayedPayload {
  channelId: string;
  userId: string;
  userName: string;
  soundName: string;
  audioBase64: string;
  mimeType?: string;
}

export interface SoundboardStoppedPayload {
  channelId: string;
  userId: string;
}

export interface ServerShutdownPayload {
  reason?: string;
  reasonCode?: ServerShutdownReason;
}

export interface UserJoinedPayload {
  user: UserSummary;
}

export interface UserLeftPayload {
  userId: string;
  /** The connection that went away; the person may still be online elsewhere (#309). */
  sessionId?: string;
  nickname: string;
}

export interface UserConnectionStatePayload {
  userId: string;
  sessionId?: string;
  nickname: string;
  status: 'reconnecting' | 'online';
}

export interface UserUpdatedPayload {
  user: UserSummary;
}

/** Client -> server: toggle appear-offline without reconnecting (#561). */
export interface UserUpdateVisibilityPayload {
  appearOffline: boolean;
}

/**
 * Client -> server: what this person is playing, or `null` to clear it (#675).
 * Clearing is what the settings toggle sends when turned off — without it the
 * last game would stay frozen on everyone else's screen.
 */
export interface UserUpdateActivityPayload {
  activity: UserActivity | null;
}

/** Client -> server: "Volto já" on or off (user-brb). */
export interface UserUpdateBrbPayload {
  brb: boolean;
}

/** Client -> server: the person's custom status, or null to clear it (custom-status). */
export interface UserUpdateCustomStatusPayload {
  customStatus: CustomStatus | null;
}

/** Client -> server: "Pedir para ver a partida" (#763). */
export interface GameShareRequestPayload {
  targetUserId: string;
}

/** Server -> requester: the ask was delivered and is pending (#763). */
export interface GameShareRequestSentPayload {
  shareRequestId: string;
  expiresInMs: number;
}

/** Server -> player: someone in the same voice channel wants to watch the game (#763). */
export interface GameShareRequestedPayload {
  shareRequestId: string;
  fromUserId: string;
  nickname: string;
  /** The game as the server last saw it published, so the prompt names it. */
  gameName: string;
  expiresInMs: number;
}

/** Client -> server: the player's answer (#763). */
export interface GameShareResponsePayload {
  shareRequestId: string;
  accepted: boolean;
}

/**
 * Server -> requester (#763). Only two outcomes: telling a refusal apart from
 * a timeout would let the requester learn whether the player is at the screen.
 */
export interface GameShareAnsweredPayload {
  shareRequestId: string;
  outcome: 'accepted' | 'not-accepted';
}

/** Server -> player: dismiss the prompt for this ask (#763). */
export interface GameShareClosedPayload {
  shareRequestId: string;
}

/** Client -> server: "Chamar a atenção" of someone in the same voice channel (voice-attention). */
export interface VoiceAttentionSendPayload {
  targetUserId: string;
}

/**
 * Server -> caller (voice-attention). `disabled` when every device of the
 * person in the call turned the calls off; nothing was played then.
 */
export interface VoiceAttentionSentPayload {
  outcome: 'delivered' | 'disabled';
}

/** Server -> called person: who wants their attention, and in which call (voice-attention). */
export interface VoiceAttentionReceivedPayload {
  fromUserId: string;
  nickname: string;
  channelId: string;
}

/** Client -> server: whether this device receives attention calls (voice-attention). */
export interface VoiceAttentionPreferencePayload {
  enabled: boolean;
}

/** Client -> server: "Chamar para o canal de voz"; the channel is always the caller's own (voice-invite). */
export interface VoiceInviteSendPayload {
  targetUserId: string;
}

/** Server -> caller (voice-invite). `disabled` when every device of the person turned the calls off. */
export interface VoiceInviteSentPayload {
  outcome: 'delivered' | 'disabled';
}

/** Server -> invited person: who invites them, and to which voice channel (voice-invite). */
export interface VoiceInviteReceivedPayload {
  fromUserId: string;
  nickname: string;
  channelId: string;
}

/** What a moderator turns off on someone's app (voice-soft-mute): the microphone, or all the call's audio. */
export type SoftMuteAction = 'mute' | 'deafen';

/**
 * Client -> server (voice-soft-mute): turn off the microphone of someone in a
 * call (Mute Members), or deafen them (Deafen Members), as if they had done it
 * themselves. Unlike ADMIN_MUTE_USER and ADMIN_DEAFEN_USER nothing is held by
 * the server: they may turn it back on whenever they want.
 */
export interface AdminSoftMuteUserPayload {
  targetUserId: string;
  action: SoftMuteAction;
}

/** Server -> moderator (voice-soft-mute). `already` when every device of the person in a call already was. */
export interface AdminSoftMuteResultPayload {
  outcome: 'applied' | 'already';
}

/** Server -> person: who turned what off, and in which call (voice-soft-mute). */
export interface VoiceSoftMutedPayload {
  fromUserId: string;
  nickname: string;
  channelId: string;
  action: SoftMuteAction;
}

export interface ChannelCreatedPayload {
  channel: ChannelSummary;
}

export interface ChannelUpdatedPayload {
  channel: ChannelSummary;
}

export interface ChannelDeletedPayload {
  channelId: string;
}

export interface ChatHistoryPayload {
  aroundMessageId?: string;
  channelId: string;
  messages: ChatMessage[];
}

export interface VoiceUserJoinedPayload {
  channelId: string;
  userId: string;
  sessionId: string;
  voiceState: VoiceParticipantState;
  user?: UserSummary;
  /** Authoritative channel roster, sent only to the joining connection. */
  participants?: import('./models.js').VoiceRosterParticipant[];
}

export interface VoiceUserLeftPayload {
  channelId: string;
  userId: string;
  sessionId: string;
  /** Only this departure permits automatic re-entry into the same channel. */
  reconnect?: VoiceModeTransition;
}

export interface VoiceStateChangedPayload {
  voiceState: VoiceParticipantState;
}

export interface VoiceRestrictionsUpdatedPayload extends VoiceRestrictions {
  userId: string;
}

export interface RolesListPayload {
  everyonePermissions?: number;
  roles: Role[];
  userRoles: UserRoleSummary[];
}

export interface ServerNetworkInterface {
  name: string;
  address: string;
  family: 'IPv4' | 'IPv6';
  type: 'public' | 'lan' | 'vpn' | 'loopback';
  /** Portuguese label kept for older clients; current clients translate from `type`/`name`. */
  description: string;
  /** Covered by the server's automatic TLS certificate (#860): invitations to it use `wss://`. */
  secure?: true;
}

/** `name` of the entry for the internet IP the server discovered, as opposed to an adapter. */
export const PUBLIC_IP_INTERFACE_NAME = 'Internet (IP Público)';

export interface ServerInviteInfoPayload {
  port: number;
  serverName: string;
  publicIp?: string | null;
  networkInterfaces: ServerNetworkInterface[];
  /** The server answers `GET /identity`, so an invitation may carry several of its addresses. */
  identityProof?: true;
}

// SFU Payloads (#515)
// mediasoup structures travel as `unknown`: the server validates what clients
// send with the schemas in validators.ts, and each side gives what it receives
// its own library's types at that boundary.
export interface SfuGetRouterRtpCapabilitiesPayload {
  channelId: string;
}

export interface SfuRouterRtpCapabilitiesPayload {
  channelId: string;
  rtpCapabilities: unknown;
}

export interface SfuCreateWebRtcTransportPayload {
  channelId: string;
  direction: 'send' | 'recv';
  /** Omitted by the browser's existing call; native screen media uses its own pair. */
  purpose?: RtcTransportPurpose;
  /** One native engine/rendition; replacing it must not close other screen profiles. */
  screenSessionId?: string;
}

export interface SfuWebRtcTransportCreatedPayload {
  channelId: string;
  direction: 'send' | 'recv';
  purpose?: RtcTransportPurpose;
  screenSessionId?: string;
  transportOptions: {
    id: string;
    iceParameters: unknown;
    iceCandidates: unknown[];
    dtlsParameters: unknown;
    sctpParameters?: unknown;
  };
}

export interface SfuConnectWebRtcTransportPayload {
  channelId: string;
  transportId: string;
  dtlsParameters: SfuDtlsParameters;
}

export interface SfuCloseWebRtcTransportPayload {
  channelId: string;
  transportId: string;
  purpose: 'screen';
}

export interface SfuProducePayload {
  channelId: string;
  transportId: string;
  kind: 'audio' | 'video';
  rtpParameters: unknown;
  appData?: unknown;
}

export interface SfuProducedPayload {
  channelId: string;
  id: string;
}

export interface SfuConsumePayload {
  channelId: string;
  transportId: string;
  producerId: string;
  rtpCapabilities: unknown;
}

export interface SfuConsumedPayload {
  channelId: string;
  id: string;
  producerId: string;
  kind: 'audio' | 'video';
  rtpParameters: unknown;
  producerSessionId: string;
  appData: SfuMediaAppData;
}

export interface SfuProducerClosedPayload {
  channelId: string;
  producerId: string;
}

export interface SfuProducerSetPausedPayload extends SfuProducerClosedPayload {
  paused: boolean;
  purpose: 'screen';
}

export interface SfuConsumerClosedPayload {
  channelId: string;
  consumerId: string;
}

export interface SfuConsumerSetPausedPayload {
  channelId: string;
  consumerId: string;
  /** Screen consumers start paused and only resume after an explicit Watch. */
  paused: boolean;
}

export interface SfuNewProducerPayload {
  channelId: string;
  producerId: string;
  producerSessionId: string;
  kind: 'audio' | 'video';
  appData: SfuMediaAppData;
}

export interface SfuGetProducersPayload {
  channelId: string;
}

export interface SfuProducersListPayload {
  channelId: string;
  producers: SfuNewProducerPayload[];
  participants: import('./models.js').VoiceRosterParticipant[];
}

// ── Bot & Slash Command Payloads (#569) ───────────────────────────────────

/** Admin -> server: reserve a manual token link without defining the bot's identity. */
export type BotCreatePayload = Record<string, never>;

/** Server -> admin: bot created with its one-time token. */
export interface BotCreatedPayload {
  bot: BotInfo;
  /** Shown exactly once — the admin must copy it before closing the dialog. */
  token: string;
}

/** Server -> admin: the bot list. */
export interface BotListResponsePayload {
  bots: BotInfo[];
}

/** Admin -> server: revoke a bot's token and disconnect it. */
export interface BotRevokePayload {
  botId: string;
}

/** Server -> admin: bot was revoked. */
export interface BotRevokedPayload {
  botId: string;
}

/** Only bots update their own identity; botId, when present, must refer to themselves. */
export interface BotProfileUpdatePayload {
  botId?: string;
  name?: string;
  avatarBase64?: string | null;
}

export interface BotProfileUpdatedPayload {
  bot: BotInfo;
}

/** Bot -> server: register slash commands (replaces the bot's previous set). */
export interface CommandRegisterPayload {
  requestedCapabilities: BotCapability[];
  commands: Array<{
    name: string;
    description: string;
    options?: CommandOption[];
    localizations?: SlashCommand['localizations'];
    downloadsSound?: boolean;
    voiceRequirement?: SlashCommand['voiceRequirement'];
    localCapabilities?: SlashCommand['localCapabilities'];
  }>;
  settings?: BotSettingsDefinition;
}

/** Server -> bot: registration result. */
export interface CommandRegisteredPayload {
  registered: number;
  settings: BotServerSettingsSnapshot;
  permissions?: BotPermissions;
}

export type BotSettingsListResponsePayload = BotSettingsListResponse;
export type BotSettingsSnapshotPayload = BotSettingsSnapshot;
export interface BotSettingsGetPayload { botId: string }
export interface BotSettingsUpdatePayload extends BotSettingsGetPayload {
  schemaRevision: number;
  expectedRevision: number;
  patch: BotSettingsPatch;
}

/** Server -> client: available slash commands. */
export interface CommandsListResponsePayload {
  commands: SlashCommand[];
}

/** The envelope requestId is required and is remapped before dispatch to the bot. */
export interface CommandAutocompletePayload {
  botId: string;
  commandName: string;
  channelId: string;
  optionName: string;
  query: string;
  /** Zero-based page; omission preserves the original, non-paginated request. */
  page?: number;
  /** Opaque continuation returned by the bot, when its source uses cursors. */
  cursor?: string;
  options?: CommandValues;
  locale?: 'pt-BR' | 'en';
  userSettings?: BotFormValues;
  localPreparation?: LocalCommandPreparation;
}

export interface CommandAutocompleteExecutionPayload extends CommandCallerContext {
  commandName: string;
  optionName: string;
  query: string;
  page?: number;
  cursor?: string;
  options: CommandValues;
  locale: 'pt-BR' | 'en';
  settings?: BotSettingsContext;
}

export type CommandAutocompleteResultPayload = CommandAutocompleteResult;

export interface CommandAutocompleteCancelPayload {
  requestId: string;
}

/** Client -> server: invoke a slash command. */
export interface CommandInvokePayload {
  commandName: string;
  /** Which bot to target when multiple bots register the same command name. */
  botId: string;
  channelId: string;
  /** Typed options keyed by option name. */
  options?: CommandValues;
  locale?: 'pt-BR' | 'en';
  /** Consent for one local soundboard download by this invocation only. */
  allowSoundDownload?: boolean;
  userSettings?: BotFormValues;
  localPreparation?: LocalCommandPreparation;
}

/** Server -> bot: caller identity and invocation ID are assigned by the server. */
export interface CommandExecutionPayload extends Omit<CommandInvokePayload, 'userSettings' | 'localPreparation'>, CommandCallerContext {
  invocationId: string;
  settings?: BotSettingsContext;
}

export interface CommandInvokedPayload {
  invocationId: string;
  channelId: string;
  botId: string;
  commandName: string;
}

/** Bot -> server. The destination and author come from the stored invocation. */
export interface CommandResponsePayload {
  localizations?: import('./botMessages.js').BotMessageLocalizations;
  components?: import('./botCarousels.js').BotMessageComponentInput[];
  invocationId: string;
  content: string;
  /** Private by default. Public output must be explicitly requested. */
  ephemeral?: boolean;
}

export interface BotCommandMessagePayload extends Omit<CommandResponsePayload, 'components'>, BotCommandContext {
  components?: import('./botCarousels.js').BotMessageComponent[];
  messageId: string;
  channelId: string;
  botId: string;
  botName: string;
  botAvatarUrl?: string | null;
  createdAt: number;
  ephemeral: boolean;
}

/** Bot -> server: request the next private step of an invocation. */
export interface CommandPromptPayload {
  invocationId: string;
  interactionId: string;
  form: BotForm;
}

/** Server -> the originating client only. */
export interface CommandPromptReceivedPayload extends CommandPromptPayload {
  channelId: string;
  botId: string;
  botName: string;
  botAvatarUrl?: string | null;
  expiresAt: number;
}

/** Bot -> server. The envelope requestId correlates the eventual result. */
export interface CommandSoundDownloadPayload extends SoundDownloadRequest {
  invocationId: string;
}

/** Server -> originating connection. Identity and downloadId are server-assigned. */
export interface CommandSoundDownloadReceivedPayload extends CommandSoundDownloadPayload, BotCommandContext {
  downloadId: string;
  channelId: string;
  botId: string;
  botName: string;
  botAvatarUrl?: string | null;
  createdAt: number;
  expiresAt: number;
}

export interface CommandSoundDownloadCancelPayload {
  invocationId: string;
  downloadId: string;
}

export interface CommandSoundDownloadResultPayload extends CommandSoundDownloadCancelPayload {
  result: SoundDownloadResult;
}

/** Client -> server -> bot; also acknowledged to the submitting client. */
export interface CommandSubmitPayload {
  invocationId: string;
  interactionId: string;
  values: BotFormValues;
}

export interface CommandCancelPayload {
  invocationId: string;
}

export interface CommandFinishPayload {
  invocationId: string;
  failed?: boolean;
}

export type CommandFinishReason =
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'bot_disconnected'
  | 'caller_disconnected'
  | 'failed';

/** Sent to both endpoints so pending forms and handlers are always released. */
export interface CommandFinishedPayload {
  invocationId: string;
  channelId: string;
  reason: CommandFinishReason;
}

// ── Bot marketplace / installation (#578) ─────────────────────────────

/**
 * Manifest that a bot exposes at its `/manifest` endpoint.
 * Contains everything the server needs to create the bot record and deliver
 * the token back automatically.
 */
export interface BotManifest {
  requestedCapabilities: BotCapability[];
  /** Display name of the bot. */
  name: string;
  /** Short description shown in the install preview. */
  description?: string;
  /** Base64-encoded avatar image (data URI or raw base64). */
  icon?: string;
  /** Commands the bot will register on connect. Informational only. */
  commands?: Array<{ name: string; description: string }>;
  /**
   * URL where the server POSTs the token after creation.
   * The bot must accept `{ token, serverId, serverName }` and respond
   * with `{ publicKey }`.
   */
  registrationUrl: string;
}

/** Client -> server: install a bot from a manifest URL (#578). */
export interface BotInstallPayload {
  /** One-time, short-lived preview bound to the requesting administrator. */
  previewId: string;
  grantedCapabilities: BotCapability[];
}

/** Server -> client: bot installed successfully (#578). */
export interface BotInstalledPayload {
  bot: import('./models').BotInfo;
}
