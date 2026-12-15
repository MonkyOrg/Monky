import {
  EVERYONE_ROLE_ID, MessageType, Permission,
  type ClientMessageArgs, type Role, type RoleModel, type RoleUpdatePayload,
} from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';
import { coreText, type CoreTextKey } from '../i18n/text';

/** The longest role name the server keeps. */
export const ROLE_NAME_MAX_LENGTH = 32;

export function isValidRoleName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= ROLE_NAME_MAX_LENGTH;
}

export interface RolePermissionItem {
  bit: Permission;
  label: CoreTextKey;
  description: CoreTextKey;
}

const ROLE_PERMISSION_ITEMS: readonly RolePermissionItem[] = [
  { bit: Permission.VIEW_CHANNEL, label: 'permissions.viewChannel', description: 'permissions.viewChannelDesc' },
  { bit: Permission.MANAGE_CHANNELS, label: 'permissions.manageChannels', description: 'permissions.manageChannelsDesc' },
  { bit: Permission.MANAGE_SERVER, label: 'permissions.manageServer', description: 'permissions.manageServerDesc' },
  { bit: Permission.MANAGE_EVENTS, label: 'permissions.manageEvents', description: 'permissions.manageEventsDesc' },
  { bit: Permission.EMIT_LIVE_ACTIONS, label: 'permissions.emitLiveActions', description: 'permissions.emitLiveActionsDesc' },
  { bit: Permission.VIEW_SERVER_MONITOR, label: 'permissions.viewServerMonitor', description: 'permissions.viewServerMonitorDesc' },
  { bit: Permission.VIEW_AUDIT_LOG, label: 'permissions.viewAuditLog', description: 'permissions.viewAuditLogDesc' },
  { bit: Permission.MANAGE_ROLES, label: 'permissions.manageRoles', description: 'permissions.manageRolesDesc' },
  { bit: Permission.KICK_MEMBERS, label: 'permissions.kickMembers', description: 'permissions.kickMembersDesc' },
  { bit: Permission.SPEAK, label: 'permissions.speak', description: 'permissions.speakDesc' },
  { bit: Permission.MUTE_MEMBERS, label: 'permissions.muteMembers', description: 'permissions.muteMembersDesc' },
  { bit: Permission.DEAFEN_MEMBERS, label: 'permissions.deafenMembers', description: 'permissions.deafenMembersDesc' },
  { bit: Permission.MOVE_MEMBERS, label: 'permissions.moveMembers', description: 'permissions.moveMembersDesc' },
  { bit: Permission.SEND_MESSAGES, label: 'permissions.sendMessages', description: 'permissions.sendMessagesDesc' },
  { bit: Permission.READ_MESSAGES, label: 'permissions.readMessages', description: 'permissions.readMessagesDesc' },
  { bit: Permission.ATTACH_FILES, label: 'permissions.attachFiles', description: 'permissions.attachFilesDesc' },
  { bit: Permission.USE_SOUNDBOARD, label: 'permissions.useSoundboard', description: 'permissions.useSoundboardDesc' },
  { bit: Permission.MANAGE_BOTS, label: 'permissions.manageBots', description: 'permissions.manageBotsDesc' },
  { bit: Permission.CONFIGURE_BOTS, label: 'permissions.configureBots', description: 'permissions.configureBotsDesc' },
  { bit: Permission.USE_BOT_COMMANDS, label: 'permissions.useBotCommands', description: 'permissions.useBotCommandsDesc' },
];

/** The switches of a role's permissions. Older servers have no audit log, so that switch would grant nothing there. */
export function rolePermissionItems(features: readonly string[] | undefined): RolePermissionItem[] {
  const hasAudit = features?.includes('server-audit') === true;
  return ROLE_PERMISSION_ITEMS.filter(item => item.bit !== Permission.VIEW_AUDIT_LOG || hasAudit);
}

/** The first permissions a role grants, for the roles list. */
export function describeRolePermissions(role: Pick<Role, 'permissions'>, features: readonly string[] | undefined): string {
  if (role.permissions & Permission.ADMINISTRATOR) return coreText('permissions.administrator');
  const labels = rolePermissionItems(features).filter(item => role.permissions & item.bit).map(item => coreText(item.label));
  return labels.slice(0, 3).join(', ') || coreText('roles.noExtraPermissions');
}

/**
 * A switch grants the permission to whoever has the role. 36.1 servers still
 * store denials, so a granted bit must not stay denied there.
 */
export function rolePermissionPayload(roleId: string, role: Pick<Role, 'deny'>, permissions: number, model: RoleModel): RoleUpdatePayload {
  return roleId !== EVERYONE_ROLE_ID && model === 'deny'
    ? { roleId, permissions, deny: ((role.deny ?? 0) & ~permissions) >>> 0 }
    : { roleId, permissions };
}

/** A new role. Without `deny`, a 36.1 server would read the switches as a full mask and deny everything else. */
export function roleCreateRequest(
  input: { name: string; color: string; isDefault: boolean; permissions: number }, model: RoleModel,
): ClientMessageArgs {
  return [MessageType.ROLE_CREATE, { ...input, name: input.name.trim(), ...(model === 'deny' ? { deny: 0 } : {}) }];
}

type RoleStore = Pick<ServerStore, 'hasPermission' | 'isAdminRole' | 'currentUser' | 'ownerId' | 'everyonePermissions' | 'getRole'>;

/** Everyone is not deletable; the automatic and Admin roles only by the owner. */
export function canDeleteRole(store: RoleStore, role: Role): boolean {
  return role.id !== EVERYONE_ROLE_ID && store.hasPermission(Permission.MANAGE_ROLES)
    && (!(role.isDefault || store.isAdminRole(role)) || store.currentUser?.id === store.ownerId);
}

/** The role editor's target: a server role, or Everyone, the base every member has. */
export function editableRole(store: RoleStore, roleId: string): Role | undefined {
  return roleId === EVERYONE_ROLE_ID
    ? { id: roleId, name: coreText('roles.everyone'), color: null, position: 0, permissions: store.everyonePermissions, isDefault: false }
    : store.getRole(roleId);
}

/** The requests giving roles their new order, highest first, one after the other. */
export function roleOrderRequests(orderedIds: readonly string[]): ClientMessageArgs[] {
  return orderedIds.map((roleId, index) => [MessageType.ROLE_UPDATE, { roleId, position: orderedIds.length - index }]);
}
