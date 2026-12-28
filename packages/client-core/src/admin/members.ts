import {
  MAX_IDENTITY_BAN_DURATION_SECONDS, MessageType, Permission, identityBanSchema,
  type ChannelSummary, type ClientMessageArgs, type IdentityBanRequest, type Role, type SoftMuteAction, type UserSummary,
  type VoiceParticipantState,
} from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';
import { coreText } from '../i18n/text';
import { durationMinutes, type DurationUnit } from '../community/duration';
import { afkChannelIdOf } from './channels';

/** What the member rules read from a server's state. */
export type MemberAdminStore = Pick<ServerStore,
  'currentUser' | 'ownerId' | 'hasPermission' | 'getAdminRole' | 'getRole' | 'isAdminRole' | 'getAllMembersInDisplayOrder'
  | 'getUserRoleIds' | 'roles' | 'serverDetails' | 'knownMembers' | 'getChannel'>;

/** Sends one request to the server that owns the member being changed. */
export type MemberRequest = (...message: ClientMessageArgs) => Promise<unknown>;

export interface MemberRoleChange {
  name: string;
  role: string;
}

/**
 * Whether the person using the app may grant or remove the built-in Admin role.
 * The server only lets the owner do it (#397), so offering it to anyone else
 * would only end in a refusal.
 */
export function canManageAdmins(store: Pick<MemberAdminStore, 'ownerId' | 'currentUser' | 'getAdminRole' | 'hasPermission'>): boolean {
  return !!store.ownerId && store.currentUser?.id === store.ownerId && !!store.getAdminRole()
    && store.hasPermission(Permission.MANAGE_ROLES);
}

/** Nobody removes the owner or themselves from the server. */
export function isKickProtected(store: Pick<MemberAdminStore, 'ownerId' | 'currentUser'>, userId: string): boolean {
  return userId === store.ownerId || userId === store.currentUser?.id;
}

/** The roles a member menu can give or take: neither the automatic ones nor Admin, highest first. */
export function manageableRoles(store: Pick<MemberAdminStore, 'roles' | 'isAdminRole'>): Role[] {
  return store.roles.filter(role => !role.isDefault && !store.isAdminRole(role)).sort((a, b) => b.position - a.position);
}

/**
 * Adds or removes one role from a member. Every place that changes a member's
 * roles goes through here, so they follow the same rules and report the same way.
 */
export async function changeMemberRole(
  send: MemberRequest, store: MemberAdminStore, userId: string, roleId: string, assign: boolean,
): Promise<MemberRoleChange> {
  const role = store.getRole(roleId);
  if (!role) throw new Error(coreText('serverSettings.roleUnavailable'));
  const member = store.getAllMembersInDisplayOrder().find(entry => entry.id === userId);
  if (!member) throw new Error(coreText('roles.memberUnavailable'));
  if (store.isAdminRole(role) && !canManageAdmins(store)) throw new Error(coreText('protocolError.permissionDenied'));
  await (assign ? send(MessageType.ROLE_ASSIGN, { userId, roleId }) : send(MessageType.ROLE_UNASSIGN, { userId, roleId }));
  return { name: member.nickname, role: role.name };
}

export function memberRoleChangedMessage(assign: boolean, change: MemberRoleChange): string {
  return coreText(assign ? 'roles.memberAdded' : 'roles.memberRemoved', { ...change });
}

/**
 * The member about to be removed from the server, checked again right before
 * the request: the server or the member may have changed while the question
 * was open. Throws the reason it cannot be done.
 */
export function kickableMember(store: MemberAdminStore, userId: string): UserSummary {
  if (!store.hasPermission(Permission.KICK_MEMBERS) || isKickProtected(store, userId)) {
    throw new Error(coreText('protocolError.permissionDenied'));
  }
  const member = store.getAllMembersInDisplayOrder().find(entry => entry.id === userId);
  if (!member) throw new Error(coreText('roles.memberUnavailable'));
  return member;
}

export function canManageIdentityBans(store: Pick<MemberAdminStore, 'hasPermission' | 'serverDetails'>): boolean {
  return store.hasPermission(Permission.MANAGE_SERVER) && store.serverDetails?.protocol?.features.includes('identity-bans') === true;
}

export function canBanIdentity(store: MemberAdminStore, userId: string): boolean {
  const target = store.knownMembers.get(userId);
  return canManageIdentityBans(store) && !!target && !target.isBot && userId !== store.ownerId && userId !== store.currentUser?.id;
}

export interface SoftMuteContext {
  isSelf: boolean;
  isBot: boolean;
  /** Mute Members (to mute) or Deafen Members (to deafen) on the server whose menu is open. */
  permitted: boolean;
  /** Features negotiated with that server. */
  features: readonly string[] | undefined;
  /** The person's devices in a call on that server. */
  targetVoiceStates: ReadonlyArray<{ isMuted: boolean; isDeafened: boolean }>;
}

export type SoftMuteOption = 'hidden' | 'available' | 'already';

/**
 * "Mutar microfone" and "Ensurdecer" on someone's menu: offered for another
 * person in a call, to whoever holds the permission; shown but unavailable
 * when every device of theirs in a call already is. A deafened device has its
 * microphone off too.
 */
export function softMuteOption(action: SoftMuteAction, context: SoftMuteContext): SoftMuteOption {
  if (context.isSelf || context.isBot || !context.permitted || context.features?.includes('voice-soft-mute') !== true
    || context.targetVoiceStates.length === 0) return 'hidden';
  const already = context.targetVoiceStates.every(state => action === 'mute' ? state.isMuted || state.isDeafened : state.isDeafened);
  return already ? 'already' : 'available';
}

