import {
  MessageType, Permission, SERVER_MONITOR_LIMITS, serverMonitorSnapshotSchema,
  type LogLevel, type ServerDetails, type ServerMonitorGetPayload, type ServerMonitorLogLine, type ServerMonitorStats,
  type ServerStats, type UserSummary,
} from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { RequestTimeoutError, abortError } from '../errors';
import { coreText, type CoreTextKey } from '../i18n/text';
import { BoundRequests, SessionBinding, type SessionBindingFailure } from '../session/sessionBinding';

export type ServerMonitorFailure =
  | SessionBindingFailure | 'permissionDenied' | 'localStopped' | 'localUnavailable' | 'invalidResponse';

export class ServerMonitorError extends Error {
  constructor(public readonly reason: ServerMonitorFailure) {
    super(reason);
    this.name = 'ServerMonitorError';
  }
}

const FAILURE_KEYS: Readonly<Record<ServerMonitorFailure, CoreTextKey>> = {
  permissionDenied: 'serverMonitor.permissionDenied',
  disconnected: 'serverMonitor.disconnected',
  serverChanged: 'serverMonitor.serverChanged',
  localStopped: 'serverMonitor.localStopped',
  localUnavailable: 'serverMonitor.localUnavailable',
  invalidResponse: 'serverMonitor.invalidResponse',
};

/** Why the monitor stopped, as the person is told. */
export function serverMonitorFailureText(error: unknown): string {
  if (error instanceof ServerMonitorError) return coreText(FAILURE_KEYS[error.reason]);
  if (error instanceof RequestTimeoutError) return coreText('serverMonitor.timeout');
  return coreText('serverMonitor.loadFailed', { error: error instanceof Error ? error.message : coreText('protocolError.internalError') });
}

/** What the monitor shows: the hosted server also reports the SFU port to open in its firewall. */
export type MonitorStats = ServerMonitorStats & Pick<ServerStats, 'sfuMediaPort'>;

export interface MonitorUpdate {
  stats: MonitorStats;
  entries: ServerMonitorLogLine[];
  replaceLogs: boolean;
  dropped: number;
}

export interface ServerMonitorSource {
  assertCurrent(): void;
  read(): Promise<MonitorUpdate>;
  watch?(invalidate: (error: ServerMonitorError) => void): void;
  dispose(): void;
}

/** One feed per opening. The next poll starts only after the previous one settles. */
export class ServerMonitorFeed {
  private stopped = false;
  private started = false;
  private paused = false;
  private polling = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly source: ServerMonitorSource,
    private readonly updated: (update: MonitorUpdate) => void,
    private readonly failed: (error: unknown) => void,
  ) {}

  public async start(): Promise<void> {
    if (this.started) throw new Error('This server monitor feed has already started.');
    this.started = true;
    if (this.stopped) return;
    try {
      this.source.watch?.((error) => this.fail(error));
    } catch (error) {
      this.fail(error);
      return;
    }
    await this.poll();
  }

  /** Asks for nothing while the monitor is out of sight; what was already read stays. */
  public pause(): void {
    this.paused = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  public resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.started && !this.polling) void this.poll();
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.paused) return;
    this.timer = null;
    this.polling = true;
    let update: MonitorUpdate;
    try {
      this.source.assertCurrent();
      update = await this.source.read();
      if (this.stopped) return;
      this.source.assertCurrent();
    } catch (error) {
      if (!this.stopped) this.fail(error);
      return;
    } finally {
      this.polling = false;
    }
    this.updated(update);
    if (!this.stopped && !this.paused) {
      this.timer = setTimeout(() => void this.poll(), SERVER_MONITOR_LIMITS.POLL_INTERVAL_MS);
    }
  }

  public revalidate(): void {
    if (this.stopped) return;
    try {
      this.source.assertCurrent();
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (this.stopped) return;
    this.stop();
    this.failed(error);
  }

  public stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.source.dispose();
  }
}

