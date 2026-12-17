import type { DownloadItem } from '@monky/shared';
import { appEvents } from '../core/EventBus';

const SEEN_KEY = 'monky_downloads_seen_at';

/** When the list was last looked at: what finished after that counts as new. */
function readSeenAt(): number {
  try {
    const value = Number(localStorage.getItem(SEEN_KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** Downloads still running, as one share of everything they announced; null when no size is known yet. */
export function downloadsProgress(items: readonly DownloadItem[]): number | null {
  let received = 0;
  let total = 0;
  for (const item of items) {
    if (item.state !== 'downloading') continue;
    if (item.totalBytes !== null && item.totalBytes > 0) {
      received += item.receivedBytes;
      total += item.totalBytes;
    } else if (item.fileCount > 1) {
      // A batch whose sizes come one file at a time moves by files.
      received += item.filesDone;
      total += item.fileCount;
    }
  }
  return total > 0 ? Math.min(1, received / total) : null;
}

/**
 * The downloads the platform reports (the desktop's Main, or the web page
 * itself), with how many finished since the list was last opened.
 */
class DownloadsStore {
  private items: readonly DownloadItem[] = [];
  private seenAt = readSeenAt();
  private unsubscribe: (() => void) | null = null;
  private revision = 0;

  /** Starts following the platform's list; calling it again does nothing. */
  start(): void {
    const api = typeof window === 'undefined' ? undefined : window.api?.downloads;
    if (this.unsubscribe || !api) return;
    const revision = ++this.revision;
    this.unsubscribe = api.onChanged((items) => {
      if (revision === this.revision) this.set(items);
    });
    void api.list().then((items) => {
      if (revision === this.revision) this.set(items);
    }, (error: unknown) => {
      if (revision !== this.revision) return;
      console.warn('[Downloads] Could not read the list of downloads:', error);
    });
  }

  stop(): void {
    this.revision++;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  get list(): readonly DownloadItem[] {
    return this.items;
  }

  get running(): readonly DownloadItem[] {
    return this.items.filter((item) => item.state === 'downloading');
  }

  /** Downloads that ended (saved, or failed on their own) since the list was last opened. */
  get unseen(): number {
    return this.items.filter((item) => item.finishedAt !== null && item.finishedAt > this.seenAt
      && (item.state === 'completed' || item.state === 'failed')).length;
  }

  markSeen(): void {
    const latest = Math.max(Date.now(), ...this.items.map((item) => item.finishedAt ?? 0));
    if (this.unseen === 0 && latest <= this.seenAt) return;
    this.seenAt = latest;
    try {
      localStorage.setItem(SEEN_KEY, String(latest));
    } catch {
      // The count of new downloads resets on the next start; nothing else depends on it.
    }
    appEvents.emit('downloads.changed', this.items);
  }

  private set(items: readonly DownloadItem[]): void {
    this.items = items;
    appEvents.emit('downloads.changed', items);
  }
}

export const downloadsStore = new DownloadsStore();
