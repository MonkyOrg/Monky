import { LIMITS, Permission, isAfkTimeoutSeconds, type ServerDetails, type ServerUpdateSettingsPayload } from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';
import { coreText, type CoreTextKey, type TextParams } from '../i18n/text';
import { afkChannelIdOf } from './channels';
import { canManageIdentityBans } from './members';

export type ServerSettingsTab = 'general' | 'security' | 'voice_video' | 'storage' | 'notifications' | 'members' | 'roles' | 'bots';

/** Whoever manages the server, its roles, its bots or its events reaches its settings. */
export function canOpenServerSettings(store: Pick<ServerStore, 'hasPermission'>): boolean {
  return store.hasPermission(Permission.MANAGE_SERVER) || store.hasPermission(Permission.MANAGE_ROLES)
    || store.hasPermission(Permission.MANAGE_BOTS) || store.hasPermission(Permission.MANAGE_EVENTS);
}

/**
 * Whether a settings tab is offered. Members and roles go to who manages them
 * (bans count for members), bots to who manages bots; the other tabs show to
 * everyone who opens the settings, read-only without Manage server.
 */
export function serverSettingsTabVisible(store: Pick<ServerStore, 'hasPermission' | 'serverDetails'>, tab: ServerSettingsTab): boolean {
  switch (tab) {
    case 'members': return store.hasPermission(Permission.MANAGE_ROLES) || canManageIdentityBans(store);
    case 'roles': return store.hasPermission(Permission.MANAGE_ROLES) || store.hasPermission(Permission.MANAGE_SERVER);
    case 'bots': return store.hasPermission(Permission.MANAGE_BOTS);
    default: return true;
  }
}

export type ServerSettingsValidationError =
  | 'serverSettings.deleteUndoInvalid'
  | 'serverSettings.messageLimitInvalid'
  | 'chat.featureUpdateRequired'
  | 'serverSettings.nameInvalid'
  | 'serverSettings.passwordInvalid'
  | 'serverSettings.memberLimitInvalid'
  | 'serverSettings.memberLimitBelowCurrent'
  | 'serverSettings.storageLimitInvalid'
  | 'serverSettings.limitError'
  | 'serverSettings.turnBlockedBySfu'
  | 'serverSettings.turnUnknownSupport'
  | 'serverSettings.turnUnsupportedPlatform'
  | 'serverSettings.turnNotInstalled'
  | 'serverSettings.recentSoundsLimitInvalid'
  | 'serverSettings.afkChannelNameInvalid'
  | 'serverSettings.invalidValue';

