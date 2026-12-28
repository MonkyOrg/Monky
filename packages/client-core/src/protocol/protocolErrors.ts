import { PROTOCOL_VERSION, ProtocolErrorCode, identityBanNoticeSchema } from '@monky/shared';
import { coreLanguage, coreText, type CoreTextKey } from '../i18n/text';

/**
 * The server always answers with a `ProtocolErrorCode` plus a human message in
 * Portuguese. Since the server can't know the client's language (#16), the
 * client translates the code and only falls back to the server text when the
 * code is unknown — e.g. an older client talking to a newer server.
 */
const ERROR_KEYS: Record<ProtocolErrorCode, CoreTextKey> = {
  [ProtocolErrorCode.IDENTITY_BANNED]: 'identity.banned',
  [ProtocolErrorCode.GUEST_OWNER_REQUIRED]: 'identity.guestOwnerRequired',
  [ProtocolErrorCode.OWNER_CLAIM_INVALID]: 'identity.ownerClaimInvalid',
  [ProtocolErrorCode.AUTH_INVALID_PASSWORD]: 'protocolError.authInvalidPassword',
  [ProtocolErrorCode.NICKNAME_ALREADY_EXISTS]: 'protocolError.nicknameAlreadyExists',
  [ProtocolErrorCode.NICKNAME_INVALID]: 'protocolError.nicknameInvalid',
  [ProtocolErrorCode.CHANNEL_NOT_FOUND]: 'protocolError.channelNotFound',
  [ProtocolErrorCode.CHANNEL_FULL]: 'protocolError.channelFull',
  [ProtocolErrorCode.MESSAGE_TOO_LONG]: 'protocolError.messageTooLong',
  [ProtocolErrorCode.RATE_LIMITED]: 'protocolError.rateLimited',
  [ProtocolErrorCode.AUTH_RATE_LIMITED]: 'protocolError.authRateLimited',
  [ProtocolErrorCode.AVATAR_TOO_LARGE]: 'protocolError.avatarTooLarge',
  [ProtocolErrorCode.AVATAR_INVALID_TYPE]: 'protocolError.avatarInvalidType',
  [ProtocolErrorCode.SERVER_FULL]: 'protocolError.serverFull',
  [ProtocolErrorCode.PROTOCOL_VERSION_UNSUPPORTED]: 'protocolError.protocolVersionUnsupported',
  [ProtocolErrorCode.FEATURE_REQUIRES_UPDATE]: 'chat.featureUpdateRequired',
  [ProtocolErrorCode.MINIAPP_BROWSER_DESKTOP_REQUIRED]: 'browser.desktopHostRequired',
  [ProtocolErrorCode.FEATURE_UNAVAILABLE]: 'protocolError.featureUnavailable',
  [ProtocolErrorCode.DM_RELAY_DISABLED]: 'protocolError.dmRelayDisabled',
  [ProtocolErrorCode.INTERNAL_ERROR]: 'protocolError.internalError',
  [ProtocolErrorCode.UNAUTHORIZED]: 'protocolError.unauthorized',
  [ProtocolErrorCode.PERMISSION_DENIED]: 'protocolError.permissionDenied',
  [ProtocolErrorCode.BAD_REQUEST]: 'protocolError.badRequest',
  [ProtocolErrorCode.COMMUNITY_INVALID]: 'community.invalidRequest',
  [ProtocolErrorCode.COMMUNITY_CONFLICT]: 'community.changed',
  [ProtocolErrorCode.FORUM_INVALID]: 'forum.invalidRequest',
  [ProtocolErrorCode.MESSAGE_SEARCH_INVALID]: 'community.invalidSearch',
  [ProtocolErrorCode.ATTACHMENT_TOO_LARGE]: 'protocolError.attachmentTooLarge',
  [ProtocolErrorCode.ATTACHMENT_INVALID_TYPE]: 'protocolError.attachmentInvalidType',
  [ProtocolErrorCode.STORAGE_FULL]: 'protocolError.storageFull',
  [ProtocolErrorCode.TURN_UNAVAILABLE]: 'protocolError.turnUnavailable',
  [ProtocolErrorCode.SFU_UNAVAILABLE]: 'protocolError.sfuUnavailable',
  [ProtocolErrorCode.VOICE_RECONNECT_EXPIRED]: 'voiceReconnect.expired',
  [ProtocolErrorCode.VOICE_MOVE_SUPERSEDED]: 'protocolError.voiceMoveSuperseded',
  [ProtocolErrorCode.BOT_OFFLINE]: 'protocolError.botOffline',
  [ProtocolErrorCode.BOT_COMMAND_NOT_FOUND]: 'protocolError.botCommandNotFound',
  [ProtocolErrorCode.BOT_INVALID_OPTIONS]: 'protocolError.botInvalidOptions',
  [ProtocolErrorCode.BOT_INTERACTION_EXPIRED]: 'protocolError.botInteractionExpired',
  [ProtocolErrorCode.BOT_INTERACTION_INVALID]: 'protocolError.botInteractionInvalid',
  [ProtocolErrorCode.BOT_COMMAND_BUSY]: 'protocolError.botCommandBusy',
  [ProtocolErrorCode.BOT_INVALID_PROFILE]: 'protocolError.botInvalidProfile',
  [ProtocolErrorCode.BOT_SETTINGS_INVALID]: 'botSettings.stalePreferences',
  [ProtocolErrorCode.BOT_SETTINGS_CONFLICT]: 'botSettings.conflict',
  [ProtocolErrorCode.BOT_PERMISSIONS_REQUIRED]: 'botPermissions.denied',
  [ProtocolErrorCode.BOT_CAPABILITIES_INVALID]: 'botPermissions.invalidDeclaration',
  [ProtocolErrorCode.BOT_PERMISSIONS_CONFLICT]: 'botPermissions.conflict',
  [ProtocolErrorCode.BOT_MANIFEST_CHANGED]: 'botPermissions.manifestChanged',
  [ProtocolErrorCode.BOT_SCREEN_CONFLICT]: 'botScreen.actionError',
  [ProtocolErrorCode.BOT_SCREEN_NOT_FOUND]: 'botScreen.loadError',
  [ProtocolErrorCode.BOT_VOICE_REQUIRED]: 'protocolError.botVoiceRequired',
  [ProtocolErrorCode.BOT_VOICE_CHANNEL_MISMATCH]: 'protocolError.botVoiceChannelMismatch',
};

