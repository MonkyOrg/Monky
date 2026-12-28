import { Alert } from 'react-native';
import { dmFailureMessage } from '@monky/client-core';
import type { DmFailure } from '@monky/shared';
import type { MobileDmStore } from '../app/directMessages';
import { t } from '../i18n';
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

/** One thing that can be done with a person, shown as a row in their card or a button in an alert. */
export interface PersonAction {
  key: string;
  label: string;
  icon: IconName;
  destructive?: boolean;
  run: () => void;
}

/**
 * What can be done with someone, by where the friendship stands: message a
 * friend, answer or withdraw a request, ask someone new, block or unblock.
 */
export function personActions(dms: MobileDmStore, peer: string, nickname: string, openConversation: () => void): { hint?: string; actions: PersonAction[] } {
  const view = dms.peer(peer);
  const confirm = (title: string, message: string, label: string, run: () => void) => Alert.alert(title, message, [
    { text: t('common.cancel'), style: 'cancel' },
    { text: label, style: 'destructive', onPress: run },
  ]);
  const block: PersonAction = {
    key: 'block', label: t('dm.block'), icon: 'block', destructive: true,
    run: () => confirm(t('dm.block'), t('dm.blockConfirm', { nickname }), t('dm.block'),
      () => void runDm(dms.block(peer, nickname), nickname, t('dm.blocked', { nickname }))),
  };
  if (view?.blocked) {
    return {
      hint: t('dm.blockedHint'),
      actions: [{ key: 'unblock', label: t('dm.unblock'), icon: 'lock-open', run: () => void runDm(dms.unblock(peer), nickname, t('dm.unblocked', { nickname })) }],
    };
  }
  switch (view?.relation ?? 'none') {
    case 'friend':
      return {
        actions: [
          { key: 'message', label: t('dm.message'), icon: 'chat-bubble-outline', run: openConversation },
          {
            key: 'remove', label: t('dm.removeFriend'), icon: 'person-remove', destructive: true,
            run: () => confirm(t('dm.removeFriend'), t('dm.removeFriendConfirm', { nickname }), t('dm.removeFriend'),
              () => void runDm(dms.removeFriend(peer), nickname)),
          },
        ],
      };
    case 'incoming':
      return {
        hint: t('dm.incomingRequest'),
        actions: [
          { key: 'accept', label: t('dm.accept'), icon: 'person-add', run: () => void runDm(dms.acceptFriend(peer), nickname, t('dm.accepted', { nickname })) },
          { key: 'decline', label: t('dm.decline'), icon: 'close', destructive: true, run: () => void runDm(dms.declineFriend(peer), nickname) },
        ],
      };
    case 'outgoing':
      return {
        hint: t('dm.requestPending'),
        actions: [{ key: 'cancel', label: t('dm.cancelRequest'), icon: 'cancel', destructive: true, run: () => void runDm(dms.cancelFriendRequest(peer), nickname) }],
      };
    default:
      return {
        actions: [
          { key: 'add', label: t('dm.addFriend'), icon: 'person-add', run: () => void runDm(dms.sendFriendRequest(peer, nickname), nickname, t('dm.requestSent', { nickname })) },
          block,
        ],
      };
  }
}

/** The same actions as a native alert, for lists without a card of their own. */
export function openPersonActions(dms: MobileDmStore, peer: string, nickname: string, openConversation: () => void): void {
  const { hint, actions } = personActions(dms, peer, nickname, openConversation);
  Alert.alert(nickname, hint, [
    ...actions.map(action => ({ text: action.label, style: action.destructive ? 'destructive' as const : 'default' as const, onPress: action.run })),
    { text: t('common.cancel'), style: 'cancel' },
  ]);
}
