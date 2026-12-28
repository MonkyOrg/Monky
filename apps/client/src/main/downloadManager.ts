import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import {
  DownloadList, downloadItemSchema, isRiskyDownload,
  type DownloadItem, type DownloadKind, type DownloadRecord, type DownloadTask,
} from '@monky/shared';
import { writeFileAtomicSync } from './atomicFile';

export type { DownloadTask } from '@monky/shared';

const historySchema = z.object({ version: z.literal(1), downloads: z.array(z.unknown()) });
const storedSchema = downloadItemSchema.extend({ place: z.string().min(1).max(4096) });

export interface DownloadManagerOptions {
  /** The JSON file the list is kept in, under the app's data. */
  file: string;
  notify(items: DownloadItem[]): void;
}

/**
 * The downloads of the desktop app, kept across restarts in `file`. Where each
 * one was saved stays in Main: the page names a download by its id to open or
 * show it, never by a path, so it reaches only what the app itself saved.
 */
export class DownloadManager {
  private readonly list: DownloadList<string>;

  constructor(private readonly options: DownloadManagerOptions) {
    this.list = new DownloadList<string>({
      restored: this.load(),
      newId: randomUUID,
      changed: (settled) => {
        if (settled) this.persist();
        options.notify(this.items());
      },
    });
  }

  /** The list, newest first, each saved file checked to still be there. */
  items(): DownloadItem[] {
    return this.list.entries.map(({ place, ...item }) => ({
      ...item,
      available: item.state !== 'downloading' && fs.existsSync(place),
      risky: item.kind === 'file' && isRiskyDownload(item.name),
    }));
  }

  /** Starts a download into `path` (a file, or the folder of a batch). */
  start(input: { name: string; kind: DownloadKind; fileCount: number; path: string }): DownloadTask {
    return this.list.start({ name: input.name, kind: input.kind, fileCount: input.fileCount, place: input.path });
  }

  /** A file saved at once, such as a direct message's attachment already on this computer. */
  record(input: { name: string; path: string; bytes: number }): void {
    this.list.record({ name: input.name, place: input.path, bytes: input.bytes });
  }

  cancel(id: string): boolean {
    return this.list.cancel(id);
  }

  remove(id: string): void {
    this.list.remove(id);
  }

  clear(): void {
    this.list.clear();
  }

  /** Where a finished download was saved, while it is still there; null otherwise. */
  target(id: string): { path: string; kind: DownloadKind; risky: boolean } | null {
    const record = this.list.find(id);
    if (!record || record.state === 'downloading' || !fs.existsSync(record.place)) return null;
    return { path: record.place, kind: record.kind, risky: record.kind === 'file' && isRiskyDownload(record.name) };
  }

  dispose(): void {
    this.list.dispose();
  }

  private load(): DownloadRecord<string>[] {
    try {
      const history = historySchema.parse(JSON.parse(fs.readFileSync(this.options.file, 'utf8')));
      return history.downloads.flatMap((entry) => {
        const record = storedSchema.safeParse(entry);
        return record.success ? [record.data] : [];
      });
    } catch {
      // No list yet, or one this version cannot read: it starts empty, without failing the app.
      return [];
    }
  }

  private persist(): void {
    try {
      writeFileAtomicSync(this.options.file, JSON.stringify({ version: 1, downloads: this.list.entries }));
    } catch (error) {
      console.warn('[Downloads] Could not save the list of downloads:', error);
    }
  }
}
