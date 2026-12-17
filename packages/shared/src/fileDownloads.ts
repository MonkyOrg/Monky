import { z } from 'zod';
import type { IpcEvents, IpcInvokeChannels } from './ipc.js';

/** Several attachments saved at once: each into a chosen folder, or together in one ZIP. */
export const FILE_BATCH_DOWNLOAD_IPC = 'app:download-files' satisfies keyof IpcInvokeChannels;
export const FILE_BATCH_DOWNLOAD_MAX_FILES = 200;

export const fileBatchDownloadModeSchema = z.enum(['folder', 'zip']);
export type FileBatchDownloadMode = z.infer<typeof fileBatchDownloadModeSchema>;

const fileNameSchema = z.string().min(1).max(255);

/** A server attachment by URL, or a DM attachment kept by the main process. */
export const fileBatchDownloadFileSchema = z.union([
  z.object({
    url: z.string().max(4096).refine((value) => {
      try {
        return ['http:', 'https:'].includes(new URL(value).protocol);
      } catch {
        return false;
      }
    }),
    fileName: fileNameSchema,
  }).strict(),
  z.object({
    dm: z.object({
      peer: z.string().min(1).max(256),
      messageId: z.string().min(1).max(128),
      fileId: z.string().min(1).max(128),
    }).strict(),
    fileName: fileNameSchema,
  }).strict(),
]);
export type FileBatchDownloadFile = z.infer<typeof fileBatchDownloadFileSchema>;

export const fileBatchDownloadRequestSchema = z.object({
  mode: fileBatchDownloadModeSchema,
  /** Suggested ZIP name, without the extension. */
  archiveName: z.string().trim().min(1).max(128),
  files: z.array(fileBatchDownloadFileSchema).min(1).max(FILE_BATCH_DOWNLOAD_MAX_FILES),
});
export type FileBatchDownloadRequest = z.infer<typeof fileBatchDownloadRequestSchema>;

export type FileBatchDownloadResult =
  | { status: 'saved'; saved: number }
  | { status: 'cancelled' }
  /** `saved` counts what still reached the disk: a folder keeps the files that finished, a ZIP keeps none. */
  | { status: 'failed'; saved: number; error: string };

/** A name any system can save: the last path segment, without characters Windows refuses. */
export function sanitizeDownloadFileName(fileName: string): string {
  const baseName = (fileName || '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'download';
  const sanitized = baseName.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
  return sanitized || 'download';
}

/** `foto.png`, `foto (2).png`, ...: never overwrites a file nor repeats a name inside the batch. */
export function uniqueFileName(name: string, isTaken: (candidate: string) => boolean): string {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot) : '';
  const base = extension ? name.slice(0, -extension.length) : name;
  let candidate = name;
  for (let copy = 2; isTaken(candidate); copy++) candidate = `${base} (${copy})${extension}`;
  return candidate;
}

/** How many finished downloads the list keeps; the oldest go first. */
export const DOWNLOAD_HISTORY_LIMIT = 50;

export const DOWNLOADS_IPC = {
  list: 'downloads:list',
  cancel: 'downloads:cancel',
  open: 'downloads:open',
  show: 'downloads:show',
  remove: 'downloads:remove',
  clear: 'downloads:clear',
} as const satisfies Record<string, keyof IpcInvokeChannels>;
export const DOWNLOADS_CHANGED = 'downloads:changed' satisfies keyof IpcEvents;

/**
 * Where a download is: still coming, saved, stopped by an error, cancelled by
 * the person, or cut short when the app closed during it.
 */
export const DOWNLOAD_STATES = ['downloading', 'completed', 'failed', 'cancelled', 'interrupted'] as const;
export type DownloadState = typeof DOWNLOAD_STATES[number];

/** One file, several files in one ZIP, or several files into a folder. */
export const DOWNLOAD_KINDS = ['file', 'zip', 'folder'] as const;
export type DownloadKind = typeof DOWNLOAD_KINDS[number];

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** A download as the list shows it; where it was saved stays with whoever saved it. */
export const downloadItemSchema = z.object({
  id: z.string().min(1).max(64),
  /** The file's name, the ZIP's, or the folder's for several files. */
  name: z.string().min(1).max(255),
  kind: z.enum(DOWNLOAD_KINDS),
  fileCount: counter.min(1),
  /** Files of a batch already saved. */
  filesDone: counter,
  state: z.enum(DOWNLOAD_STATES),
  receivedBytes: counter,
  /** Null while the size is not known. */
  totalBytes: counter.nullable(),
  startedAt: counter,
  finishedAt: counter.nullable(),
  /** Why it failed, as the system said it. */
  error: z.string().max(500).nullable(),
});
export type DownloadItem = z.infer<typeof downloadItemSchema> & {
  /** What was saved is still where it was saved, so it can be opened or shown. */
  available: boolean;
  /** Opening it may run a program: the app asks first. */
  risky: boolean;
};

export type DownloadOpenResult = { ok: true } | { ok: false; reason: 'missing' | 'risky' | 'failed' };

/** Files that run a program, a script or a shortcut when opened: never opened without asking. */
const RISKY_EXTENSIONS = new Set([
  'exe', 'msi', 'msix', 'appx', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse',
  'wsf', 'wsh', 'hta', 'jar', 'lnk', 'url', 'reg', 'inf', 'msc', 'dll', 'sys', 'app', 'command', 'pkg', 'dmg',
  'sh', 'bash', 'zsh', 'run', 'bin', 'appimage', 'deb', 'rpm', 'desktop', 'iso', 'img', 'vhd', 'vhdx',
]);

export function isRiskyDownload(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot >= 0 && RISKY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase().trim());
}
