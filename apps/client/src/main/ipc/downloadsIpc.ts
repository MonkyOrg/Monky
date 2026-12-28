import { shell } from 'electron';
import { DOWNLOADS_IPC, type DownloadOpenResult } from '@monky/shared';
import type { DownloadManager } from '../downloadManager';
import type { IpcRegistry } from './registry';

const id = (value: unknown): string => typeof value === 'string' ? value.slice(0, 64) : '';

/**
 * The list of downloads (DOWNLOADS_IPC): the page names a download by its id;
 * where it was saved never leaves Main, so the page can open or show only what
 * the app itself saved.
 */
export function registerDownloadsIpc(registry: IpcRegistry, downloads: DownloadManager): void {
  const missing: DownloadOpenResult = { ok: false, reason: 'missing' };
  registry.handle(DOWNLOADS_IPC.list, 'main', () => downloads.items());
  registry.handle(DOWNLOADS_IPC.cancel, 'main', (_event, downloadId) => downloads.cancel(id(downloadId)));
  registry.handle(DOWNLOADS_IPC.remove, 'main', (_event, downloadId) => downloads.remove(id(downloadId)));
  registry.handle(DOWNLOADS_IPC.clear, 'main', () => downloads.clear());
  registry.handle(DOWNLOADS_IPC.open, { from: 'main', refused: missing }, async (_event, downloadId, confirmedRisky) => {
    const target = downloads.target(id(downloadId));
    if (!target) return missing;
    if (target.risky && confirmedRisky !== true) return { ok: false, reason: 'risky' };
    // An empty answer is success; otherwise it is the reason the system could not open it.
    return (await shell.openPath(target.path)) ? { ok: false, reason: 'failed' } : { ok: true };
  });
  registry.handle(DOWNLOADS_IPC.show, { from: 'main', refused: missing }, (_event, downloadId) => {
    const target = downloads.target(id(downloadId));
    if (!target) return missing;
    shell.showItemInFolder(target.path);
    return { ok: true };
  });
}
