import {
  BOT_DEVICE_STORAGE_DECISIONS, BOT_STORAGE_LIMITS, botDeviceStorageScopeSchema, isBotStorageCapability,
  type BotCapability, type BotDeviceStorageDecision, type BotDeviceStorageScope, type BotInfo, type BotPermissions, type BotStorageInfo, type BotStorageUsage,
} from '@monky/shared';
import { coreLanguage, coreText } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';

/** What is granted after a switch moves: `all` is every capability the bot asked for, never one it did not. */
export function changeBotPermission(
  requested: readonly BotCapability[] | null, granted: readonly BotCapability[], capability: BotCapability | 'all', on: boolean,
): BotCapability[] {
  return (requested ?? []).filter(entry => capability === 'all' || entry === capability ? on : granted.includes(entry));
}

/** What is wrong with the address of a bot's manifest, as typed, or null. */
export function botManifestUrlError(url: string): string | null {
  if (!url) return coreText('bots.manifestUrlRequired');
  try {
    if (['http:', 'https:'].includes(new URL(url).protocol)) return null;
  } catch {
    // Not an address at all: the same answer as one of another kind.
  }
  return coreText('bots.manifestUrlInvalid');
}

/** Why linking a bot by its address failed; silence usually means the server cannot reach the bot. */
export function botInstallError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return message.includes('Timeout') ? coreText('bots.installTimeout') : message || coreText('bots.installError');
}

export function botDisplayName(bot: Pick<BotInfo, 'profilePending' | 'name'>): string {
  return bot.profilePending ? coreText('bots.pendingIdentity') : bot.name;
}

/** The state of a linked bot, in the order it is read in the list. */
export function botListDetails(bot: BotInfo): string[] {
  return [
    bot.profilePending ? coreText('bots.pendingIdentity') : coreText(bot.online ? 'botSettings.online' : 'botSettings.offline'),
    ...(bot.bound ? [coreText('bots.tofuBound')] : []),
    ...(bot.permissions?.reviewRequired !== false ? [coreText('botPermissions.reviewPending')] : []),
    `${coreText('bots.createdAt')}: ${new Date(bot.createdAt).toLocaleDateString(coreLanguage())}`,
  ];
}

/** Warns about a linked bot whose last connection spoke another protocol, or that has not connected to this version yet. */
export function botCompatibilityWarning(bot: BotInfo): string | null {
  const { requiredProtocolVersion: protocol, lastProtocolVersion: previous } = bot;
  if (!bot.bound || protocol === undefined) return null;
  if (previous == null) return coreText('bots.compatibilityUnchecked', { protocol });
  return bot.protocolCompatible ?? previous === protocol ? null : coreText('bots.compatibilityMismatch', { previous, protocol });
}

export function serverHasBotStorage(server: Pick<ServerStore, 'serverDetails'>): boolean {
  return server.serverDetails?.protocol?.features.includes('bot-storage') === true;
}

/** Whether a bot's settings have a storage part: the server keeps files for bots and this one asked to store something. */
export function hasBotStorageSettings(permissions: BotPermissions | undefined, server: Pick<ServerStore, 'serverDetails'>): boolean {
  return serverHasBotStorage(server) && permissions?.requested?.some(isBotStorageCapability) === true;
}

/** Where a bot's data stays on this device: apart for each server, account and bot. Null while the server has not told who is who. */
export function botDeviceStorageScope(
  server: Pick<ServerStore, 'serverDetails' | 'currentUser'>, serverUrl: string | null, botId: string, botName: string,
): BotDeviceStorageScope | null {
  const parsed = botDeviceStorageScopeSchema.safeParse({
    serverUrl, serverId: server.serverDetails?.id, serverName: server.serverDetails?.name,
    userId: server.currentUser?.id, botId, botName,
  });
  return parsed.success ? parsed.data : null;
}

const MIB = 1024 * 1024;
export const BOT_STORAGE_LIMIT_MB = { min: BOT_STORAGE_LIMITS.minQuotaBytes / MIB, max: BOT_STORAGE_LIMITS.maxQuotaBytes / MIB } as const;

/** The storage limit typed in megabytes, in bytes; null when it is not one that can be set. */
export function botStorageLimitBytes(megabytes: string): number | null {
  const value = megabytes.trim() ? Number(megabytes) : Number.NaN;
  return Number.isInteger(value) && value >= BOT_STORAGE_LIMIT_MB.min && value <= BOT_STORAGE_LIMIT_MB.max ? value * MIB : null;
}

export function botStorageUsedPercent(usage: BotStorageUsage): number {
  return usage.maxBytes > 0 ? Math.max(0, Math.min(100, Math.round(usage.usedBytes / usage.maxBytes * 100))) : 0;
}

/** Why a bot stores nothing in a place yet: it did not ask for it, or nobody allowed it. */
export function botStorageNote(place: 'server' | 'device', state: BotStorageInfo['device']): string | null {
  if (!state.requested) return coreText(place === 'server' ? 'botStorage.serverNotRequested' : 'botStorage.deviceNotRequested');
  if (!state.granted) return coreText(place === 'server' ? 'botStorage.serverNotGranted' : 'botStorage.deviceNotGranted');
  return null;
}

const DECISION_TEXT = {
  ask: ['botStorage.decisionAsk', 'botStorage.decisionAskHint'],
  always: ['botStorage.decisionAlways', 'botStorage.decisionAlwaysHint'],
  never: ['botStorage.decisionNever', 'botStorage.decisionNeverHint'],
} as const;

/** What a person may answer, once and for all, to a bot that asks to store data on their device. */
export function botStorageDecisions(): Array<{ value: BotDeviceStorageDecision; label: string; description: string }> {
  return BOT_DEVICE_STORAGE_DECISIONS.map(value => ({
    value, label: coreText(DECISION_TEXT[value][0]), description: coreText(DECISION_TEXT[value][1]),
  }));
}
