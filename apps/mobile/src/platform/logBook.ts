import {
  bundleClientLogFiles, clientLogExportName, clientLogHeader,
  type ClientLogBundle, type ClientLogCategory, type ClientLogEntry, type ClientLogOwner, type ClientLogSource, type LogLevel,
} from '@monky/shared';

/** What the book needs of the phone's storage: one folder of log files. */
export interface LogFolder {
  /** The log files there, with their sizes in bytes. */
  list(): Array<{ name: string; size: number }>;
  append(name: string, text: string): void;
  /** The last `length` bytes of a file, or all of it when shorter. */
  tail(name: string, length: number): Uint8Array;
  remove(name: string): void;
}

export interface LogBookOptions {
  folder: LogFolder;
  now: () => Date;
  /** What every file together may take; the oldest go first. */
  maxBytes: number;
  /** Past this size a session's file closes and the next entries open a new one, so rotation can drop old entries of a long session. */
  maxFileBytes: number;
  enabled: boolean;
}

const LOG_FILE = /^session-.+\.jsonl$/;
const encoder = new TextEncoder();

/** Data as JSON can carry it: an error by its name, message and stack. */
function serializable(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key,
    value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value]));
}

function line(entry: ClientLogEntry): string {
  try {
    return `${JSON.stringify(entry.data ? { ...entry, data: serializable(entry.data) } : entry)}\n`;
  } catch {
    return `${JSON.stringify({ ...entry, data: { unserializable: String(entry.data) } })}\n`;
  }
}

/**
 * The phone's client logs, kept as the desktop keeps them (#444): one JSON-lines
 * file per session, the oldest removed once the files pass their budget.
 * Entries wait in memory until `flush`, which the platform calls on a timer and
 * when the app goes to the background, so a log never touches the disk on the
 * caller's turn.
 */
export class LogBook {
  private readonly folder: LogFolder;
  private readonly now: () => Date;
  private readonly maxBytes: number;
  private readonly maxFileBytes: number;
  private isEnabled: boolean;
  private pending: string[] = [];
  private pendingBytes = 0;
  private current = '';
  private currentBytes = 0;

  constructor(options: LogBookOptions) {
    this.folder = options.folder;
    this.now = options.now;
    this.maxBytes = options.maxBytes;
    this.maxFileBytes = options.maxFileBytes;
    this.isEnabled = options.enabled;
    this.current = this.newFileName();
  }

  public get enabled(): boolean {
    return this.isEnabled;
  }

  /** Turning the logs off drops what was still waiting; the files kept stay until cleared. */
  public setEnabled(enabled: boolean): void {
    this.isEnabled = enabled;
    if (!enabled) {
      this.pending = [];
      this.pendingBytes = 0;
    }
  }

  /** Entries waiting for the next flush, in bytes. */
  public get waitingBytes(): number {
    return this.pendingBytes;
  }

  public record(level: LogLevel, category: ClientLogCategory, message: string, data?: Record<string, unknown>): void {
    if (!this.isEnabled) return;
    const text = line({ timestamp: this.now().toISOString(), level, category, message, ...(data ? { data } : {}) });
    this.pending.push(text);
    this.pendingBytes += encoder.encode(text).length;
  }

  /** Writes what is waiting to the session's file, then keeps the files within their budget. */
  public flush(): void {
    if (!this.pending.length) return;
    const text = this.pending.join('');
    const bytes = this.pendingBytes;
    this.pending = [];
    this.pendingBytes = 0;
    if (this.currentBytes > 0 && this.currentBytes + bytes > this.maxFileBytes) {
      this.current = this.newFileName();
      this.currentBytes = 0;
    }
    this.folder.append(this.current, text);
    this.currentBytes += bytes;
    this.rotate();
  }

  /** What the log files take on the phone, in bytes. */
  public usedBytes(): number {
    this.flush();
    return this.files().reduce((total, file) => total + file.size, 0);
  }

  /** Removes every file but the one this session writes to. */
  public clearOld(): void {
    this.flush();
    for (const file of this.files()) if (file.name !== this.current) this.folder.remove(file.name);
  }

  /** The logs as one text file of at most `maxBytes`, in the desktop's layout, ready to send or share. */
  public bundle(maxBytes: number, owner: ClientLogOwner, source: ClientLogSource): ClientLogBundle {
    try {
      this.flush();
      const files = this.files();
      if (!files.length) return { success: false, error: 'no-logs' };
      const now = this.now();
      const bundle = bundleClientLogFiles(clientLogHeader(owner, source, now), files.map(file => ({
        name: file.name, size: file.size, tail: (length: number) => this.folder.tail(file.name, length),
      })), maxBytes);
      if (!bundle) return { success: false, error: 'failed' };
      return {
        success: true, fileName: clientLogExportName(owner.nickname, now),
        content: new TextDecoder().decode(bundle.content), truncated: bundle.truncated,
      };
    } catch {
      return { success: false, error: 'failed' };
    }
  }

  /** The log files, oldest first: their names start with the session's start time. */
  private files(): Array<{ name: string; size: number }> {
    return this.folder.list().filter(file => LOG_FILE.test(file.name))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  private rotate(): void {
    const files = this.files();
    let total = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files) {
      if (total <= this.maxBytes) return;
      if (file.name === this.current) continue;
      this.folder.remove(file.name);
      total -= file.size;
    }
  }

  private newFileName(): string {
    const name = `session-${this.now().toISOString().replace(/[:.]/g, '-')}.jsonl`;
    // A file that would not sort after the last one (same millisecond, a clock set back) follows it instead.
    return this.current && name <= this.current ? this.current.replace(/\.jsonl$/, '_.jsonl') : name;
  }
}
