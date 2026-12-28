import { chatSoundChoices } from '@monky/client-core';
import { t } from '../i18n';
import { settingsStore, type ChatSoundMode } from '../stores/settingsStore';
import type { ContextMenuItem } from './ContextMenu';
import { showErrorToast } from './CopyToast';

/**
 * Which messages of a server play a sound on this device. It is the person's
 * own choice, not the server's, so every member reaches it from the server's
 * menus (rail and header) rather than from the server settings.
 */
export function setServerNotifications(serverId: string, mode: ChatSoundMode): void {
  try {
    settingsStore.setServerChatSoundOverride(serverId, mode);
  } catch (error) {
    console.warn('[serverNotifications] Could not save server notifications', error);
    showErrorToast(t('serverRail.notificationsSaveFailed'));
  }
}

/** The choices of that sound, the current one checked. */
export function serverNotificationChoices(serverId: string): ContextMenuItem[] {
  const current = settingsStore.getServerChatSoundOverride(serverId);
  return chatSoundChoices('server').map((option) => ({
    label: option.label,
    checked: option.mode === current,
    onClick: () => setServerNotifications(serverId, option.mode),
  }));
}
