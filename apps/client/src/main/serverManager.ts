import path from 'path';
import fs from 'fs';
import { app, BrowserWindow } from 'electron';
import type { MonkyServer, ServerConfig } from '@monky/server';
import { LIMITS, isAutoTlsErrorCode, parseTrustedProxies, type AutoTlsEnableResult, type AutoTlsStatus, type HostedUpdateServer, type HostServerOptions, type HostServerStatus, type IpcEvents, type LogEntry, type ServerStats } from '@monky/shared';
import { mt, type MainTranslationKey } from './i18n';
import { isSafeServerId, migrateLegacyServerData, serverDataDirFor } from './serverDataDir';
import { HostedServerCleanupError, HostedServerConflictError, HostedServerLifecycle } from './hostedServerLifecycle';
import { isGuestIdentity } from './identityService';

export type { HostServerOptions };

function errorMessage(error: unknown, fallback: MainTranslationKey): string {
  return error instanceof Error && error.message ? error.message : mt(fallback);
}

let serverModule: typeof import('@monky/server') | null = null;

/**
 * The hosted server (mediasoup, sql.js, ws: hundreds of files) loads the first
 * time it is needed instead of delaying every launch, since most people never
 * host one (E-MAIN-7). A failed load is retried on the next use.
 */
async function loadServerModule(): Promise<typeof import('@monky/server')> {
  serverModule ??= await import('@monky/server');
  return serverModule;
}

export class ServerManager {
  /** Log forwarding per hosted port, dropped as soon as that server stops. */
  private readonly logForwarders = new Map<number, { server: MonkyServer; unsubscribe: () => void }>();
  private readonly lifecycle = new HostedServerLifecycle<MonkyServer, HostServerOptions>(
    (options) => this.createServer(options),
    () => this.onLifecycleChange(),
  );

  public async startServer(options: HostServerOptions): Promise<{ success: boolean; error?: string }> {
    if (isGuestIdentity()) return { success: false, error: mt('identity.guestHosting') };
    if (
      !options || !Number.isInteger(options.port) || options.port < LIMITS.MIN_PORT || options.port > LIMITS.MAX_PORT ||
      typeof options.serverName !== 'string' ||
      (options.categoryLocale !== undefined && options.categoryLocale !== 'pt-BR' && options.categoryLocale !== 'en') ||
      (options.serverId !== undefined && (typeof options.serverId !== 'string' || !isSafeServerId(options.serverId))) ||
      [options.password, options.initialVoiceChannel, options.initialTextChannel].some(value => value !== undefined && typeof value !== 'string') ||
      (options.maxUsers !== undefined && (!Number.isSafeInteger(options.maxUsers) || options.maxUsers < 0)) ||
      (options.voiceMode !== undefined && options.voiceMode !== 'p2p' && options.voiceMode !== 'sfu') ||
      (options.trustedProxies !== undefined && (!Array.isArray(options.trustedProxies) ||
        options.trustedProxies.some(entry => typeof entry !== 'string') || !parseTrustedProxies(options.trustedProxies).ok))
    ) {
      return { success: false, error: mt('error.startServerFailed') };
    }

    try {
      await this.lifecycle.start(options);
      return { success: true };
    } catch (error) {
      if (error instanceof HostedServerConflictError) {
        return {
          success: false,
          error: mt(error.reason === 'port' ? 'error.hostedServerAlreadyRunning' : 'error.hostedServerIdentityRunning', { port: String(error.port) }),
        };
      }
      console.error('[ServerManager] Error starting local server:', error);
      if (error instanceof HostedServerCleanupError) {
        return {
          success: false,
          error: mt('error.startServerCleanupFailed', {
            startError: errorMessage(error.startError, 'error.startServerFailed'),
            stopError: errorMessage(error.stopError, 'error.stopServerFailed'),
          }),
        };
      }
      return { success: false, error: errorMessage(error, 'error.startServerFailed') };
    }
  }

