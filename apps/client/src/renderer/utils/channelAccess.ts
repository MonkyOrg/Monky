import { moveBlock } from '@monky/client-core';
import { serverStore } from '../stores/serverStore';
import { showAlert } from '../views/Dialog';
import { t } from '../i18n';

/** A voice room the member may not enter, explained before anything is asked of the server. */
export function showVoicePermissionDenied(): void {
  void showAlert({
    title: t('main.voicePermissionDeniedTitle'),
    message: t('main.voicePermissionDeniedMessage'),
    variant: 'warning',
  });
}

/**
 * Warns whoever is moving someone and reports whether the move must be dropped
 * (#390). Without this the request just fails server-side and nothing happens
 * on screen, which reads as a broken drag rather than a denied one.
 */
export function warnIfMoveBlocked(userId: string, nickname: string, channelId: string): boolean {
  const blocked = moveBlock(serverStore, userId, channelId);
  if (!blocked) return false;
  // Only members the server finds idle go to the AFK room; nobody is brought there by hand.
  if (blocked.kind === 'afk') {
    void showAlert({ title: t('afk.moveBlockedTitle'), message: t('afk.moveBlocked'), variant: 'warning' });
    return true;
  }
  void showAlert({
    title: t('main.moveBlockedTitle'),
    message: t('main.moveBlockedMessage', { user: nickname, channel: blocked.channel.name }),
    variant: 'warning',
  });
  return true;
}
