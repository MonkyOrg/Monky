import { dmFailureMessage } from '@monky/client-core';
import type { DmFailure } from '@monky/shared';
import type { MobileDmStore } from '../app/directMessages';
import { t } from '../i18n';
import { confirmDialog } from './Dialog';
import { reportError, reportSuccess } from './feedback';
import type { IconName } from './ui';

/** How a person is named in DMs: the nickname they last showed, or the end of their key. */
export function peerName(dms: MobileDmStore, peer: string): string {
  return dms.peer(peer)?.nickname || `…${peer.slice(-8)}`;
}

/** Runs one DM action; a refusal becomes a toast in the app language. True when it went through. */
export async function runDm(task: Promise<DmFailure | null>, nickname: string, success?: string): Promise<boolean> {
  const failure = await task;
  if (failure) {
    reportError(null, dmFailureMessage(failure, nickname));
    return false;
  }
  if (success) reportSuccess(success);
  return true;
}

/** One thing that can be done with a person, shown as a row in their card or in the menu of their row. */
export interface PersonAction {
  key: string;
  label: string;
  icon: IconName;
  destructive?: boolean;
  run: () => void;
}

/**
 * What can be done with someone, by where the friendship stands: message a friend, answer or
 * withdraw a request, ask someone new, block or unblock. The order and words are the web menu's.
 */
export function personActions(dms: MobileDmStore, peer: string, nickname: string, openConversation: () => void): { hint?: string; actions: PersonAction[] } {
  const view = dms.peer(peer);
  if (view?.blocked) {
    return {
      hint: t('dm.blockedHint'),
      actions: [{ key: 'unblock', label: t('home.unblockUser'), icon: 'lock-open', run: () => void runDm(dms.unblock(peer), nickname, t('dm.unblocked', { nickname })) }],
    };
  }
  const block: PersonAction = {
    key: 'block', label: t('home.blockUser'), icon: 'block', destructive: true,
    run: () => void confirmDialog({
      title: t('home.blockConfirmTitle', { nickname }), message: t('home.blockConfirm'), confirm: t('home.blockUser'), destructive: true,
    }).then(agreed => agreed && runDm(dms.block(peer, nickname), nickname, t('dm.blocked', { nickname }))),
  };
  switch (view?.relation ?? 'none') {
    case 'friend':
      return {
        actions: [
          { key: 'message', label: t('dm.sendMessage'), icon: 'chat', run: openConversation },
          {
            key: 'remove', label: t('home.removeFriend'), icon: 'person-remove', destructive: true,
            run: () => void confirmDialog({
              title: t('home.removeFriendConfirmTitle', { nickname }), message: t('home.removeFriendConfirm'), confirm: t('home.removeFriend'), destructive: true,
            }).then(agreed => agreed && runDm(dms.removeFriend(peer), nickname)),
          },
          block,
        ],
      };
    case 'incoming':
      return {
        hint: t('dm.incomingRequest'),
        actions: [
          { key: 'accept', label: t('home.acceptRequest'), icon: 'person-add', run: () => void runDm(dms.acceptFriend(peer), nickname, t('dm.accepted', { nickname })) },
          { key: 'decline', label: t('home.declineRequest'), icon: 'person-remove', run: () => void runDm(dms.declineFriend(peer), nickname) },
          block,
        ],
      };
    case 'outgoing':
      return {
        hint: t('dm.requestPending'),
        actions: [{ key: 'cancel', label: t('home.cancelRequest'), icon: 'close', run: () => void runDm(dms.cancelFriendRequest(peer), nickname) }, block],
      };
    default:
      return {
        actions: [
          { key: 'add', label: t('dm.addFriend'), icon: 'person-add', run: () => void runDm(dms.sendFriendRequest(peer, nickname), nickname, t('home.friendRequestSent', { nickname })) },
          block,
        ],
      };
  }
}
