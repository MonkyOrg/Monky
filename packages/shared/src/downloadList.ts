import {
  DOWNLOAD_HISTORY_LIMIT, downloadItemSchema,
  type DownloadKind,
} from './fileDownloads.js';
import type { z } from 'zod';

/** A download as the list keeps it, with where it went (`P`: a path on the desktop, nothing in a browser). */
export type DownloadRecord<P> = z.infer<typeof downloadItemSchema> & { place: P };

/** One running download, as whoever saves it reports on it. */
export interface DownloadTask {
  readonly id: string;
  /** Aborted when the person cancels it. */
  readonly signal: AbortSignal;
  /** Bytes received so far, of `totalBytes` when known. */
  progress(receivedBytes: number, totalBytes: number | null): void;
  /** One more file of a batch is saved. */
  fileDone(): void;
  complete(): void;
  /** Ends it as failed, or as cancelled when it was. */
  fail(error: unknown): void;
}

export interface DownloadListOptions<P> {
  /** What was kept from before; a download that was running then is marked interrupted. */
  restored?: readonly DownloadRecord<P>[];
  /**
   * The list changed: at once when a download started, ended or was removed
   * (`settled`, worth keeping), at most every PROGRESS_INTERVAL_MS for progress.
   */
  changed(settled: boolean): void;
  newId(): string;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** Progress is told at most this often; a change of state goes at once. */
export const DOWNLOAD_PROGRESS_INTERVAL_MS = 150;

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return (text || 'Unknown error').slice(0, 500);
}

/**
 * The downloads of the app, newest first: one rule for the desktop, which
 * keeps them in a file, and the web, which keeps them in the browser. A
 * download moves from `downloading` to completed, failed or cancelled once;
 * only the last DOWNLOAD_HISTORY_LIMIT finished ones are kept.
 */
export class DownloadList<P> {
  private records: DownloadRecord<P>[];
  private readonly running = new Map<string, AbortController>();
  private timer: unknown = null;
  private readonly now: () => number;
  private readonly setTimer: NonNullable<DownloadListOptions<P>['setTimer']>;
  private readonly clearTimer: NonNullable<DownloadListOptions<P>['clearTimer']>;

  constructor(private readonly options: DownloadListOptions<P>) {
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    this.records = (options.restored ?? []).flatMap((record) => {
      const { place, ...item } = record;
      if (!downloadItemSchema.safeParse(item).success) return [];
      // The app closed during it; what it had saved went with the temporary copy.
      return [record.state === 'downloading' ? { ...record, state: 'interrupted' as const, finishedAt: record.startedAt } : record];
    }).slice(0, DOWNLOAD_HISTORY_LIMIT);
  }

  get entries(): readonly DownloadRecord<P>[] {
    return this.records;
  }

  find(id: string): DownloadRecord<P> | undefined {
    return this.records.find((record) => record.id === id);
  }

  /** Starts a download into `place` (a file, or the folder of a batch) and returns its handle. */
  start(input: { name: string; kind: DownloadKind; fileCount: number; place: P; totalBytes?: number | null }): DownloadTask {
    const id = this.options.newId();
    const controller = new AbortController();
    this.running.set(id, controller);
    this.records.unshift({
      id, name: input.name.slice(0, 255) || 'download', kind: input.kind, fileCount: Math.max(1, Math.floor(input.fileCount)),
      filesDone: 0, state: 'downloading', receivedBytes: 0, totalBytes: input.totalBytes ?? null, startedAt: this.now(),
      finishedAt: null, error: null, place: input.place,
    });
    this.trim();
    this.notify(true);
    const update = (change: (record: DownloadRecord<P>) => void, settled: boolean): void => {
      const record = this.find(id);
      if (!record || record.state !== 'downloading') return;
      change(record);
      this.notify(settled);
    };
    const finish = (change: (record: DownloadRecord<P>) => void): void => {
      this.running.delete(id);
      update((record) => {
        change(record);
        record.finishedAt = this.now();
      }, true);
    };
    return {
      id,
      signal: controller.signal,
      progress: (receivedBytes, totalBytes) => update((record) => {
        record.receivedBytes = Math.max(0, Math.floor(receivedBytes));
        if (totalBytes !== null) record.totalBytes = Math.max(record.receivedBytes, Math.floor(totalBytes));
      }, false),
      fileDone: () => update((record) => { record.filesDone = Math.min(record.fileCount, record.filesDone + 1); }, false),
      complete: () => finish((record) => {
        record.state = 'completed';
        record.filesDone = record.fileCount;
        if (record.totalBytes === null || record.totalBytes < record.receivedBytes) record.totalBytes = record.receivedBytes;
        else record.receivedBytes = record.totalBytes;
      }),
      fail: (error) => finish((record) => {
        if (controller.signal.aborted) record.state = 'cancelled';
        else {
          record.state = 'failed';
          record.error = message(error);
        }
      }),
    };
  }

  /** A file saved at once, such as a direct message's attachment already on this device. */
  record(input: { name: string; place: P; bytes: number }): void {
    const now = this.now();
    this.records.unshift({
      id: this.options.newId(), name: input.name.slice(0, 255) || 'download', kind: 'file', fileCount: 1, filesDone: 1,
      state: 'completed', receivedBytes: input.bytes, totalBytes: input.bytes, startedAt: now, finishedAt: now, error: null,
      place: input.place,
    });
    this.trim();
    this.notify(true);
  }

  cancel(id: string): boolean {
    const controller = this.running.get(id);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  /** Forgets one finished download; a running one is only cancelled, and stays listed as such. */
  remove(id: string): void {
    if (this.cancel(id)) return;
    const before = this.records.length;
    this.records = this.records.filter((record) => record.id !== id);
    if (this.records.length !== before) this.notify(true);
  }

  /** Forgets every finished download; the ones still running stay. */
  clear(): void {
    const before = this.records.length;
    this.records = this.records.filter((record) => record.state === 'downloading');
    if (this.records.length !== before) this.notify(true);
  }

  /** Cancels whatever is running and stops telling: whoever showed the list is gone. */
  dispose(): void {
    for (const controller of this.running.values()) controller.abort();
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** Keeps the newest; the oldest finished ones go first. */
  private trim(): void {
    for (let index = this.records.length - 1; index >= 0 && this.records.length > DOWNLOAD_HISTORY_LIMIT; index--) {
      if (this.records[index].state !== 'downloading') this.records.splice(index, 1);
    }
  }

  private notify(settled: boolean): void {
    if (settled) {
      if (this.timer !== null) this.clearTimer(this.timer);
      this.timer = null;
      this.options.changed(true);
      return;
    }
    this.timer ??= this.setTimer(() => {
      this.timer = null;
      this.options.changed(false);
    }, DOWNLOAD_PROGRESS_INTERVAL_MS);
  }
}
