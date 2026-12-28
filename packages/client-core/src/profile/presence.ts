import { MessageType, customStatusSchema, type CustomStatus, type UserSummary } from '@monky/shared';
import type { ProtocolClient, SignInPresence } from '../connection/ProtocolClient';
import type { ServerStore } from '../state/ServerStore';
import { coreText, type CoreTextKey } from '../i18n/text';

/** A color as roles and statuses keep it: `#` and six hex digits. Anything else is drawn in a neutral tone. */
export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

/** The colors offered for a custom status dot, a role and the like. */
export const COLOR_PRESETS = [
  '#5865f2', '#57f287', '#fee75c', '#eb459e', '#ed4245', '#f47b67',
  '#9b59b6', '#1abc9c', '#3498db', '#e91e63', '#95a5a6', '#e67e22',
] as const;

/** Dot colour of a custom status nobody coloured yet. */
export const DEFAULT_CUSTOM_STATUS_COLOR = COLOR_PRESETS[0];

/** A custom status draft as it would be published, or null while it has nothing to show (no text, tag or emoji). */
export function publishableCustomStatus(draft: CustomStatus): CustomStatus | null {
  const result = customStatusSchema.safeParse(draft);
  if (!result.success) return null;
  return result.data.text || result.data.emoji || result.data.tag ? result.data : null;
}

type PresenceUser = Pick<UserSummary, 'brb' | 'invisible' | 'customStatus'> | undefined;

/** The custom status shown for a person, unless they are invisible or away for a moment (custom-status). */
export function visibleCustomStatus(user: PresenceUser): CustomStatus | null {
  return user?.customStatus && !user.invisible && !user.brb ? user.customStatus : null;
}

/** How a member shows in the member list: the colour of the dot and the line under the name. */
export type MemberPresenceKind = 'invisible' | 'reconnecting' | 'brb' | 'custom' | 'voice' | 'offline' | 'online';

export function memberPresenceKind(
  member: PresenceUser,
  context: { offline: boolean; inVoice: boolean; reconnecting?: boolean },
): MemberPresenceKind {
  if (member?.invisible) return 'invisible';
  if (context.reconnecting) return 'reconnecting';
  if (!context.offline && member?.brb) return 'brb';
  if (!context.offline && visibleCustomStatus(member)) return 'custom';
  if (context.inVoice) return 'voice';
  return context.offline ? 'offline' : 'online';
}

const MEMBER_PRESENCE_TEXT: Record<Exclude<MemberPresenceKind, 'custom'>, CoreTextKey> = {
  invisible: 'main.statusInvisible',
  reconnecting: 'main.reconnecting',
  brb: 'main.statusBrb',
  voice: 'main.inVoiceChannel',
  offline: 'main.statusOffline',
  online: 'main.statusOnline',
};

/** The line under a member's name: a custom status shows its own text, the rest what the presence is called. */
export function memberPresenceText(kind: MemberPresenceKind, customStatus: CustomStatus | null, inVoice: boolean): string {
  if (kind !== 'custom') return coreText(MEMBER_PRESENCE_TEXT[kind]);
  return customStatus?.text ?? coreText(inVoice ? 'main.inVoiceChannel' : 'main.statusOnline');
}

/** Online, "Volto já", the custom status or invisible: one choice, applied to every server. */
export type PresenceStatus = 'online' | 'brb' | 'custom' | 'invisible';

/** What each app keeps of the person's presence, between launches. */
export interface PresenceSettings {
  appearOffline: boolean;
  brb: boolean;
  customStatusActive: boolean;
  customStatus: CustomStatus | null;
}

/** One connected server a presence change goes to. */
export interface PresenceTarget {
  client: Pick<ProtocolClient, 'send' | 'getStatus'>;
  server: Pick<ServerStore, 'serverDetails' | 'currentUser' | 'updateCurrentUser'>;
}

export function presenceStatusOf(settings: PresenceSettings): PresenceStatus {
  if (settings.appearOffline) return 'invisible';
  if (settings.brb) return 'brb';
  return settings.customStatusActive && settings.customStatus ? 'custom' : 'online';
}

/** The custom status others should see right now, or null when another status is chosen. */
export function publishedCustomStatus(settings: PresenceSettings): CustomStatus | null {
  return presenceStatusOf(settings) === 'custom' ? settings.customStatus : null;
}

