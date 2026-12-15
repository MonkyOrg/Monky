import { useCallback, useEffect, useRef, useState } from 'react';
import { LIMITS, type AttachmentMeta } from '@monky/shared';
import { formatBytes, maxAttachmentBytes, uploadAttachment, type UploadHandle } from '@monky/client-core';
import { reportError } from '../components/feedback';
import { t } from '../i18n';
import type { MobileSession } from './monky';

/** A file picked on the phone, before it goes to the server. */
export interface PickedFile {
  uri: string;
  name: string;
  size?: number | null;
}

export interface TrayItem {
  key: string;
  name: string;
  /** 0 to 1 while it uploads. */
  progress: number;
  meta?: AttachmentMeta;
}

let nextKey = 0;

/**
 * The files staged for the next message, as the desktop's attachment tray: each uploads as soon as it is
 * picked, the message waits for all of them, and removing one cancels its upload.
 */
export function useAttachmentTray(session: MobileSession | undefined, channelId: string) {
  const [items, setItems] = useState<TrayItem[]>([]);
  const handles = useRef(new Map<string, UploadHandle>());
  /** Files removed while uploading: whatever their upload does next is ignored. */
  const removed = useRef(new Set<string>());

  useEffect(() => () => {
    for (const [key, handle] of handles.current) {
      removed.current.add(key);
      handle.cancel();
    }
    handles.current.clear();
  }, [session, channelId]);

  const update = (key: string, change: Partial<TrayItem>) =>
    setItems(current => current.map(item => item.key === key ? { ...item, ...change } : item));

  const add = useCallback(async (files: PickedFile[]) => {
    if (!session || !files.length) return;
    const max = maxAttachmentBytes(session.stores.server);
    const room = LIMITS.MAX_ATTACHMENTS_PER_MESSAGE - items.length;
    if (files.length > room) reportError(null, t('chat.tooManyAttachments', { max: LIMITS.MAX_ATTACHMENTS_PER_MESSAGE }));
    for (const file of files.slice(0, Math.max(0, room))) {
      if (file.size && file.size > max) {
        reportError(null, t('chat.attachmentTooLarge', { name: file.name, size: formatBytes(max) }));
        continue;
      }
      const key = `file-${++nextKey}`;
      setItems(current => [...current, { key, name: file.name, progress: 0 }]);
      try {
        const body = await (await fetch(file.uri)).blob();
        await session.connected();
        const handle = uploadAttachment(session.client, channelId, { body, name: file.name }, progress => update(key, { progress }));
        handles.current.set(key, handle);
        const meta = await handle.promise;
        if (removed.current.has(key)) continue;
        update(key, { meta, progress: 1 });
      } catch (error) {
        if (removed.current.has(key)) continue;
        reportError(error, t('chat.uploadFailed'));
        setItems(current => current.filter(item => item.key !== key));
      } finally {
        handles.current.delete(key);
      }
    }
  }, [session, channelId, items.length]);

  const remove = useCallback((key: string) => {
    removed.current.add(key);
    handles.current.get(key)?.cancel();
    handles.current.delete(key);
    setItems(current => current.filter(item => item.key !== key));
  }, []);

  const clear = useCallback(() => {
    for (const [key, handle] of handles.current) {
      removed.current.add(key);
      handle.cancel();
    }
    handles.current.clear();
    setItems([]);
  }, []);

  const uploaded = items.flatMap(item => item.meta ? [item.meta] : []);
  return { items, add, remove, clear, uploaded, uploading: items.some(item => !item.meta) };
}
