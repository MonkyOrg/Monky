import { Permission, type ChatMessage } from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';

/**
 * Whether this member may delete `message`: its author, or whoever manages the
 * server. The server applies the same rule; the apps use it to offer the action.
 */
export function canDeleteMessage(message: ChatMessage, server: Pick<ServerStore, 'currentUser' | 'hasPermission'>): boolean {
  if (message.isSystem || message.isEphemeral || message.deletedAt) return false;
  return (!!server.currentUser && message.userId === server.currentUser.id) || server.hasPermission(Permission.MANAGE_SERVER);
}
