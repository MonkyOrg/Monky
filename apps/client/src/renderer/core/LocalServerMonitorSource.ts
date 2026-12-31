import { SERVER_MONITOR_LIMITS, type LogEntry, type ServerStats } from '@monky/shared';
import { ServerMonitorError, abortError, type MonitorUpdate, type ServerMonitorSource } from '@monky/client-core';
import type { PlatformApi } from '../platform/api';
export type LocalMonitorApi = Pick<PlatformApi,
  'hostServerStatus' | 'hostServerStats' | 'hostServerLogs' | 'onHostServerLog' | 'onHostServerStatusChanged'
>;
type LocalStatus = Awaited<ReturnType<LocalMonitorApi['hostServerStatus']>>;
type LocalInstance = LocalStatus['servers'][number];

function instanceOn(status: LocalStatus, port: number): LocalInstance | null {
  return status.servers.find((server) => server.port === port) ?? null;
}

function sameHost(first: LocalInstance | null, second: LocalInstance | null): boolean {
  return !!first && !!second && first.serverId === second.serverId && first.port === second.port;
}

function entryKey(entry: LogEntry): string {
  return JSON.stringify([entry.timestamp, entry.level, entry.category, entry.message]);
}

function mergeLocalHistory(history: LogEntry[], buffered: LogEntry[]): LogEntry[] {
  const counts = new Map<string, number>();
  for (const entry of history) {
    const key = entryKey(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const result = [...history];
  for (const entry of buffered) {
    const key = entryKey(entry);
    const remaining = counts.get(key) ?? 0;
    if (remaining) counts.set(key, remaining - 1);
    else result.push(entry);
  }
  return result.slice(-SERVER_MONITOR_LIMITS.HISTORY_ENTRIES);
}

export class LocalServerMonitorSource implements ServerMonitorSource {
  private expected: LocalInstance | null = null;
  private expectedStats: Pick<ServerStats, 'startedAt' | 'dataDir'> | null = null;
  private invalidated = false;
  private disposed = false;
  private statusVersion = 0;
  private initialized = false;
  private pendingEntries: LogEntry[] = [];
  private dropped = 0;
  private cleanup: Array<() => void> = [];

  /** Watches the server this app hosts on `port`; other hosted servers are ignored. */
  constructor(private readonly api: LocalMonitorApi | undefined, private readonly port: number) {}

  public assertCurrent(): void {
    if (this.disposed) throw abortError('Monitor closed');
    if (!this.api) throw new ServerMonitorError('localUnavailable');
    if (this.invalidated) throw new ServerMonitorError('localStopped');
  }

  public watch(invalidate: (error: ServerMonitorError) => void): void {
    this.assertCurrent();
    const api = this.api;
    if (!api) throw new ServerMonitorError('localUnavailable');
    this.cleanup.push(api.onHostServerLog((port, entry) => {
      if (this.disposed || this.invalidated || port !== this.port) return;
      this.pendingEntries.push(entry);
      const excess = this.pendingEntries.length - SERVER_MONITOR_LIMITS.HISTORY_ENTRIES;
      if (excess > 0) {
        this.pendingEntries.splice(0, excess);
        this.dropped += excess;
      }
    }));
    this.cleanup.push(api.onHostServerStatusChanged((status) => {
      if (this.disposed) return;
      const current = instanceOn(status, this.port);
      if (this.expected ? sameHost(this.expected, current) : current) return;
      this.statusVersion++;
      if (!current || this.expected) {
        this.invalidated = true;
        invalidate(new ServerMonitorError('localStopped'));
      }
    }));
  }

  public async read(): Promise<MonitorUpdate> {
    this.assertCurrent();
    const api = this.api;
    if (!api) throw new ServerMonitorError('localUnavailable');
    const version = this.statusVersion;
    const before = instanceOn(await api.hostServerStatus(), this.port);
    this.assertCurrent();
    if (!before || version !== this.statusVersion || (this.expected && !sameHost(this.expected, before))) {
      throw new ServerMonitorError('localStopped');
    }
    this.expected ??= { ...before };
    const initial = !this.initialized;
    const [stats, history] = await Promise.all([
      api.hostServerStats(this.port), initial ? api.hostServerLogs(this.port) : Promise.resolve([]),
    ]);
    this.assertCurrent();
    const after = instanceOn(await api.hostServerStatus(), this.port);
    this.assertCurrent();
    if (!stats || !sameHost(before, after) || version !== this.statusVersion
      || (this.expectedStats && (stats.startedAt !== this.expectedStats.startedAt || stats.dataDir !== this.expectedStats.dataDir))) {
      throw new ServerMonitorError('localStopped');
    }
    this.expectedStats ??= { startedAt: stats.startedAt, dataDir: stats.dataDir };
    const buffered = this.pendingEntries.splice(0);
    const entries = initial
      ? mergeLocalHistory(history.slice(-SERVER_MONITOR_LIMITS.HISTORY_ENTRIES), buffered)
      : buffered;
    const dropped = this.dropped;
    this.dropped = 0;
    this.initialized = true;
    return { stats, entries, dropped, replaceLogs: initial };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cleanup of this.cleanup.splice(0)) cleanup();
    this.pendingEntries = [];
  }
}
