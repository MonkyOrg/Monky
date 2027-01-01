import {
  SERVER_FILES_FAILURE_KEYS, ServerFilesError, ServerFilesSource, formatBytes, isAbortError, type CoreTextKey,
} from '@monky/client-core';
import type { ServerFile } from '@monky/shared';
import { confirmDialog } from '../components/Dialog';
import { reportError, reportSuccess } from '../components/feedback';
import { t } from '../i18n';
import type { MobileSession } from './monky';

type RemovableFile = Pick<ServerFile, 'id' | 'originalName' | 'sizeBytes'>;
type CountedKey = 'summary' | 'selected' | 'confirmTitle' | 'confirmMessage' | 'deleted';

export function serverFilesCount(key: CountedKey, count: number, params: Record<string, string> = {}): string {
  return t(`serverFiles.${key}.${count === 1 ? 'one' : 'other'}`, { count, ...params });
}

export const totalSize = (files: readonly RemovableFile[]) => files.reduce((sum, file) => sum + file.sizeBytes, 0);

export function reportServerFilesError(error: unknown, fallback: Extract<CoreTextKey, 'serverFiles.loadFailed' | 'serverFiles.deleteFailed'>): void {
  if (isAbortError(error)) return;
  if (error instanceof ServerFilesError) reportError(null, t(SERVER_FILES_FAILURE_KEYS[error.reason]));
  else reportError(error, t(fallback, { error: error instanceof Error ? error.message : t('serverFiles.invalidResponse') }));
}

export function confirmServerFilesRemoval(files: readonly RemovableFile[]): Promise<boolean> {
  return confirmDialog({
    title: serverFilesCount('confirmTitle', files.length),
    message: serverFilesCount('confirmMessage', files.length, { name: files[0]?.originalName ?? '', size: formatBytes(totalSize(files)) }),
    confirm: t('serverFiles.delete'), destructive: true,
  });
}

/** Deletes files the server keeps and says what was freed; null when nothing could be deleted. */
export async function removeServerFiles(
  session: MobileSession, files: readonly RemovableFile[], isActive: () => boolean,
): Promise<{ removed: ReadonlySet<string>; freed: number } | null> {
  const source = new ServerFilesSource(session.client, session.stores.server, isActive);
  try {
    const result = await source.remove(files.map(file => file.id));
    const removed = new Set(result.removed);
    const freed = totalSize(files.filter(file => removed.has(file.id)));
    session.stores.server.setAttachmentStorage(result.storage);
    reportSuccess(removed.size ? serverFilesCount('deleted', removed.size, { size: formatBytes(freed) }) : t('serverFiles.nothingDeleted'));
    return { removed, freed };
  } catch (error) {
    reportServerFilesError(error, 'serverFiles.deleteFailed');
    return null;
  } finally {
    source.dispose();
  }
}