export function serverSettingsValidationError(
  patch: ServerUpdateSettingsPayload,
  persisted: ServerDetails,
  registeredMembers?: number,
): ServerSettingsValidationError | null {
  if (patch.afkChannelEnabled !== undefined || patch.afkChannelName !== undefined || patch.afkTimeoutSeconds !== undefined) {
    if (!persisted.protocol?.features.includes('afk-channel')) return 'chat.featureUpdateRequired';
    if (patch.afkChannelName !== undefined && (patch.afkChannelName.trim().length < LIMITS.MIN_CHANNEL_NAME_LENGTH
      || patch.afkChannelName.trim().length > LIMITS.MAX_CHANNEL_NAME_LENGTH)) return 'serverSettings.afkChannelNameInvalid';
    if (patch.afkTimeoutSeconds !== undefined && !isAfkTimeoutSeconds(patch.afkTimeoutSeconds)) return 'serverSettings.invalidValue';
  }
  if (patch.messageDeleteUndoSeconds !== undefined) {
    if (!persisted.protocol?.features.includes('message-delete-undo')) return 'chat.featureUpdateRequired';
    if (!Number.isSafeInteger(patch.messageDeleteUndoSeconds) || patch.messageDeleteUndoSeconds < 1
      || patch.messageDeleteUndoSeconds > LIMITS.MAX_MESSAGE_DELETE_UNDO_SECONDS) return 'serverSettings.deleteUndoInvalid';
  }
  if (patch.maxMessageLength !== undefined) {
    if (!persisted.protocol?.features.includes('message-length-setting')) return 'chat.featureUpdateRequired';
    if (!Number.isSafeInteger(patch.maxMessageLength) || patch.maxMessageLength < 0) return 'serverSettings.messageLimitInvalid';
  }
  if (patch.recentSoundCacheEnabled !== undefined || patch.recentSoundCacheLimit !== undefined) {
    if (!persisted.protocol?.features.includes('recent-sounds')) return 'chat.featureUpdateRequired';
    if (patch.recentSoundCacheLimit !== undefined && (!Number.isSafeInteger(patch.recentSoundCacheLimit)
      || patch.recentSoundCacheLimit < LIMITS.RECENT_SOUND_CACHE_MIN_LIMIT
      || patch.recentSoundCacheLimit > LIMITS.RECENT_SOUND_CACHE_MAX_LIMIT)) {
      return 'serverSettings.recentSoundsLimitInvalid';
    }
  }
  if (patch.dmRelayEnabled !== undefined && !persisted.protocol?.features.includes('dm-relay')) {
    return 'chat.featureUpdateRequired';
  }
  if (patch.name !== undefined && (patch.name.trim().length < 2 || patch.name.trim().length > 50)) {
    return 'serverSettings.nameInvalid';
  }
  if (typeof patch.password === 'string' && !patch.password.trim()) return 'serverSettings.passwordInvalid';
  if (patch.maxUsers !== undefined) {
    if (!Number.isSafeInteger(patch.maxUsers) || patch.maxUsers < 0) return 'serverSettings.memberLimitInvalid';
    const members = registeredMembers ?? new Set([...(persisted.knownMembers ?? []), ...persisted.members].map((member) => member.id)).size;
    if (patch.maxUsers > 0 && patch.maxUsers < members) return 'serverSettings.memberLimitBelowCurrent';
  }
  if (patch.maxAttachmentFileBytes !== undefined || patch.maxAttachmentStorageBytes !== undefined) {
    const file = patch.maxAttachmentFileBytes ?? persisted.attachmentStorage?.maxFileBytes ?? LIMITS.MAX_ATTACHMENT_FILE_SIZE_DEFAULT;
    const total = patch.maxAttachmentStorageBytes ?? persisted.attachmentStorage?.maxTotalBytes ?? LIMITS.MAX_ATTACHMENT_STORAGE_TOTAL_DEFAULT;
    if (!Number.isSafeInteger(file) || !Number.isSafeInteger(total) || file < 1 || total < 1) {
      return 'serverSettings.storageLimitInvalid';
    }
    if (file > total) return 'serverSettings.limitError';
  }
  if (patch.turnEnabled === true) {
    if (persisted.voiceMode === 'sfu') return 'serverSettings.turnBlockedBySfu';
    const availability = persisted.turnAvailability;
    if (!availability) return 'serverSettings.turnUnknownSupport';
    if (!availability.supported) {
      if (availability.reason !== 'not-installed') return 'serverSettings.turnUnsupportedPlatform';
      if (!availability.autoInstallable) return 'serverSettings.turnNotInstalled';
    }
  }
  return null;
}

/**
 * Registered members, which is what the member cap counts (#403). The known
 * members also include people who joined after sign-in; the live list alone
 * would count devices rather than registered people.
 */
export function registeredMemberCount(store: Pick<ServerStore, 'serverDetails' | 'knownMembers'>): number {
  const details = store.serverDetails;
  if (!details) return 0;
  return Math.max(store.knownMembers.size, new Set(details.members.map(member => member.id)).size);
}

/** The AFK room's current name, or the default offered before it exists. */
export function afkChannelName(store: Pick<ServerStore, 'serverDetails' | 'getChannel'>): string {
  const id = afkChannelIdOf(store.serverDetails);
  return (id && store.getChannel(id)?.name) || coreText('serverSettings.afkChannelDefaultName');
}

/** "5 minutos", "1 hora": one choice of the AFK timeout. */
export function afkTimeoutLabel(seconds: number): string {
  if (seconds >= 3600) return coreText('serverSettings.afkTimeoutHour');
  const count = seconds / 60;
  return coreText(count === 1 ? 'serverSettings.afkTimeoutMinutes.one' : 'serverSettings.afkTimeoutMinutes.other', { count });
}

/**
 * Why the relay switch is unusable on this server, or null when it works.
 * In SFU mode the server already forwards every stream, so a second relay is
 * pointless whatever the host can run, and the server refuses it (#515). An
 * absent `turnAvailability` means a server older than the relay, which would
 * silently ignore the field (#429). A missing coturn is not blocking when the
 * server can install it by itself: switching the relay on installs it (#431).
 */
