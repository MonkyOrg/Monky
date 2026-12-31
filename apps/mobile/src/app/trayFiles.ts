import { LIMITS, type AttachmentMeta, type MessageConcealRequest } from '@monky/shared';
import type { UnsentFiles, UploadHandle } from '@monky/client-core';

/** A file picked on the phone, before it goes to the server. */
export interface PickedFile {
  uri: string;
  name: string;
  size?: number | null;
}

export interface TrayItem {
  key: string;
  name: string;
  file: PickedFile;
  /** 0 to 1 while it uploads. */
  progress: number;
  meta?: AttachmentMeta;
  /** When the server finished storing it. */
  storedAt?: number;
}

/** Sends one file to the server. */
export type StartUpload = (file: PickedFile, progress: (fraction: number) => void) => Promise<UploadHandle>;

/** The server lets go of a file no message used after a while: past this, coming back sends it again. */
const RENEW_AFTER_MS = LIMITS.ATTACHMENT_PENDING_TTL_MS / 2;

let nextKey = 0;

/** Something a screen draws that lives on without it. */
class Kept {
  private readonly listeners = new Set<() => void>();

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  protected changed(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/**
 * The files of one unsent message, as the desktop's: they outlive the screen, so leaving the channel and
 * coming back finds them there, and uploads go on meanwhile.
 */
export class TrayFiles extends Kept implements UnsentFiles {
  /** A new list on every change. */
  public items: readonly TrayItem[] = [];
  private readonly handles = new Map<string, UploadHandle>();

  /** Stages every file at once and uploads them one after the other. */
  public async add(files: readonly PickedFile[], start: StartUpload, failed: (error: unknown) => void): Promise<void> {
    const added = files.map((file): TrayItem => ({ key: `file-${++nextKey}`, name: file.name, file, progress: 0 }));
    this.set([...this.items, ...added]);
    await this.upload(added, start, failed);
  }

  /** Sends again what the server may be about to let go of. */
  public async renew(start: StartUpload, failed: (error: unknown) => void): Promise<void> {
    const old = this.items.filter(item => item.storedAt !== undefined && Date.now() - item.storedAt > RENEW_AFTER_MS);
    if (!old.length) return;
    this.set(this.items.map(item => old.includes(item) ? { ...item, progress: 0, meta: undefined, storedAt: undefined } : item));
    await this.upload(old, start, failed);
  }

  public remove(key: string): void {
    this.handles.get(key)?.cancel();
    this.handles.delete(key);
    this.set(this.items.filter(item => item.key !== key));
  }

  public clear(): void {
    if (!this.items.length) return;
    for (const handle of this.handles.values()) handle.cancel();
    this.handles.clear();
    this.set([]);
  }

  private async upload(items: readonly TrayItem[], start: StartUpload, failed: (error: unknown) => void): Promise<void> {
    for (const { key, file } of items) {
      if (!this.has(key)) continue;
      try {
        const handle = await start(file, progress => this.update(key, { progress }));
        if (!this.has(key)) {
          // Removed before its upload began: whatever the upload does next is ignored.
          handle.promise.catch(() => {});
          handle.cancel();
          continue;
        }
        this.handles.set(key, handle);
        const meta = await handle.promise;
        this.update(key, { meta, progress: 1, storedAt: Date.now() });
      } catch (error) {
        if (!this.has(key)) continue;
        failed(error);
        this.set(this.items.filter(item => item.key !== key));
      } finally {
        this.handles.delete(key);
      }
    }
  }

  private has(key: string): boolean {
    return this.items.some(item => item.key === key);
  }

  private update(key: string, change: Partial<TrayItem>): void {
    if (this.has(key)) this.set(this.items.map(item => item.key === key ? { ...item, ...change } : item));
  }

  private set(items: readonly TrayItem[]): void {
    this.items = items;
    this.changed();
  }
}

export interface PostFields {
  title: string;
  content: string;
  conceal?: MessageConcealRequest;
}

const EMPTY_POST: PostFields = { title: '', content: '' };

/** A forum's new post while it is written: closing the sheet or leaving the forum keeps it. */
export class PostDraft extends Kept implements UnsentFiles {
  public readonly files = new TrayFiles();
  /** A new object on every change. */
  public fields = EMPTY_POST;

  public edit(change: Partial<PostFields>): void {
    this.fields = { ...this.fields, ...change };
    this.changed();
  }

  public clear(): void {
    this.files.clear();
    if (this.fields === EMPTY_POST) return;
    this.fields = EMPTY_POST;
    this.changed();
  }
}
