import { canBanIdentity, canManageIdentityBans } from '@monky/client-core';
import type { ServerStore } from '../stores/serverStore';
import { appEvents } from '../core/EventBus';
import type { SessionBinding } from '../core/sessionBinding';
import type { ModalShell } from './modalShell';

export function bindIdentityBanAccess(shell: ModalShell, binding: SessionBinding, store: ServerStore, userId?: string): () => boolean {
  const current = () => {
    if (!binding.failure() && (userId ? canBanIdentity(store, userId) : canManageIdentityBans(store))) return true;
    shell.close('owner', true);
    return false;
  };
  for (const event of ['session.changed', 'network.status', 'server.updated', 'server.roles_updated', 'server.members_updated'] as const) {
    shell.signal.addEventListener('abort', appEvents.on(event, () => { current(); }), { once: true });
  }
  return current;
}

export { canBanIdentity, canManageIdentityBans };