  private async createServer(options: HostServerOptions): Promise<MonkyServer> {
    const dataDir = this.resolveDataDir(options.serverId);
    fs.mkdirSync(dataDir, { recursive: true });
    const config: ServerConfig = {
      port: options.port,
      dataDir,
      version: app.getVersion(),
      serverName: options.serverName || 'Monky Server',
      password: options.password || '',
      initialVoiceChannel: options.initialVoiceChannel || 'Geral',
      initialTextChannel: options.initialTextChannel || 'geral',
      categoryLocale: options.categoryLocale,
      maxUsers: options.maxUsers,
      voiceMode: options.voiceMode,
      trustedProxies: options.trustedProxies,
    };
    const { MonkyServer } = await loadServerModule();
    return MonkyServer.create(config);
  }

  private static baseDataDir(): string {
    return path.join(app.getPath('userData'), 'server-data');
  }

  /**
   * One folder per entry of "Meus Servidores" (#364). Servers started without
   * an id keep the flat folder: they have no entry to be told apart by.
   */
  private resolveDataDir(serverId?: string): string {
    const baseDir = ServerManager.baseDataDir();
    if (!serverId) return baseDir;

    const dataDir = serverDataDirFor(baseDir, serverId);
    migrateLegacyServerData(baseDir, dataDir);
    return dataDir;
  }

  /**
   * Drops the data of a server removed from "Meus Servidores". Without this the
   * database outlived the entry and was inherited by the next server created
   * (#364).
   */
  public async deleteServerData(serverId: string): Promise<{ success: boolean; error?: string }> {
    if (!serverId || !isSafeServerId(serverId)) {
      return { success: false, error: mt('error.deleteServerDataFailed') };
    }
    return this.lifecycle.runExclusive(async () => {
      // Wait for pending starts and stops before deciding whether data is free.
      if (this.getStatus().servers.some((server) => server.serverId === serverId)) {
        return { success: false, error: mt('error.deleteServerDataRunning') };
      }

      try {
        // Months of attachments can be thousands of files; a synchronous delete froze the window and IPC.
        await fs.promises.rm(serverDataDirFor(ServerManager.baseDataDir(), serverId), { recursive: true, force: true });
        return { success: true };
      } catch (error) {
        console.error('[ServerManager] Error deleting server data:', error);
        return { success: false, error: errorMessage(error, 'error.deleteServerDataFailed') };
      }
    });
  }

  public async stopServer(port: number): Promise<void> {
    try {
      await this.lifecycle.stop(port);
    } catch (error) {
      console.error('[ServerManager] Error stopping local server:', error);
      throw new Error(errorMessage(error, 'error.stopServerFailed'), { cause: error });
    }
  }

  /** Stops every hosted server, e.g. when the app quits. */
  public async stopAll(): Promise<void> {
    try {
      await this.lifecycle.stopAll();
    } catch (error) {
      console.error('[ServerManager] Error stopping local servers:', error);
      throw new Error(errorMessage(error, 'error.stopServerFailed'), { cause: error });
    }
  }

  private onLifecycleChange(): void {
    this.syncLogForwarding();
    this.notifyStatus();
  }

  /**
   * Pushes the hosted server state to every window. Polling it at render time
   * loses every transition that happens while another screen is up, which is
   * how "Meus Servidores" ended up offering to start a server that was already
   * running (#333).
   */
  private notifyStatus(): void {
    this.broadcast('server-host:status-changed', this.getStatus());
  }