/** The presence a new sign-in carries, so nobody sees a plain "online" before it is set. */
export function signInPresence(settings: PresenceSettings, voiceAttentionEnabled = true): SignInPresence {
  return {
    appearOffline: settings.appearOffline || undefined,
    brb: (!settings.appearOffline && settings.brb) || undefined,
    voiceAttentionOff: !voiceAttentionEnabled || undefined,
    customStatus: (!settings.appearOffline && !settings.brb && settings.customStatusActive && settings.customStatus) || undefined,
  };
}

const connectedTargets = (targets: Iterable<PresenceTarget>) => [...targets].filter(target => target.client.getStatus() === 'CONNECTED');
const negotiated = (target: PresenceTarget, feature: string) => !!target.server.serverDetails?.protocol?.features.includes(feature);

export function sendAppearOffline(targets: Iterable<PresenceTarget>, appearOffline: boolean): void {
  for (const target of targets) {
    const user = target.server.currentUser;
    if (user) target.server.updateCurrentUser({ ...user, invisible: appearOffline });
    if (target.client.getStatus() === 'CONNECTED') target.client.send(MessageType.USER_UPDATE_VISIBILITY, { appearOffline });
  }
}

/** Publishes "Volto já" to every connected server that negotiated it (user-brb); the others would answer with an error. */
export function sendBrb(targets: Iterable<PresenceTarget>, brb: boolean): void {
  for (const target of connectedTargets(targets)) if (negotiated(target, 'user-brb')) target.client.send(MessageType.USER_UPDATE_BRB, { brb });
}

/** Publishes the custom status, or clears it with null, on every server that negotiated it (custom-status). */
export function sendCustomStatus(targets: Iterable<PresenceTarget>, customStatus: CustomStatus | null): void {
  for (const target of connectedTargets(targets)) {
    if (negotiated(target, 'custom-status')) target.client.send(MessageType.USER_UPDATE_CUSTOM_STATUS, { customStatus });
  }
}

/**
 * Makes `status` the person's presence on every server and returns the settings to keep, or null when
 * nothing changes. Invisible hides the others, and the server lets only one of "Volto já" and the custom
 * status stand. The new status is set before showing up again, so nobody sees a plain "online" flash.
 */
export function choosePresence(settings: PresenceSettings, status: PresenceStatus, targets: Iterable<PresenceTarget>): PresenceSettings | null {
  if (status === 'custom' && !settings.customStatus) return null;
  const appearOffline = status === 'invisible';
  const brb = status === 'brb';
  const customStatusActive = status === 'custom';
  const visibilityChanged = settings.appearOffline !== appearOffline;
  const brbChanged = settings.brb !== brb;
  const customChanged = settings.customStatusActive !== customStatusActive;
  if (!visibilityChanged && !brbChanged && !customChanged) return null;
  const all = [...targets];
  if (brbChanged && brb) sendBrb(all, true);
  else if (customChanged && customStatusActive) sendCustomStatus(all, settings.customStatus);
  else {
    if (brbChanged) sendBrb(all, false);
    if (customChanged) sendCustomStatus(all, null);
  }
  if (visibilityChanged) sendAppearOffline(all, appearOffline);
  return { ...settings, appearOffline, brb, customStatusActive };
}

/** Saves the custom status and makes it the current choice; null deletes it. Returns the settings to keep. */
export function saveCustomStatus(settings: PresenceSettings, customStatus: CustomStatus | null, targets: Iterable<PresenceTarget>): PresenceSettings {
  const wasActive = presenceStatusOf(settings) === 'custom';
  if (!customStatus) {
    if (wasActive) sendCustomStatus(targets, null);
    return { ...settings, customStatus: null, customStatusActive: false };
  }
  if (wasActive) {
    sendCustomStatus(targets, customStatus);
    return { ...settings, customStatus };
  }
  return choosePresence({ ...settings, customStatus }, 'custom', targets) ?? { ...settings, customStatus };
}

/**
 * Another device of the same identity changed visibility or "Volto já": the settings this device should
 * adopt, or null when nothing changes. Only servers that know "Volto já" say anything about it.
 */
export function adoptOwnPresence(settings: PresenceSettings, user: UserSummary, features: readonly string[] | undefined): PresenceSettings | null {
  const invisible = user.invisible;
  const brb = features?.includes('user-brb') ? user.brb === true : undefined;
  let next = settings;
  if (typeof invisible === 'boolean' && next.appearOffline !== invisible) next = { ...next, appearOffline: invisible };
  if (brb !== undefined && !next.appearOffline && next.brb !== brb) next = { ...next, brb };
  return next === settings ? null : next;
}
