import { MessageType } from '@monky/shared';
import { kickableMember, type MemberAdminStore, type MemberRequest } from '@monky/client-core';
import { t } from '../i18n';
import { showConfirm } from './Dialog';

/**
 * Asks before removing a member from the server and then removes them. The
 * member menu and the Members tab both go through here. Resolves whether the
 * member was removed; cancelling or aborting resolves false.
 */
export async function kickMember(
  send: MemberRequest,
  store: MemberAdminStore,
  userId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const member = kickableMember(store, userId);
  const confirmed = await showConfirm({
    title: t('userMenu.kickMember'),
    message: t('roles.confirmKickMember', { name: member.nickname }),
    confirmLabel: t('userMenu.kickMember'), variant: 'danger', focusCancel: true,
    signal,
  });
  if (!confirmed || signal?.aborted) return false;
  // The server or the member may have changed while the question was open.
  kickableMember(store, userId);
  await send(MessageType.MEMBER_KICK, { targetUserId: userId });
  return true;
}