  private broadcast<C extends keyof IpcEvents>(channel: C, ...args: IpcEvents[C]): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed() && !window.webContents.isCrashed()
        && !window.webContents.mainFrame.isDestroyed() && !window.webContents.mainFrame.detached) {
        window.webContents.send(channel, ...args);
      }
    }
  }

  /**
   * Streams each hosted server's own log entries to the renderer as they
   * happen, tagged with its port so two servers never share a log view. A
   * subscription is dropped on stop: starting and stopping repeatedly would
   * otherwise stack listeners.
   */
  private syncLogForwarding(): void {
    const live = new Map(this.lifecycle.entries().map((entry) => [entry.port, entry.server]));
    for (const [port, forwarder] of [...this.logForwarders]) {
      if (live.get(port) === forwarder.server) continue;
      forwarder.unsubscribe();
      this.logForwarders.delete(port);
    }
    for (const [port, server] of live) {
      if (this.logForwarders.has(port)) continue;
      const unsubscribeLogs = server.subscribeLogs((entry: LogEntry) => this.broadcast('server-host:log', port, entry));
      // A renewal that fails reaches the owner as a notice, once per failure (#860).
      let reportedAt = server.getAutoTlsStatus().lastError?.at ?? null;
      const unsubscribeTls = server.subscribeAutoTls((status: AutoTlsStatus) => {
        const error = status.lastError;
        if (!error || error.at === reportedAt || status.busy) return;
        reportedAt = error.at;
        if (status.enabled) this.broadcast('server-host:auto-tls-problem', port, error);
      });
      this.logForwarders.set(port, { server, unsubscribe: () => { unsubscribeLogs(); unsubscribeTls(); } });
    }
  }

  public getLogs(port: number): LogEntry[] {
    return this.lifecycle.getServer(port)?.getRecentLogs() ?? [];
  }

  public clearLogs(port: number): void {
    this.lifecycle.getServer(port)?.clearLogs();
  }

  public async getStats(port: number): Promise<ServerStats | null> {
    const server = this.lifecycle.getServer(port);
    return server ? server.getStats() : null;
  }

  public getAutoTlsStatus(port: number): AutoTlsStatus | null {
    return this.lifecycle.getServer(port)?.getAutoTlsStatus() ?? null;
  }

  /** The precheck and issuance take seconds; a failure leaves the feature off and says why (#860). */
  public async enableAutoTls(port: number, grantPortPermission: boolean): Promise<AutoTlsEnableResult> {
    const server = this.lifecycle.getServer(port);
    if (!server) return { ok: false, code: 'rejected' };
    try {
      return { ok: true, status: await server.enableAutoTls({ grantPortPermission }) };
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      return { ok: false, code: isAutoTlsErrorCode(code) ? code : 'rejected' };
    }
  }

  public async disableAutoTls(port: number): Promise<AutoTlsStatus | null> {
    return (await this.lifecycle.getServer(port)?.disableAutoTls()) ?? null;
  }

  /**
   * Every server hosted on this computer, stopped ones included: what their bots expect, for an update, and what
   * their databases already hold, for going back to an older version.
   */
  public getUpdateInventory(signal?: AbortSignal): Promise<HostedUpdateServer[]> {
    return this.lifecycle.runExclusive(async () => {
      signal?.throwIfAborted();
      const base = ServerManager.baseDataDir();
      const active = new Map(this.lifecycle.entries().map((entry) => [entry.serverId, entry.server]));
      const ids: Array<string | null> = [];
      if (fs.existsSync(base)) {
        if (fs.existsSync(path.join(base, 'server.db'))) ids.push(null);
        for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.isSymbolicLink() && isSafeServerId(entry.name) &&
              fs.existsSync(path.join(base, entry.name, 'server.db'))) ids.push(entry.name);
        }
      }
      for (const activeId of active.keys()) if (!ids.includes(activeId)) ids.push(activeId);
      const servers: HostedUpdateServer[] = [];
      for (const serverId of ids) {
        signal?.throwIfAborted();
        const live = active.get(serverId);
        const inventory = live
          ? live.getUpdateInventory()
          : await (await loadServerModule()).readStoredUpdateInventory(
            path.join(serverId === null ? base : serverDataDirFor(base, serverId), 'server.db'));
        servers.push({ serverId, ...inventory });
      }
      signal?.throwIfAborted();
      return servers;
    });
  }

  /**
   * Single source of truth for the hosted servers. The renderer used to track
   * which of the user's servers was up in view state, which went stale as soon
   * as it was started from somewhere else (#333).
   */
  public getStatus(): HostServerStatus {
    return {
      servers: this.lifecycle.entries().map(({ port, serverId, server }) => ({
        port, serverId,
        ...(server.identityPublicKey ? { serverKey: server.identityPublicKey } : {}),
      })),
    };
  }
}
