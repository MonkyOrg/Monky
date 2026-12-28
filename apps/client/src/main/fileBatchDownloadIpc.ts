import { app, dialog, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  FILE_BATCH_DOWNLOAD_IPC, fileBatchDownloadRequestSchema, uniqueFileName,
  type FileBatchDownloadFile, type FileBatchDownloadRequest, type FileBatchDownloadResult,
} from '@monky/shared';
import type { DownloadManager, DownloadTask } from './downloadManager';
import { mt } from './i18n';
import type { IpcRegistry } from './ipc/registry';
import { writeStoredZip, ZipTooLargeError } from './zipWriter';

export interface DownloadProgress {
  signal: AbortSignal;
  onProgress(receivedBytes: number, totalBytes: number | null): void;
}

/** Writes one requested file to `destination`: an HTTP download, or a DM attachment copied out. */
type Download = (file: FileBatchDownloadFile, destination: string, progress: DownloadProgress) => Promise<void>;

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : 'Unknown error';

/**
 * Downloads each file in turn, reporting the bytes of all of them together to
 * `task`. Stops at the first failure unless `keepGoing` says to skip it.
 */
async function downloadEach(
  task: DownloadTask, files: readonly { file: FileBatchDownloadFile; destination: string }[], download: Download,
  keepGoing: (error: unknown) => boolean,
): Promise<number> {
  let done = 0;
  let base = 0;
  for (const { file, destination } of files) {
    task.signal.throwIfAborted();
    let received = 0;
    try {
      await download(file, destination, {
        signal: task.signal,
        onProgress: (bytes) => {
          received = bytes;
          task.progress(base + received, null);
        },
      });
      done++;
      task.fileDone();
    } catch (error) {
      if (task.signal.aborted || !keepGoing(error)) throw error;
    }
    base += received;
  }
  return done;
}

async function saveIntoFolder(
  mainWindow: BrowserWindow, request: FileBatchDownloadRequest,
  sanitizeFileName: (name: string) => string, download: Download, downloads: DownloadManager,
): Promise<FileBatchDownloadResult> {
  const choice = await dialog.showOpenDialog(mainWindow, {
    title: mt('fileBatch.chooseFolder'),
    buttonLabel: mt('fileBatch.saveFolder'),
    defaultPath: app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory'],
  });
  const folder = choice.filePaths[0];
  if (choice.canceled || !folder) return { status: 'cancelled' };
  const used = new Set<string>();
  const files = request.files.map((file) => {
    const name = uniqueFileName(sanitizeFileName(file.fileName),
      (candidate) => used.has(candidate.toLowerCase()) || fs.existsSync(path.join(folder, candidate)));
    used.add(name.toLowerCase());
    return { file, destination: path.join(folder, name) };
  });
  const task = downloads.start({ name: path.basename(folder) || folder, kind: 'folder', fileCount: files.length, path: folder });
  let firstError: string | null = null;
  try {
    // One failed file must not cost the ones that still download.
    const saved = await downloadEach(task, files, download, (error) => {
      firstError ??= errorMessage(error);
      return true;
    });
    if (firstError === null) {
      task.complete();
      return { status: 'saved', saved };
    }
    task.fail(new Error(firstError));
    return { status: 'failed', saved, error: firstError };
  } catch (error) {
    task.fail(error);
    if (task.signal.aborted) return { status: 'cancelled' };
    return { status: 'failed', saved: 0, error: errorMessage(error) };
  }
}

async function saveAsZip(
  mainWindow: BrowserWindow, request: FileBatchDownloadRequest,
  sanitizeFileName: (name: string) => string, download: Download, downloads: DownloadManager,
): Promise<FileBatchDownloadResult> {
  const archiveName = sanitizeFileName(request.archiveName).replace(/\.zip$/i, '');
  const choice = await dialog.showSaveDialog(mainWindow, {
    title: mt('fileBatch.saveZip'),
    defaultPath: path.join(app.getPath('downloads'), `${archiveName}.zip`),
    filters: [{ name: mt('fileBatch.zipFilter'), extensions: ['zip'] }],
  });
  if (choice.canceled || !choice.filePath) return { status: 'cancelled' };
  const destination = /\.zip$/i.test(choice.filePath) ? choice.filePath : `${choice.filePath}.zip`;
  const task = downloads.start({ name: path.basename(destination), kind: 'zip', fileCount: request.files.length, path: destination });
  const staging = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'monky-files-'));
  try {
    const used = new Set<string>();
    const entries = request.files.map((file, index) => {
      const name = uniqueFileName(sanitizeFileName(file.fileName), (candidate) => used.has(candidate.toLowerCase()));
      used.add(name.toLowerCase());
      return { file, name, destination: path.join(staging, String(index)) };
    });
    await downloadEach(task, entries, download, () => false);
    task.signal.throwIfAborted();
    await writeStoredZip(entries.map(({ name, destination: filePath }) => ({ name, filePath })), destination);
    task.complete();
    return { status: 'saved', saved: entries.length };
  } catch (error) {
    task.fail(error);
    if (task.signal.aborted) return { status: 'cancelled' };
    // A ZIP missing some of the files would look complete; nothing is kept.
    return { status: 'failed', saved: 0, error: error instanceof ZipTooLargeError ? mt('fileBatch.zipTooLarge') : errorMessage(error) };
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function registerFileBatchDownloadIpc(
  registry: IpcRegistry,
  mainWindow: BrowserWindow,
  sanitizeFileName: (name: string) => string,
  download: Download,
  downloads: DownloadManager,
): void {
  const refused = { status: 'failed', saved: 0, error: 'Unavailable sender' } as const;
  registry.handle(FILE_BATCH_DOWNLOAD_IPC, { from: 'main', refused }, async (_event, input): Promise<FileBatchDownloadResult> => {
    const parsed = fileBatchDownloadRequestSchema.safeParse(input);
    if (!parsed.success) return { status: 'failed', saved: 0, error: 'Invalid download request' };
    try {
      return parsed.data.mode === 'zip'
        ? await saveAsZip(mainWindow, parsed.data, sanitizeFileName, download, downloads)
        : await saveIntoFolder(mainWindow, parsed.data, sanitizeFileName, download, downloads);
    } catch (error) {
      return { status: 'failed', saved: 0, error: errorMessage(error) };
    }
  });
}