export function turnBlockedReason(details: Pick<ServerDetails, 'voiceMode' | 'turnAvailability'> | null | undefined): CoreTextKey | null {
  if (details?.voiceMode === 'sfu') return 'serverSettings.turnBlockedBySfu';
  const availability = details?.turnAvailability;
  if (!availability) return 'serverSettings.turnUnknownSupport';
  if (availability.supported) return null;
  if (availability.reason === 'not-installed') return availability.autoInstallable ? null : 'serverSettings.turnNotInstalled';
  return 'serverSettings.turnUnsupportedPlatform';
}

/** Heads-up shown when switching the relay on will install coturn first. */
export function turnInstallNotice(details: Pick<ServerDetails, 'turnAvailability'> | null | undefined): CoreTextKey | null {
  const availability = details?.turnAvailability;
  if (!availability || availability.supported) return null;
  return availability.reason === 'not-installed' && availability.autoInstallable ? 'serverSettings.turnWillInstall' : null;
}

export interface SettingsConfirmation {
  title: CoreTextKey;
  message: CoreTextKey;
  params?: TextParams;
  confirm: CoreTextKey;
  variant: 'warning' | 'danger';
}

/**
 * The question asked before an edit with consequences for others: going back
 * to P2P drops the SFU calls, turning the AFK room off deletes it and drops
 * whoever is in it, and removing the password lets anyone with the address in.
 */
export function settingsConfirmation(
  patch: ServerUpdateSettingsPayload, store: Pick<ServerStore, 'serverDetails' | 'getChannel'>,
): SettingsConfirmation | null {
  const persisted = store.serverDetails;
  if (!persisted) return null;
  if (patch.voiceMode === 'p2p' && persisted.voiceMode === 'sfu') {
    return { title: 'serverSettings.voiceModeDisconnectTitle', message: 'serverSettings.voiceModeDisconnectMessage',
      confirm: 'serverSettings.voiceModeDisconnectConfirm', variant: 'warning' };
  }
  if (patch.afkChannelEnabled === false && afkChannelIdOf(persisted)) {
    return { title: 'serverSettings.afkDisableTitle', message: 'serverSettings.afkDisableMessage',
      params: { name: afkChannelName(store) }, confirm: 'serverSettings.afkDisableConfirm', variant: 'danger' };
  }
  if (patch.password === null && persisted.hasPassword) {
    return { title: 'serverSettings.removePasswordTitle', message: 'serverSettings.removePasswordMessage',
      confirm: 'serverSettings.removePassword', variant: 'danger' };
  }
  return null;
}

/** The message limit as the switch and the number leave it: off is no limit (0); a number below 1 is refused when applied. */
export function messageLengthPatch(enabled: boolean, value: string): ServerUpdateSettingsPayload {
  const limit = Number(value);
  return { maxMessageLength: enabled ? limit >= 1 ? limit : Number.NaN : 0 };
}

/** The member cap as the switch and the number leave it: off is no cap; a number below 1 is refused when applied. */
export function memberLimitPatch(enabled: boolean, value: string): ServerUpdateSettingsPayload {
  const limit = Number(value);
  return { maxUsers: enabled ? limit >= 1 ? limit : Number.NaN : LIMITS.MAX_USERS_UNLIMITED };
}

/** The number the member cap field shows: the cap, or a sensible start when there is none, so switching it on never shows an empty box. */
export function memberLimitValue(store: Pick<ServerStore, 'serverDetails' | 'knownMembers'>): number {
  const maxUsers = store.serverDetails?.maxUsers ?? LIMITS.MAX_USERS_UNLIMITED;
  return maxUsers > LIMITS.MAX_USERS_UNLIMITED ? maxUsers : Math.max(store.knownMembers.size, LIMITS.MAX_USERS_DEFAULT);
}

const MEGABYTE = 1024 * 1024;

/** The attachment limits in whole megabytes, as the storage fields show them. */
export function storageLimitsMb(details: Pick<ServerDetails, 'attachmentStorage'> | null | undefined): { file: number; total: number } {
  return {
    file: (details?.attachmentStorage?.maxFileBytes ?? LIMITS.MAX_ATTACHMENT_FILE_SIZE_DEFAULT) / MEGABYTE,
    total: (details?.attachmentStorage?.maxTotalBytes ?? LIMITS.MAX_ATTACHMENT_STORAGE_TOTAL_DEFAULT) / MEGABYTE,
  };
}

/** A limit typed in megabytes, as the server keeps it in bytes. */
export function megabytesToBytes(value: string): number {
  return Math.round(Number(value) * MEGABYTE);
}
