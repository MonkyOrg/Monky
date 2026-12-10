import { MessageType, Permission, type ClientMessageArgs } from '@monky/shared';
import { t } from '../i18n';
import type { ServerStore } from '../stores/serverStore';
import { showConfirm } from './Dialog';

type MemberActionStore = Pick<ServerStore,
  'currentUser' | 'ownerId' | 'hasPermission' | 'getAdminRole' | 'getRole' | 'isAdminRole' | 'getAllMembersInDisplayOrder'>;

/** Sends one request to the server that owns the member being changed. */
export type MemberRequest = (...message: ClientMessageArgs) => Promise<unknown>;

export type MemberRoleChange = { name: string; role: string };

/**
 * Whether the person using the app may grant or remove the built-in Admin role.
 * The server only lets the owner do it (#397), so offering it to anyone else
 * would only end in a refusal.
 */
export function canManageAdmins(store: MemberActionStore): boolean {
  return !!store.ownerId && store.currentUser?.id === store.ownerId && !!store.getAdminRole()
    && store.hasPermission(Permission.MANAGE_ROLES);
}

/**
 * Adds or removes one role from a member. The member menu and the Members tab
 * both go through here, so they follow the same rules and report the same way.
 */
export async function changeMemberRole(
  send: MemberRequest,
  store: MemberActionStore,
  userId: string,
  roleId: string,
  assign: boolean,
): Promise<MemberRoleChange> {
  const role = store.getRole(roleId);
  if (!role) throw new Error(t('serverSettings.roleUnavailable'));
  const member = store.getAllMembersInDisplayOrder().find(entry => entry.id === userId);
  if (!member) throw new Error(t('roles.memberUnavailable'));
  if (store.isAdminRole(role) && !canManageAdmins(store)) throw new Error(t('protocolError.permissionDenied'));
  await (assign ? send(MessageType.ROLE_ASSIGN, { userId, roleId }) : send(MessageType.ROLE_UNASSIGN, { userId, roleId }));
  return { name: member.nickname, role: role.name };
}

export function memberRoleChangedMessage(assign: boolean, change: MemberRoleChange): string {
  return t(assign ? 'roles.memberAdded' : 'roles.memberRemoved', change);
}

/** Nobody removes the owner or themselves from the server. */
export function isKickProtected(store: MemberActionStore, userId: string): boolean {
  return userId === store.ownerId || userId === store.currentUser?.id;
}

/**
 * Asks before removing a member from the server and then removes them. The
 * member menu and the Members tab both go through here. Resolves whether the
 * member was removed; cancelling or aborting resolves false.
 */
export async function kickMember(
  send: MemberRequest,
  store: MemberActionStore,
  userId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const memberOf = () => store.getAllMembersInDisplayOrder().find(entry => entry.id === userId);
  const assertKickable = () => {
    if (!store.hasPermission(Permission.KICK_MEMBERS) || isKickProtected(store, userId)) {
      throw new Error(t('protocolError.permissionDenied'));
    }
    const member = memberOf();
    if (!member) throw new Error(t('roles.memberUnavailable'));
    return member;
  };
  const member = assertKickable();
  const confirmed = await showConfirm({
    title: t('userMenu.kickMember'),
    message: t('roles.confirmKickMember', { name: member.nickname }),
    confirmLabel: t('userMenu.kickMember'), variant: 'danger', focusCancel: true,
    signal,
  });
  if (!confirmed || signal?.aborted) return false;
  // The server or the member may have changed while the question was open.
  assertKickable();
  await send(MessageType.MEMBER_KICK, { targetUserId: userId });
  return true;
}
