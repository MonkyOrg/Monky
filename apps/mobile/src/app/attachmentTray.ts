import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { LIMITS } from '@monky/shared';
import { formatBytes, maxAttachmentBytes, uploadAttachment } from '@monky/client-core';
import { reportError } from '../components/feedback';
import { t } from '../i18n';
import type { MobileSession } from './monky';
import type { PickedFile, StartUpload, TrayFiles } from './trayFiles';

/**
 * The files staged for the next message, as the desktop's attachment tray: each uploads as soon as it is
 * picked, the message waits for all of them, and removing one cancels its upload. `files` belongs to the
 * channel, not to the screen.
 */
export function useAttachmentTray(session: MobileSession, channelId: string, files: TrayFiles) {
  const items = useSyncExternalStore(files.subscribe, () => files.items);

  const actions = useMemo(() => {
    const start: StartUpload = async (file, progress) => {
      const body = await (await fetch(file.uri)).blob();
      await session.connected();
      return uploadAttachment(session.client, channelId, { body, name: file.name }, progress);
    };
    const failed = (error: unknown) => reportError(error, t('chat.uploadFailed'));
    return {
      renew: () => files.renew(start, failed),
      add: async (picked: PickedFile[]) => {
        const max = maxAttachmentBytes(session.stores.server);
        const room = Math.max(0, LIMITS.MAX_ATTACHMENTS_PER_MESSAGE - files.items.length);
        if (picked.length > room) reportError(null, t('chat.tooManyAttachments', { max: LIMITS.MAX_ATTACHMENTS_PER_MESSAGE }));
        const accepted = picked.slice(0, room).filter(file => {
          if (!file.size || file.size <= max) return true;
          reportError(null, t('chat.attachmentTooLarge', { name: file.name, size: formatBytes(max) }));
          return false;
        });
        if (accepted.length) await files.add(accepted, start, failed);
      },
      remove: (key: string) => files.remove(key),
      clear: () => files.clear(),
    };
  }, [session, channelId, files]);

  useEffect(() => { void actions.renew(); }, [actions]);

  const uploaded = items.flatMap(item => item.meta ? [item.meta] : []);
  return { items, add: actions.add, remove: actions.remove, clear: actions.clear, uploaded, uploading: items.some(item => !item.meta) };
}
