import {
  CHANNEL_PERMISSIONS, EVERYONE_ROLE_ID, LIMITS, MessageType, Permission, channelOverwrites, channelPermissionTargetKey,
  type ChannelAccessRules, type ChannelCategory, type ChannelPermissionOverwrite, type ChannelSummary, type ClientMessageArgs,
  type ServerDetails,
} from '@monky/shared';
import type { CoreTextKey } from '../i18n/text';

/**
 * The AFK voice room of a server that negotiated `afk-channel`. Its id is
 * known even when the room itself is not listed for this member, because idle
 * members are moved there whether or not they could find it themselves.
 */
export function afkChannelIdOf(details: ServerDetails | null | undefined): string | null {
  return details?.protocol?.features.includes('afk-channel') ? details.afkChannelId ?? null : null;
}

/** The user limit shown next to a voice room, or null when it has none or the server predates it. */
export function voiceUserLimitOf(details: ServerDetails | null | undefined, channel: ChannelSummary): number | null {
  if (!details?.protocol?.features.includes('voice-user-limit') || channel.type !== 'VOICE') return null;
  if (channel.id === afkChannelIdOf(details)) return null;
  const limit = channel.maxParticipants ?? LIMITS.VOICE_USER_LIMIT_NONE;
  return limit > LIMITS.VOICE_USER_LIMIT_NONE ? limit : null;
}

/** Whether a voice room's settings offer the user limit: never the AFK room, and only where the server understands it. */
export function offersVoiceUserLimit(details: ServerDetails | null | undefined, channel: ChannelSummary): boolean {
  return channel.type === 'VOICE' && !!details?.protocol?.features.includes('voice-user-limit') && channel.id !== afkChannelIdOf(details);
}

/**
 * Reads the user limit typed in the channel settings: blank means no limit
 * (0), a whole number from 1 to LIMITS.VOICE_USER_LIMIT_MAX is a limit, and
 * anything else is null so the form can refuse it.
 */
export function parseVoiceUserLimitInput(raw: string): number | null {
  const value = raw.trim();
  if (value === '') return LIMITS.VOICE_USER_LIMIT_NONE;
  if (!/^\d+$/.test(value)) return null;
  const limit = Number(value);
  return limit >= 1 && limit <= LIMITS.VOICE_USER_LIMIT_MAX ? limit : null;
}

/** A channel or category name the server accepts: 2 to 50 characters once trimmed. */
export function isValidChannelName(name: string): boolean {
  const length = name.trim().length;
  return length >= LIMITS.MIN_CHANNEL_NAME_LENGTH && length <= LIMITS.MAX_CHANNEL_NAME_LENGTH;
}

/** The question asked before a channel is deleted: text rooms and the others are worded apart. */
export function deleteChannelPrompt(channel: Pick<ChannelSummary, 'type'>): { title: CoreTextKey; message: CoreTextKey } {
  return channel.type === 'TEXT'
    ? { title: 'main.deleteTextChannelTitle', message: 'main.deleteTextChannelMessage' }
    : { title: 'main.deleteVoiceChannelTitle', message: 'main.deleteVoiceChannelMessage' };
}

export interface ChannelPermissionRow {
  bit: Permission;
  label: CoreTextKey;
  description: CoreTextKey;
}

const CHANNEL_PERMISSION_ROWS: readonly ChannelPermissionRow[] = [
  { bit: Permission.VIEW_CHANNEL, label: 'permissions.viewChannel', description: 'permissions.viewChannelDesc' },
  { bit: Permission.READ_MESSAGES, label: 'permissions.readMessages', description: 'permissions.readMessagesDesc' },
  { bit: Permission.SEND_MESSAGES, label: 'permissions.sendMessages', description: 'permissions.sendMessagesDesc' },
  { bit: Permission.ATTACH_FILES, label: 'permissions.attachFiles', description: 'permissions.attachFilesDesc' },
  { bit: Permission.SPEAK, label: 'permissions.speak', description: 'permissions.speakDesc' },
  { bit: Permission.USE_SOUNDBOARD, label: 'permissions.useSoundboard', description: 'permissions.useSoundboardDesc' },
  { bit: Permission.USE_BOT_COMMANDS, label: 'permissions.useBotCommands', description: 'permissions.useBotCommandsDesc' },
];
const VOICE_ONLY = Permission.SPEAK | Permission.MUTE_MEMBERS | Permission.DEAFEN_MEMBERS | Permission.USE_SOUNDBOARD;

