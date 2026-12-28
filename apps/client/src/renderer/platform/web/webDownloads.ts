import {
  DownloadList, downloadItemSchema, isRiskyDownload, sanitizeDownloadFileName,
  type DownloadItem, type DownloadKind, type DownloadRecord, type DownloadTask,
} from '@monky/shared';
import type { DownloadsApi } from '../api';

const STORAGE_KEY = 'monky_downloads';

function load(): DownloadRecord<null>[] {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry) => {
    const item = downloadItemSchema.safeParse(entry);
    return item.success ? [{ ...item.data, place: null }] : [];
  });
}

/**
 * The downloads of the web version. The browser saves each file once the page
 * has all of it, so the page downloads it here first and shows the progress;
 * the browser's own list keeps the saved file, which a page cannot open.
 */
class WebDownloads {
  private readonly listeners = new Set<(items: DownloadItem[]) => void>();
  private readonly list = new DownloadList<null>({
    restored: load(),
    newId: () => crypto.randomUUID(),
    changed: (settled) => {
      if (settled) this.save();
      const items = this.items();
      for (const listener of this.listeners) listener(items);
    },
  });

  readonly api: DownloadsApi = {
    list: () => Promise.resolve(this.items()),
    cancel: (id) => Promise.resolve(this.list.cancel(id)),
    open: () => Promise.resolve({ ok: false, reason: 'missing' }),
    show: () => Promise.resolve({ ok: false, reason: 'missing' }),
    remove: (id) => Promise.resolve(this.list.remove(id)),
    clear: () => Promise.resolve(this.list.clear()),
    onChanged: (callback) => {
      this.listeners.add(callback);
      return () => { this.listeners.delete(callback); };
    },
  };

  start(name: string, kind: DownloadKind, fileCount = 1): DownloadTask {
    return this.list.start({ name: sanitizeDownloadFileName(name), kind, fileCount, place: null });
  }

  /** A file the page already had, such as a direct message's attachment kept in this browser. */
  record(name: string, bytes: number): void {
    this.list.record({ name: sanitizeDownloadFileName(name), place: null, bytes });
  }

  private items(): DownloadItem[] {
    return this.list.entries.map(({ place: _place, ...item }) => ({
      ...item, available: false, risky: item.kind === 'file' && isRiskyDownload(item.name),
    }));
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.list.entries.map(({ place: _place, ...item }) => item)));
    } catch {
      // A full or blocked storage keeps the list for this visit only.
    }
  }
}

export const webDownloads = new WebDownloads();

/** The body of `url` as it arrives, told to `task`, which can also cancel it. */
export async function fetchWithProgress(url: string, task: DownloadTask, base = 0): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url, { signal: task.signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const announced = Number(response.headers.get('content-length'));
  const total = Number.isSafeInteger(announced) && announced > 0 ? announced : null;
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    task.progress(base + bytes.length, null);
    return bytes;
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    task.progress(base + received, base === 0 ? total : null);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