/**
 * A server released before #355 had no dedicated code for a version mismatch:
 * the rejection came from the payload schema and arrived as a generic
 * BAD_REQUEST carrying this message. Recognising it is what lets a current
 * client say "the server is the outdated side" instead of "invalid request".
 */
const LEGACY_MISMATCH_MESSAGE = /vers[ãa]o de protocolo/i;
const LEGACY_EXPECTED_VERSION = /esperado:\s*(\d+)/i;

/**
 * Servers released before #567 only accepted unaccented letters, digits, spaces
 * and `_ - .` in a nickname. They refuse anything else with this exact text —
 * as BAD_REQUEST while connecting and NICKNAME_INVALID when renaming — which on
 * its own reads like the person typed something wrong, not that the server is old.
 */
const LEGACY_NICKNAME_CHARACTERS_MESSAGE = 'Nickname contém caracteres inválidos';

const BOT_ADDRESS_ERRORS = new Map<string, CoreTextKey>([
  ['Não foi possível determinar o endereço do servidor para o bot. Reconecte usando a URL completa do servidor.', 'bots.serverAddressUnavailable'],
  ['Um bot remoto não pode usar localhost para acessar este servidor. Reconecte pelo IP ou domínio acessível ao bot e tente novamente.', 'bots.serverAddressLoopback'],
]);
const COMMUNITY_ERRORS = new Map<string, CoreTextKey>([
  ['Live actions are disabled.', 'poll.liveActionsDisabled'],
]);
const POLL_ERRORS = new Map<string, CoreTextKey>([
  ['Poll is closed.', 'poll.closedError'],
]);

/**
 * The protocol version the server speaks, or `null` when the rejection was not
 * a version mismatch at all. A mismatch with an unknown remote version is
 * reported as `{ serverVersion: null }`.
 */
function detectVersionMismatch(
  code: string | undefined,
  serverMessage: string | undefined,
  serverProtocolVersion: number | undefined
): { serverVersion: number | null } | null {
  if (code === ProtocolErrorCode.PROTOCOL_VERSION_UNSUPPORTED) {
    return { serverVersion: typeof serverProtocolVersion === 'number' ? serverProtocolVersion : null };
  }
  if (code === ProtocolErrorCode.BAD_REQUEST && serverMessage && LEGACY_MISMATCH_MESSAGE.test(serverMessage)) {
    const match = LEGACY_EXPECTED_VERSION.exec(serverMessage);
    return { serverVersion: match ? Number.parseInt(match[1], 10) : null };
  }
  return null;
}

function describeVersionMismatch(serverVersion: number | null): string {
  if (serverVersion === null) return coreText('protocolError.protocolVersionUnsupported');
  return serverVersion > PROTOCOL_VERSION
    ? coreText('protocolError.protocolVersionClientOutdated')
    : coreText('protocolError.protocolVersionServerOutdated');
}

/** What a protocol error means to the person, in the app's language. */
export function translateProtocolError(
  code: string | undefined,
  serverMessage?: string,
  serverProtocolVersion?: number
): string {
  const mismatch = detectVersionMismatch(code, serverMessage, serverProtocolVersion);
  if (mismatch) return describeVersionMismatch(mismatch.serverVersion);
  if ((code === ProtocolErrorCode.BAD_REQUEST || code === ProtocolErrorCode.NICKNAME_INVALID)
    && serverMessage === LEGACY_NICKNAME_CHARACTERS_MESSAGE) return coreText('protocolError.nicknameServerOutdated');
  const badRequestKey = code === ProtocolErrorCode.BAD_REQUEST && serverMessage
    ? BOT_ADDRESS_ERRORS.get(serverMessage) ?? POLL_ERRORS.get(serverMessage) : undefined;
  if (badRequestKey) return coreText(badRequestKey);
  const communityKey = code === ProtocolErrorCode.COMMUNITY_INVALID && serverMessage
    ? COMMUNITY_ERRORS.get(serverMessage) : undefined;
  if (communityKey) return coreText(communityKey);

  const key = code ? ERROR_KEYS[code as ProtocolErrorCode] : undefined;
  // For BAD_REQUEST, prefer the server's specific message (e.g. bot install
  // errors) over the generic "Requisição inválida" / "Invalid request".
  if (key && !(code === ProtocolErrorCode.BAD_REQUEST && serverMessage)) return coreText(key);
  return serverMessage || (key ? coreText(key) : undefined) || code || coreText('protocolError.internalError');
}

/** The notice of an identity ban: when it ends and why, as the server sent it. */
export function identityBanMessage(value: unknown): string {
  const parsed = identityBanNoticeSchema.safeParse(value);
  if (!parsed.success) return coreText('identity.banned');
  const ban = parsed.data;
  const duration = ban.expiresAt === null ? coreText('identity.banPermanent')
    : coreText('identity.banUntil', { time: new Date(ban.expiresAt).toLocaleString(coreLanguage()) });
  return `${coreText('identity.banned')}\n${duration}${ban.reason ? `\n${coreText('identity.banReason')}: ${ban.reason}` : ''}`;
}