/** The permissions a channel's or category's rules can set: voice ones only where voice happens. */
export function channelPermissionRows(target: { kind: 'channel'; type: ChannelSummary['type'] } | { kind: 'category' }): ChannelPermissionRow[] {
  return CHANNEL_PERMISSION_ROWS.filter(row => (row.bit & CHANNEL_PERMISSIONS) !== 0
    && (target.kind === 'category' || target.type === 'VOICE' || (row.bit & VOICE_ONLY) === 0));
}

/** A rule's three positions for one permission: taken away, left to the roles, or given. */
export type ChannelPermissionState = 'deny' | 'inherit' | 'allow';

export function channelPermissionState(rule: ChannelPermissionOverwrite | undefined, bit: Permission): ChannelPermissionState {
  return rule && rule.deny & bit ? 'deny' : rule && rule.allow & bit ? 'allow' : 'inherit';
}

/** The rules with one permission of one target set; Everyone gains a rule of its own when it had none. */
export function withChannelPermissionState(
  overwrites: readonly ChannelPermissionOverwrite[], targetKey: string, bit: Permission, state: ChannelPermissionState,
): ChannelPermissionOverwrite[] {
  const next = overwrites.map(rule => ({ ...rule }));
  let rule = next.find(entry => channelPermissionTargetKey(entry) === targetKey);
  if (!rule) {
    if (targetKey !== EVERYONE_ROLE_ID) return next;
    rule = { roleId: null, allow: 0, deny: 0 };
    next.push(rule);
  }
  rule.allow = (rule.allow & ~bit) | (state === 'allow' ? bit : 0);
  rule.deny = (rule.deny & ~bit) | (state === 'deny' ? bit : 0);
  return next;
}

function normalizedRules(rules: readonly ChannelPermissionOverwrite[]): string {
  return JSON.stringify(rules
    .filter(rule => rule.allow !== 0 || rule.deny !== 0)
    .map(rule => ({ target: channelPermissionTargetKey(rule), allow: rule.allow, deny: rule.deny }))
    .sort((a, b) => a.target.localeCompare(b.target)));
}

/** Whether a channel's rules are exactly its category's: it then follows the category from now on. */
export function matchesCategoryRules(
  parent: ChannelAccessRules | null | undefined, isPrivate: boolean, overwrites: readonly ChannelPermissionOverwrite[],
): boolean {
  return !!parent && isPrivate === parent.isPrivate && normalizedRules(overwrites) === normalizedRules(channelOverwrites(parent));
}

export type ChannelSettingsTarget = { kind: 'channel'; value: ChannelSummary } | { kind: 'category'; value: ChannelCategory };

export interface ChannelSettingsEdit {
  name: string;
  /** Channels only: the category it sits in, or null outside every category. */
  categoryId: string | null;
  /** Channels only: whether its rules are its category's. */
  inherited: boolean;
  overwrites: readonly ChannelPermissionOverwrite[];
  isPrivate: boolean;
  /** Voice rooms that offer it: the limit typed (0 for none); undefined where it is not offered. */
  userLimit?: number;
  /** Channels only. */
  botCommandsEnabled: boolean;
}

/**
 * The request that saves a channel's or category's settings. Only what changed
 * travels: rules the person did not touch keep the server's own, and a channel
 * that follows its category sends no rules at all.
 */
export function channelSettingsRequest(target: ChannelSettingsTarget, edit: ChannelSettingsEdit): ClientMessageArgs {
  const changedRules = {
    ...(JSON.stringify(edit.overwrites) !== JSON.stringify(channelOverwrites(target.value)) ? { permissionOverwrites: [...edit.overwrites] } : {}),
    ...(edit.isPrivate !== target.value.isPrivate ? { isPrivate: edit.isPrivate } : {}),
  };
  const name = edit.name.trim();
  if (target.kind === 'category') return [MessageType.CATEGORY_UPDATE, { categoryId: target.value.id, name, ...changedRules }];
  const changedLimit = edit.userLimit !== undefined && edit.userLimit !== (target.value.maxParticipants ?? LIMITS.VOICE_USER_LIMIT_NONE)
    ? { maxParticipants: edit.userLimit } : {};
  return [MessageType.CHANNEL_UPDATE, {
    channelId: target.value.id, name, categoryId: edit.categoryId, inheritCategoryPermissions: edit.inherited,
    ...changedLimit, botCommandsEnabled: edit.botCommandsEnabled, ...(edit.inherited ? {} : changedRules),
  }];
}
