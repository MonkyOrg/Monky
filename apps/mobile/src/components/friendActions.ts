import { Alert } from 'react-native';
import { dmFailureMessage } from '@monky/client-core';
import type { DmFailure } from '@monky/shared';
import type { MobileDmStore } from '../app/directMessages';
import { t } from '../i18n';
import { reportError, reportSuccess } from './feedback';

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

/**
 * What can be done with someone, by where the friendship stands: message a
 * friend, answer or withdraw a request, ask someone new, block or unblock.
 */
export function openPersonActions(dms: MobileDmStore, peer: string, nickname: string, openConversation: () => void): void {
  const view = dms.peer(peer);
  const confirm = (title: string, message: string, label: string, run: () => void) => Alert.alert(title, message, [
    { text: t('common.cancel'), style: 'cancel' },
    { text: label, style: 'destructive', onPress: run },
  ]);
  const block = {
    text: t('dm.block'), style: 'destructive' as const,
    onPress: () => confirm(t('dm.block'), t('dm.blockConfirm', { nickname }), t('dm.block'),
      () => void runDm(dms.block(peer, nickname), nickname, t('dm.blocked', { nickname }))),
  };
  if (view?.blocked) {
    Alert.alert(nickname, t('dm.blockedHint'), [
      { text: t('dm.unblock'), onPress: () => void runDm(dms.unblock(peer), nickname, t('dm.unblocked', { nickname })) },
      { text: t('common.cancel'), style: 'cancel' },
    ]);
    return;
  }
  switch (view?.relation ?? 'none') {
    case 'friend':
      Alert.alert(nickname, undefined, [
        { text: t('dm.message'), onPress: openConversation },
        {
          text: t('dm.removeFriend'), style: 'destructive',
          onPress: () => confirm(t('dm.removeFriend'), t('dm.removeFriendConfirm', { nickname }), t('dm.removeFriend'),
            () => void runDm(dms.removeFriend(peer), nickname)),
        },
        { text: t('common.cancel'), style: 'cancel' },
      ]);
      return;
    case 'incoming':
      Alert.alert(nickname, t('dm.incomingRequest'), [
        { text: t('dm.accept'), onPress: () => void runDm(dms.acceptFriend(peer), nickname, t('dm.accepted', { nickname })) },
        { text: t('dm.decline'), style: 'destructive', onPress: () => void runDm(dms.declineFriend(peer), nickname) },
        { text: t('common.cancel'), style: 'cancel' },
      ]);
      return;
    case 'outgoing':
      Alert.alert(nickname, t('dm.requestPending'), [
        { text: t('dm.cancelRequest'), style: 'destructive', onPress: () => void runDm(dms.cancelFriendRequest(peer), nickname) },
        { text: t('common.cancel'), style: 'cancel' },
      ]);
      return;
    default:
      Alert.alert(nickname, undefined, [
        { text: t('dm.addFriend'), onPress: () => void runDm(dms.sendFriendRequest(peer, nickname), nickname, t('dm.requestSent', { nickname })) },
        block,
        { text: t('common.cancel'), style: 'cancel' },
      ]);
  }
}