type RemoteClient = Pick<ProtocolClient, 'getStatus' | 'getConnectionId' | 'cancelRequest'> & {
  sendRequest(
    type: MessageType.SERVER_MONITOR_GET, payload: ServerMonitorGetPayload,
    requestId: string, timeoutMs: number,
  ): Promise<unknown>;
};
interface RemoteStore {
  readonly serverDetails: Pick<ServerDetails, 'id'> | null;
  readonly currentUser: Pick<UserSummary, 'id' | 'sessionId' | 'isBot'> | null;
  hasPermission(permission: Permission): boolean;
}

/** Whether the menu may offer the monitor of a remote server: a connected human with the permission. */
export function canOpenServerMonitor(store: RemoteStore, connected: boolean): boolean {
  return connected && !!store.currentUser && !store.currentUser.isBot && store.hasPermission(Permission.VIEW_SERVER_MONITOR);
}

export class RemoteServerMonitorSource implements ServerMonitorSource {
  private readonly binding: SessionBinding;
  private readonly requests: BoundRequests;
  private cursor: number | undefined;
  private disposed = false;

  constructor(
    private readonly client: RemoteClient,
    private readonly store: RemoteStore,
    isActive: () => boolean,
  ) {
    this.binding = new SessionBinding(client, store, isActive);
    this.requests = new BoundRequests(client);
  }

  public assertCurrent(): void {
    if (this.disposed) throw abortError('Monitor closed');
    const lost = this.binding.failure();
    if (lost) throw new ServerMonitorError(lost);
    if (this.store.currentUser?.isBot || !this.store.hasPermission(Permission.VIEW_SERVER_MONITOR)) {
      throw new ServerMonitorError('permissionDenied');
    }
  }

  public async read(): Promise<MonitorUpdate> {
    this.assertCurrent();
    if (this.requests.size) throw new Error('A server monitor request is already in progress.');
    const cursor = this.cursor;
    const payload: ServerMonitorGetPayload = { serverId: this.binding.serverId, cursor };
    const result = await this.requests.send((requestId) => this.client.sendRequest(
      MessageType.SERVER_MONITOR_GET, payload, requestId, SERVER_MONITOR_LIMITS.REQUEST_TIMEOUT_MS,
    ));
    this.assertCurrent();
    const parsed = serverMonitorSnapshotSchema.safeParse(result);
    if (!parsed.success || parsed.data.serverId !== this.binding.serverId
      || (cursor !== undefined && (parsed.data.cursor < cursor
        || parsed.data.entries.some((entry) => entry.sequence <= cursor)))) {
      throw new ServerMonitorError('invalidResponse');
    }
    this.cursor = parsed.data.cursor;
    return {
      stats: parsed.data.stats, entries: parsed.data.entries,
      dropped: parsed.data.dropped, replaceLogs: cursor === undefined,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.requests.cancel();
  }
}

/** The lines after `update`, never more than the monitor keeps. */
export function addMonitorEntries<T extends ServerMonitorLogLine>(
  entries: readonly T[], update: { entries: readonly T[]; replaceLogs: boolean },
): T[] {
  return [...(update.replaceLogs ? [] : entries), ...update.entries].slice(-SERVER_MONITOR_LIMITS.HISTORY_ENTRIES);
}

export type MonitorLevelFilter = LogLevel | 'ALL';

export function filterMonitorEntries<T extends ServerMonitorLogLine>(entries: readonly T[], level: MonitorLevelFilter, search: string): T[] {
  const term = search.trim().toLowerCase();
  return entries.filter(entry => (level === 'ALL' || entry.level === level)
    && (!term || entry.message.toLowerCase().includes(term) || entry.category.toLowerCase().includes(term)));
}

/** The lines as they are copied. */
export function monitorEntriesText(entries: readonly ServerMonitorLogLine[]): string {
  return entries.map(entry => `${entry.timestamp} [${entry.category}] ${entry.message}`).join('\n');
}

export function formatUptime(ms: number): string {
  if (ms <= 0) return '—';
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}