/**
 * Why a member cannot be moved to a voice room, or null when the move may be
 * asked (#390). Only idle members go to the AFK room. Bots never enter private
 * rooms through someone else. An unknown room is deliberately allowed: the
 * server stays the authority, and guessing here would block a legitimate move.
 */
export function moveBlock(
  store: Pick<MemberAdminStore, 'serverDetails' | 'getChannel' | 'knownMembers'>, userId: string, channelId: string,
): { kind: 'afk' } | { kind: 'private'; channel: ChannelSummary } | null {
  if (channelId === afkChannelIdOf(store.serverDetails)) return { kind: 'afk' };
  const channel = store.getChannel(channelId);
  if (!channel) return null;
  return store.knownMembers.get(userId)?.isBot && channel.isPrivate ? { kind: 'private', channel } : null;
}

export interface MemberAdminTarget {
  user: UserSummary;
  isSelf: boolean;
  /** The person's devices in a call on this server. */
  voiceStates: readonly VoiceParticipantState[];
  /** The device that a voice kick or move acts on, when the person is in a call. */
  voiceState: VoiceParticipantState | undefined;
}

export interface MemberAdminActions {
  softMute: SoftMuteOption;
  softDeafen: SoftMuteOption;
  serverMute: boolean;
  serverDeafen: boolean;
  kickVoice: boolean;
  kickMember: boolean;
  /** The voice rooms the person can be moved to; none when moving is not possible. */
  moveTargets: ChannelSummary[];
  /** The roles that can be given or taken; none when roles cannot be managed here. */
  roles: Role[];
  /** The Admin role, when this person may promote or demote the member. */
  adminRole: Role | null;
  isAdmin: boolean;
  ban: boolean;
  /** Whether the member's card shows a moderation section at all. */
  any: boolean;
}

/**
 * What the person using the app may do to a member from their card or menu.
 * Whatever their permissions do not cover is not offered: the server would
 * only refuse it. Each app reads the same answer, so the desktop's menu and the
 * phone's card offer the same actions to the same person.
 */
export function memberAdminActions(store: MemberAdminStore, target: MemberAdminTarget): MemberAdminActions {
  const { user, isSelf, voiceStates, voiceState } = target;
  const features = store.serverDetails?.protocol?.features;
  const canMute = store.hasPermission(Permission.MUTE_MEMBERS);
  const canDeafen = store.hasPermission(Permission.DEAFEN_MEMBERS);
  const softContext = { isSelf, isBot: !!user.isBot, features, targetVoiceStates: voiceStates };
  const afkChannelId = afkChannelIdOf(store.serverDetails);
  // Nobody is brought to the AFK room by hand: it only receives idle members.
  const voiceChannels = store.hasPermission(Permission.MOVE_MEMBERS)
    ? (store.serverDetails?.channels ?? []).filter(channel => channel.type === 'VOICE' && channel.id !== afkChannelId) : [];
  const roles = manageableRoles(store);
  const adminRole = store.getAdminRole() ?? null;
  const canManageAdmin = !user.isBot && user.id !== store.ownerId && canManageAdmins(store);
  const actions: Omit<MemberAdminActions, 'any'> = {
    softMute: softMuteOption('mute', { ...softContext, permitted: canMute }),
    softDeafen: softMuteOption('deafen', { ...softContext, permitted: canDeafen }),
    serverMute: canMute,
    serverDeafen: canDeafen,
    // Kick and move still require a live voice connection; mute and deafen target the identity.
    kickVoice: !!voiceState && store.hasPermission(Permission.KICK_MEMBERS),
    // Removing someone from the server, unlike the voice kick, needs no live call.
    kickMember: !user.isBot && store.hasPermission(Permission.KICK_MEMBERS) && !isKickProtected(store, user.id),
    moveTargets: voiceState ? voiceChannels : [],
    roles: !user.isBot && store.hasPermission(Permission.MANAGE_ROLES) ? roles : [],
    adminRole: canManageAdmin ? adminRole : null,
    isAdmin: !!adminRole && store.getUserRoleIds(user.id).includes(adminRole.id),
    ban: canBanIdentity(store, user.id),
  };
  return {
    ...actions,
    any: actions.ban || actions.kickMember || actions.serverMute || actions.serverDeafen || actions.kickVoice
      || actions.moveTargets.length > 0 || actions.roles.length > 0 || !!actions.adminRole,
  };
}

/** The longest ban the duration field accepts in `unit`. */
export function longestIdentityBan(unit: DurationUnit): number {
  return Math.floor(MAX_IDENTITY_BAN_DURATION_SECONDS / (durationMinutes('1', unit) * 60));
}

/** The ban request from the form, or null when the server would refuse it (no reason, a duration out of range). */
export function identityBanRequest(input: {
  targetUserId: string; reason: string; showReason: boolean; permanent: boolean; duration: string; unit: DurationUnit;
}): IdentityBanRequest | null {
  const durationSeconds = input.permanent ? null : durationMinutes(input.duration, input.unit) * 60;
  const parsed = identityBanSchema.safeParse({
    targetUserId: input.targetUserId, reason: input.reason, showReason: input.showReason, durationSeconds,
  });
  return parsed.success ? parsed.data : null;
}
