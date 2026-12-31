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

/** The app's icon of each choice, where the choices are a page of their own. */
export const NOTIFICATION_ICONS: Record<ChatSoundMode, string> = {
  inherit: 'settings_backup_restore', all: 'notifications_active', mentions: 'alternate_email', none: 'notifications_off',
};

/** The choices of that sound, the current one checked. */
export function serverNotificationChoices(serverId: string): Array<ContextMenuItem & { mode: ChatSoundMode }> {
  const current = settingsStore.getServerChatSoundOverride(serverId);
  return chatSoundChoices('server').map((option) => ({
    mode: option.mode,
    label: option.label,
    checked: option.mode === current,
    onClick: () => setServerNotifications(serverId, option.mode),
  }));
}
