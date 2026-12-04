import type { ConnectionStatus } from '../core/NetworkClient';
import { appEvents } from '../core/EventBus';
import { clientLog } from '../core/ClientLogService';
import { LIMITS, VoiceMode, parseTrustedProxies, serverPublicKeySchema, type ClientLogOwner, type ServerKeyExpectation } from '@monky/shared';
import { favoritesStore } from './favoritesStore';
import { settingsStore } from './settingsStore';
import { isLoopbackHost, isSecureServer, sameServerAddress, serverAddressKey, setServerTransport, type ServerAddress } from '../utils/serverAddress';
import { accountStorage, setGuestStorage } from '../utils/accountStorage';

export interface SavedServer {
  host: string;
  port: number;
  name: string;
  lastConnected: number;
  password?: string;
  iconUrl?: string;
  /** Logical identity learned from an authenticated server, never its name. */
  serverId?: string;
  /** Reached over TLS (`wss://`), as behind a reverse proxy. Absent means plain `ws://`. */
  secure?: boolean;
  /**
   * The server's identity key (server-key-auth, #821), pinned on the first
   * protected sign-in at this address, by an invitation or by "Add address".
   * Signatures for this address are bound to it, and a server presenting
   * another key, or none, is refused.
   */
  serverKey?: string;
}

export interface RailServerNode {
  type: 'server';
  host: string;
  port: number;
}

export interface RailFolderNode {
  type: 'folder';
  id: string;
  /** May be empty: the rail then names the folder after its servers. */
  name: string;
  /** `#rrggbb`; absent means the default accent colour. */
  color?: string;
  collapsed: boolean;
  children: RailServerNode[];
}

export const DEFAULT_FOLDER_COLOR = '#5865f2';

function storedServerKey(value: unknown): string | undefined {
  const parsed = serverPublicKeySchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
const FOLDER_COLOR = /^#[0-9a-f]{6}$/i;
const MAX_FOLDER_NAME_LENGTH = 100;

export type RailNode = RailServerNode | RailFolderNode;

export interface CreatedServer {
  id: string;
  name: string;
  port: number;
  password?: string;
  voiceChannel: string;
  textChannel: string;
  createdAt: number;
  lastStarted: number;
  /** Member cap picked on creation; 0/undefined means no limit (#403). */
  maxUsers?: number;
  /** Voice mode ('p2p' | 'sfu') picked on creation (#515). */
  voiceMode?: VoiceMode;
  /** Reverse proxies trusted to name the client (#829); absent means off. Applied on start. */
  trustedProxies?: string[];
}

export class ConnectionStore {
  private static readonly SAVED_SERVERS_STORAGE_KEY = 'monky_saved_servers';
  private static readonly RAIL_LAYOUT_STORAGE_KEY = 'monky_rail_layout';

  public status: ConnectionStatus = 'DISCONNECTED';
  public clientId: string = '';
  public publicKey: string = '';
  public hasIdentity: boolean = false;
  public guest: boolean = false;
  public lastError: string | null = null;
  public savedServers: SavedServer[] = [];
  public railLayout: RailNode[] = [];
  public createdServers: CreatedServer[] = [];
  public savedNickname: string = '';
  /** Keys pinned at addresses signed in to but not saved yet, by address key. */
  private readonly unsavedServerKeys = new Map<string, string>();
  /** Keys brought by invitations being accepted, by address key. */
  private readonly invitedServerKeys = new Map<string, string>();
  private readonly ownerClaims = new Map<string, string>();
  public savedAvatarBase64: string = '';

  constructor() {
    this.loadAccountData();
  }

  private loadAccountData(): void {
    this.loadSavedServers();
    this.loadRailLayout();
    this.loadCreatedServers();
    this.syncCreatedServersIntoSavedServers(false);
    this.loadUserProfile();
  }

  public loadUserProfile(): void {
    try {
      this.savedNickname = accountStorage.getItem('monky_nickname') || '';
      this.savedAvatarBase64 = accountStorage.getItem('monky_avatar') || '';
    } catch (e) {
      this.savedNickname = '';
      this.savedAvatarBase64 = '';
    }
  }

  /** Who exported or sent the client logs, written at the top of the file. */
  public logOwner(): ClientLogOwner {
    return { nickname: this.savedNickname, publicKey: this.publicKey };
  }

  public saveUserProfile(nickname: string, avatarBase64?: string | null): void {
    if (nickname) {
      this.savedNickname = nickname;
      try {
        accountStorage.setItem('monky_nickname', nickname);
      } catch (e) {}
    }
    if (avatarBase64 !== undefined) {
      this.savedAvatarBase64 = avatarBase64 || '';
      try {
        if (avatarBase64) {
          accountStorage.setItem('monky_avatar', avatarBase64);
        } else {
          accountStorage.removeItem('monky_avatar');
        }
      } catch (e) {}
    }
  }

  public loadSavedServers(): void {
    this.savedServers = [];
    try {
      const raw = accountStorage.getItem(ConnectionStore.SAVED_SERVERS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.savedServers = Array.isArray(parsed)
          ? parsed.filter((server): server is SavedServer => (
            !!server &&
            typeof server.host === 'string' &&
            typeof server.port === 'number' &&
            typeof server.name === 'string' &&
            typeof server.lastConnected === 'number' &&
            (server.password === undefined || typeof server.password === 'string') &&
            (server.iconUrl === undefined || typeof server.iconUrl === 'string')
          ))
            .map(server => ({
              ...server,
              serverId: typeof server.serverId === 'string' && server.serverId.length > 0 && server.serverId.length <= 256
                ? server.serverId : undefined,
              secure: server.secure === true ? true : undefined,
              serverKey: storedServerKey(server.serverKey),
            }))
          : [];
      }
    } catch (e) {
      this.savedServers = [];
    }
    this.savedServers.sort((a, b) => b.lastConnected - a.lastConnected);
    this.savedServers = this.savedServers.slice(0, 15);
    for (const server of this.savedServers) setServerTransport(server, server.secure === true);
    this.syncSavedServerFavorites();
  }

  /** The saved entry of a server, however its address was typed this time. */
  public findSavedServer(address: ServerAddress): SavedServer | undefined {
    return this.savedServers.find((server) => sameServerAddress(server, address));
  }

  public addSavedServer(server: SavedServer): void {
    clientLog.info('STORE', `Saving server: ${server.host}:${server.port}`, { name: server.name });
    // Saved the way it was just reached, unless the caller says otherwise.
    server.secure = (server.secure ?? isSecureServer(server)) || undefined;
    setServerTransport(server, server.secure === true);
    const existingIdx = this.savedServers.findIndex((s) => sameServerAddress(s, server));
    if (existingIdx >= 0) {
      // Preserve existing fields if new values are default/empty
      const existing = this.savedServers[existingIdx];
      if (!server.name && existing.name) {
        server.name = existing.name;
      }
      if (!server.iconUrl && existing.iconUrl) {
        server.iconUrl = existing.iconUrl;
      }
      if (!server.serverId) server.serverId = existing.serverId;
      // A pin only changes through pinServerKey, never by saving the entry again.
      server.serverKey = existing.serverKey;
      if (existing.serverId && server.serverId !== existing.serverId) {
        this.clearServerAutoEntry(existing);
      }
      this.savedServers[existingIdx] = server;
    } else {
      server.serverKey = this.unsavedServerKeys.get(serverAddressKey(server));
      this.savedServers.unshift(server);
    }
    this.unsavedServerKeys.delete(serverAddressKey(server));
    // Sort by lastConnected descending
    this.savedServers.sort((a, b) => b.lastConnected - a.lastConnected);
    // Keep max 15
    this.savedServers = this.savedServers.slice(0, 15);
    this.syncSavedServerFavorites();
    this.syncRailLayoutWithSavedServers();
    this.saveSavedServers();
    appEvents.emit('connection.saved_servers_changed');
  }

  public removeSavedServer(host: string, port: number): void {
    clientLog.info('STORE', `Removing saved server: ${host}:${port}`);
    this.savedServers = this.savedServers.filter((s) => !sameServerAddress(s, { host, port }));
    setServerTransport({ host, port }, false);
    this.unsavedServerKeys.delete(serverAddressKey({ host, port }));
    this.syncSavedServerFavorites();
    this.syncRailLayoutWithSavedServers();
    this.saveSavedServers();
    appEvents.emit('connection.saved_servers_changed');
  }

  /**
   * Applies a rename or an icon change to the saved entry. The Home list and the
   * sidebar rail read the name from here, not from the live connection, so a
   * rename that was not written back kept showing the old name until the next
   * time you connected (#85).
   */
  public updateSavedServerMeta(host: string, port: number, meta: { name?: string; iconUrl?: string | null }): void {
    const srv = this.findSavedServer({ host, port });
    if (!srv) return;
    const name = meta.name || srv.name;
    const iconUrl = meta.iconUrl !== undefined ? meta.iconUrl || undefined : srv.iconUrl;
    // Every sign-in reports both: only a real change is saved and redraws the rail.
    if (name === srv.name && iconUrl === srv.iconUrl) return;
    srv.name = name;
    srv.iconUrl = iconUrl;
    this.saveSavedServers();
    appEvents.emit('connection.saved_servers_changed');
  }

  /** Updates the icon for the currently connected server in the saved list. */
  public updateSavedServerIcon(host: string, port: number, iconUrl: string | null): void {
    this.updateSavedServerMeta(host, port, { iconUrl });
  }

  public rememberSavedServerIdentity(host: string, port: number, serverId: string): void {
    const server = this.findSavedServer({ host, port });
    if (!server || !serverId || server.serverId === serverId) return;
    if (server.serverId) this.clearServerAutoEntry(server);
    server.serverId = serverId;
    this.saveSavedServers();
    appEvents.emit('connection.saved_servers_changed');
  }

  /** What the app expects of the key of the server at this address (server-key-auth, #821). */
  public serverKeyExpectation(address: ServerAddress): ServerKeyExpectation {
    const key = serverAddressKey(address);
    return {
      pinned: this.findSavedServer(address)?.serverKey ?? this.unsavedServerKeys.get(key),
      invited: this.invitedServerKeys.get(key),
    };
  }

  /** Whether a saved server at another address pinned this key. */
  public isServerKeyPinnedElsewhere(serverKey: string, address: ServerAddress): boolean {
    return this.savedServers.some((server) => server.serverKey === serverKey && !sameServerAddress(server, address))
      || [...this.unsavedServerKeys].some(([key, pinned]) => pinned === serverKey && key !== serverAddressKey(address));
  }

  /**
   * Accepting an invitation that names the server's key: its sign-in at this
   * address expects that key instead of a pinned one, until it ends. This is
   * Remote pins are replaced only this way; a locally hosted instance can
   * also supply its key through the main process before a protected sign-in.
   */
  public expectInvitedServerKey(address: ServerAddress, serverKey: string): () => void {
    const key = serverAddressKey(address);
    this.invitedServerKeys.set(key, serverKey);
    return () => {
      if (this.invitedServerKeys.get(key) === serverKey) this.invitedServerKeys.delete(key);
    };
  }

  /**
   * Accepting an owner link (`monky create`, owner-claim): the sign-in at this
   * address carries its one-time claim, until it ends. The claim is never saved.
   */
  public expectOwnerClaim(address: ServerAddress, ownerClaim: string): () => void {
    const key = serverAddressKey(address);
    this.ownerClaims.set(key, ownerClaim);
    return () => {
      if (this.ownerClaims.get(key) === ownerClaim) this.ownerClaims.delete(key);
    };
  }

  public ownerClaimFor(address: ServerAddress): string | undefined {
    return this.ownerClaims.get(serverAddressKey(address));
  }

  /**
   * Pins the key a protected sign-in at this address just used. A server not
   * saved yet (an invitation being accepted) keeps it until it is saved.
   */
  public pinServerKey(address: ServerAddress, serverKey: string): void {
    const key = serverAddressKey(address);
    this.invitedServerKeys.delete(key);
    const server = this.findSavedServer(address);
    if (!server) {
      this.unsavedServerKeys.set(key, serverKey);
      return;
    }
    if (server.serverKey === serverKey) return;
    clientLog.info('STORE', `Pinning the server key of ${server.host}:${server.port}`, { replaced: Boolean(server.serverKey) });
    server.serverKey = serverKey;
    this.saveSavedServers();
    appEvents.emit('connection.saved_servers_changed');
  }

  /**
   * "Add address": another address of the same saved server, which signs in
   * bound to the key that server pinned. A key presented at a new address is
   * otherwise refused when another saved server pinned it.
   */
  public addServerAddress(source: SavedServer, address: ServerAddress): SavedServer | null {
    if (this.findSavedServer(address)) return null;
    const added: SavedServer = {
      host: address.host,
      port: address.port,
      name: source.name,
      lastConnected: source.lastConnected,
      ...(source.password !== undefined ? { password: source.password } : {}),
      ...(source.iconUrl !== undefined ? { iconUrl: source.iconUrl } : {}),
      ...(source.serverId !== undefined ? { serverId: source.serverId } : {}),
    };
    this.unsavedServerKeys.delete(serverAddressKey(address));
    if (source.serverKey) this.unsavedServerKeys.set(serverAddressKey(address), source.serverKey);
    this.addSavedServer(added);
    return this.findSavedServer(address) ?? null;
  }

  public invalidateSavedServerIdentity(host: string, port: number): void {
    const server = this.findSavedServer({ host, port });
    if (!server) return;
    delete server.serverId;
    this.clearServerAutoEntry(server);
    this.saveSavedServers();
    appEvents.emit('connection.saved_servers_changed');
  }

  /**
   * Keeps "Meus Servidores" in step when the owner renames a server they host
   * from the app: that list has its own copy of the name (#85).
   */
  public renameCreatedServerByPort(port: number, name: string): void {
    if (!name) return;
    const server = this.createdServers.find((s) => s.port === port);
    if (!server || server.name === name) return;
    server.name = name;
    try {
      accountStorage.setItem('monky_created_servers', JSON.stringify(this.createdServers));
    } catch (e) {}
  }

  public updateSavedServer(oldHost: string, oldPort: number, updated: SavedServer): void {
    updated.secure = updated.secure || undefined;
    setServerTransport({ host: oldHost, port: oldPort }, false);
    setServerTransport(updated, updated.secure === true);
    const idx = this.savedServers.findIndex((s) => sameServerAddress(s, { host: oldHost, port: oldPort }));
    if (idx >= 0) {
      // Editing the entry keeps its pin: a server that moved signs in as before, any other is refused.
      updated.serverKey = this.savedServers[idx].serverKey;
      if (sameServerAddress(this.savedServers[idx], updated)) {
        updated.serverId = this.savedServers[idx].serverId;
      } else {
        delete updated.serverId;
      }
      this.savedServers[idx] = updated;
      try {
        favoritesStore.moveServer({ host: oldHost, port: oldPort }, updated);
      } catch (error: unknown) {
        clientLog.warn('STORE', 'Could not move the saved server favorite after editing its address', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.syncSavedServerFavorites();
    this.replaceServerReference(oldHost, oldPort, updated.host, updated.port);
    this.syncRailLayoutWithSavedServers();
    this.saveSavedServers();
    appEvents.emit('connection.saved_servers_changed');
  }

  public loadRailLayout(): void {
    try {
      const raw = accountStorage.getItem(ConnectionStore.RAIL_LAYOUT_STORAGE_KEY);
      if (!raw) {
        this.railLayout = [];
      } else {
        const parsed = JSON.parse(raw);
        this.railLayout = Array.isArray(parsed)
          ? parsed
            .map((node) => this.parseRailNode(node))
            .filter((node): node is RailNode => node !== null)
          : [];
      }
    } catch (e) {
      this.railLayout = [];
    }

    this.syncRailLayoutWithSavedServers();
  }

  public saveRailLayout(): void {
    this.dissolveSmallFolders();
    try {
      accountStorage.setItem(ConnectionStore.RAIL_LAYOUT_STORAGE_KEY, JSON.stringify(this.railLayout));
    } catch (e) {}
  }

  public moveRailNode(fromIndex: number, toIndex: number): void {
    if (fromIndex < 0 || fromIndex >= this.railLayout.length) return;
    const boundedTarget = Math.max(0, Math.min(toIndex, this.railLayout.length));
    const [node] = this.railLayout.splice(fromIndex, 1);
    if (!node) return;
    const adjustedTarget = fromIndex < boundedTarget ? boundedTarget - 1 : boundedTarget;
    this.railLayout.splice(adjustedTarget, 0, node);
    this.saveRailLayout();
    appEvents.emit('connection.saved_servers_changed');
  }

  /**
   * Dropping one server on another groups them, as in Discord: on a loose
   * server a new folder takes its place; on a server already in a folder the
   * dragged one joins that folder right after it. Returns the folder id.
   */
  public groupServers(target: { host: string; port: number }, dragged: { host: string; port: number }): string | null {
    const targetKey = this.serverKey(target.host, target.port);
    if (targetKey === this.serverKey(dragged.host, dragged.port)) return null;
    if (!this.savedServers.some((server) => this.serverKey(server.host, server.port) === targetKey)) return null;
    const existingFolder = this.getFolderIdForServer(target.host, target.port);
    if (existingFolder) {
      const folder = this.findFolder(existingFolder);
      const index = folder?.children.findIndex((child) => this.serverKey(child.host, child.port) === targetKey) ?? -1;
      this.moveServerToFolder(dragged.host, dragged.port, existingFolder, index + 1);
      return existingFolder;
    }
    const removal = this.removeServerNode(dragged.host, dragged.port);
    const draggedNode: RailServerNode = removal?.node ?? { type: 'server', host: dragged.host, port: dragged.port };
    const targetIndex = this.railLayout.findIndex((node) => node.type === 'server' && this.serverKey(node.host, node.port) === targetKey);
    if (targetIndex < 0) {
      this.syncRailLayoutWithSavedServers();
      appEvents.emit('connection.saved_servers_changed');
      return null;
    }
    const id = `folder_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.railLayout.splice(targetIndex, 1, {
      type: 'folder', id, name: '', collapsed: false,
      children: [{ type: 'server', host: target.host, port: target.port }, draggedNode],
    });
    this.saveRailLayout();
    appEvents.emit('connection.saved_servers_changed');
    return id;
  }

  public updateFolder(folderId: string, changes: { name?: string; color?: string | null }): void {
    const folder = this.findFolder(folderId);
    if (!folder) return;
    if (changes.name !== undefined) folder.name = changes.name.trim().slice(0, MAX_FOLDER_NAME_LENGTH);
    if (changes.color !== undefined) {
      const color = changes.color?.toLowerCase();
      if (!color || color === DEFAULT_FOLDER_COLOR) delete folder.color;
      else if (FOLDER_COLOR.test(color)) folder.color = color;
    }
    this.saveRailLayout();
    appEvents.emit('connection.saved_servers_changed');
  }

  public collapseAllFolders(): void {
    let changed = false;
    for (const node of this.railLayout) {
      if (node.type === 'folder' && !node.collapsed) {
        node.collapsed = true;
        changed = true;
      }
    }
    if (!changed) return;
    this.saveRailLayout();
    appEvents.emit('connection.saved_servers_changed');
  }

  public findFolder(folderId: string): RailFolderNode | undefined {
    return this.railLayout.find((node): node is RailFolderNode => node.type === 'folder' && node.id === folderId);
  }

  /** A folder only groups: with fewer than two servers it gives way to them. */
  private dissolveSmallFolders(): void {
    for (let index = this.railLayout.length - 1; index >= 0; index--) {
      const node = this.railLayout[index];
      if (node.type === 'folder' && node.children.length < 2) this.railLayout.splice(index, 1, ...node.children);
    }
  }

  public deleteFolder(folderId: string): void {
    const folderIndex = this.railLayout.findIndex(
      (node) => node.type === 'folder' && node.id === folderId
    );
    if (folderIndex < 0) return;
    const folder = this.railLayout[folderIndex];
    if (!folder || folder.type !== 'folder') return;
    this.railLayout.splice(folderIndex, 1, ...folder.children);
    this.saveRailLayout();
    appEvents.emit('connection.saved_servers_changed');
  }

  public moveServerToFolder(host: string, port: number, folderId: string | null, index?: number): void {
    const server = this.findSavedServer({ host, port });
    if (!server) return;

    const removal = this.removeServerNode(host, port);
    const node: RailServerNode = removal?.node ?? { type: 'server', host, port };

    if (folderId === null) {
      let targetIndex = typeof index === 'number' ? index : this.railLayout.length;
      if (removal?.source === 'root' && removal.index < targetIndex) {
        targetIndex -= 1;
      }
      const boundedIndex = Math.max(0, Math.min(targetIndex, this.railLayout.length));
      this.railLayout.splice(boundedIndex, 0, node);
    } else {
      const folder = this.railLayout.find(
        (item): item is RailFolderNode => item.type === 'folder' && item.id === folderId
      );
      if (!folder) {
        this.syncRailLayoutWithSavedServers();
        appEvents.emit('connection.saved_servers_changed');
        return;
      }
      let targetIndex = typeof index === 'number' ? index : folder.children.length;
      if (
        removal?.source === 'folder' &&
        removal.folderId === folderId &&
        removal.index < targetIndex
      ) {
        targetIndex -= 1;
      }
      const boundedIndex = Math.max(0, Math.min(targetIndex, folder.children.length));
      folder.children.splice(boundedIndex, 0, node);
    }

    this.saveRailLayout();
    appEvents.emit('connection.saved_servers_changed');
  }

  public toggleFolderCollapsed(folderId: string): void {
    const folder = this.railLayout.find(
      (node): node is RailFolderNode => node.type === 'folder' && node.id === folderId
    );
    if (!folder) return;
    folder.collapsed = !folder.collapsed;
    this.saveRailLayout();
    appEvents.emit('connection.saved_servers_changed');
  }

  public getOrderedServers(): SavedServer[] {
    const byKey = new Map(this.savedServers.map((server) => [this.serverKey(server.host, server.port), server]));
    const ordered: SavedServer[] = [];

    for (const node of this.railLayout) {
      if (node.type === 'server') {
        const server = byKey.get(this.serverKey(node.host, node.port));
        if (server) ordered.push(server);
        continue;
      }

      for (const child of node.children) {
        const server = byKey.get(this.serverKey(child.host, child.port));
        if (server) ordered.push(server);
      }
    }

    return ordered;
  }

  public getFolderIdForServer(host: string, port: number): string | null {
    const key = this.serverKey(host, port);
    for (const node of this.railLayout) {
      if (node.type !== 'folder') continue;
      if (node.children.some((child) => this.serverKey(child.host, child.port) === key)) {
        return node.id;
      }
    }
    return null;
  }

  public loadCreatedServers(): void {
    try {
      const raw = accountStorage.getItem('monky_created_servers');
      if (!raw) {
        this.createdServers = [];
        return;
      }

      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        this.createdServers = [];
        return;
      }

      this.createdServers = parsed
        .filter((server): server is CreatedServer => (
          !!server &&
          typeof server.id === 'string' &&
          typeof server.name === 'string' &&
          typeof server.port === 'number' &&
          typeof server.voiceChannel === 'string' &&
          typeof server.textChannel === 'string' &&
          typeof server.createdAt === 'number' &&
          typeof server.lastStarted === 'number'
        ))
        .map((server) => {
          if (server.trustedProxies === undefined) return server;
          const list = server.trustedProxies;
          const valid = Array.isArray(list) && list.every((entry) => typeof entry === 'string') && parseTrustedProxies(list).ok;
          return valid ? server : { ...server, trustedProxies: undefined };
        })
        .sort((a, b) => b.lastStarted - a.lastStarted)
        .slice(0, 10);
      this.separateCreatedServerPorts();
    } catch (e) {
      this.createdServers = [];
    }
  }

  /**
   * Older versions always offered port 3000, so two servers created here could
   * share it and overwrite each other's entry in the server list. The one
   * started most recently keeps the port; the others move to the next free
   * one. Their data is untouched: it lives in a folder named after the id.
   */
  private separateCreatedServerPorts(): void {
    const taken = new Set<number>();
    let changed = false;
    for (const server of this.createdServers) {
      if (!taken.has(server.port)) {
        taken.add(server.port);
        continue;
      }
      const port = this.nextFreeLocalPort(server.port + 1, taken);
      clientLog.info('STORE', `Moving created server ${server.id} from port ${server.port} to ${port}: the port was shared`);
      server.port = port;
      taken.add(port);
      changed = true;
    }
    if (!changed) return;
    try {
      accountStorage.setItem('monky_created_servers', JSON.stringify(this.createdServers));
    } catch (e) {}
  }

  /**
   * First port from ``preferred`` up not used by one of the user's servers nor
   * by another saved server on this machine.
   */
  public nextFreeLocalPort(preferred: number = 3000, extra: ReadonlySet<number> = new Set()): number {
    const used = new Set<number>(extra);
    for (const server of this.createdServers) used.add(server.port);
    for (const server of this.savedServers) {
      if (isLoopbackHost(server.host)) used.add(server.port);
    }
    for (let port = Math.max(LIMITS.MIN_PORT, preferred); port <= LIMITS.MAX_PORT; port++) {
      if (!used.has(port)) return port;
    }
    for (let port = LIMITS.MIN_PORT; port < preferred; port++) {
      if (!used.has(port)) return port;
    }
    return preferred;
  }

  /** Another of the user's servers already configured on ``port``, if any. */
  public createdServerOnPort(port: number, exceptId?: string): CreatedServer | undefined {
    return this.createdServers.find((server) => server.port === port && server.id !== exceptId);
  }

  public saveCreatedServer(server: CreatedServer): void {
    const existingIdx = this.createdServers.findIndex((s) => s.id === server.id);
    if (existingIdx >= 0) {
      const existing = this.createdServers[existingIdx];
      this.createdServers[existingIdx] = {
        ...existing,
        ...server,
        createdAt: existing.createdAt || server.createdAt,
      };
    } else {
      this.createdServers.unshift(server);
    }

    this.createdServers.sort((a, b) => b.lastStarted - a.lastStarted);
    this.createdServers = this.createdServers.slice(0, 10);

    try {
      accountStorage.setItem('monky_created_servers', JSON.stringify(this.createdServers));
    } catch (e) {}
    this.syncCreatedServersIntoSavedServers();
  }

  public removeCreatedServer(id: string): void {
    this.createdServers = this.createdServers.filter((s) => s.id !== id);
    try {
      accountStorage.setItem('monky_created_servers', JSON.stringify(this.createdServers));
    } catch (e) {}
  }

  public setIdentity(identity: { publicKey: string; clientId: string; guest?: boolean; nickname?: string } | null): void {
    const guest = identity?.guest === true;
    if (guest !== this.guest) this.switchAccountStorage(guest, identity?.nickname);
    clientLog.info('IDENTITY', `Identity ${identity ? 'set' : 'cleared'}`);
    this.publicKey = identity?.publicKey || '';
    this.clientId = identity?.clientId || '';
    this.hasIdentity = !!identity;
  }

  /**
   * A guest starts with nothing this device saved and keeps what it adds in
   * memory only (`utils/accountStorage.ts`); leaving guest mode brings back
   * what is saved here. The guest's name is its first profile.
   */
  private switchAccountStorage(guest: boolean, nickname?: string): void {
    for (const server of this.savedServers) setServerTransport(server, false);
    this.unsavedServerKeys.clear();
    setGuestStorage(guest);
    this.guest = guest;
    if (guest && nickname) accountStorage.setItem('monky_nickname', nickname);
    favoritesStore.load();
    settingsStore.useGuestAccount(guest);
    this.loadAccountData();
    appEvents.emit('connection.saved_servers_changed');
  }

  /**
   * Logout: forgets every saved and created server (with their passwords), the
   * rail layout and the profile. Server favorites and automatic entry are
   * reconciled against the now empty list, so no ghosts survive.
   */
  public clearAccountData(): void {
    for (const server of this.savedServers) setServerTransport(server, false);
    this.savedServers = [];
    this.createdServers = [];
    this.railLayout = [];
    this.savedNickname = '';
    this.savedAvatarBase64 = '';
    this.syncSavedServerFavorites();
    for (const key of [
      ConnectionStore.SAVED_SERVERS_STORAGE_KEY,
      ConnectionStore.RAIL_LAYOUT_STORAGE_KEY,
      'monky_created_servers',
      'monky_nickname',
      'monky_avatar',
      'monky_profile_at',
    ]) {
      try {
        accountStorage.removeItem(key);
      } catch (e) {}
    }
    appEvents.emit('connection.saved_servers_changed');
  }

  private saveSavedServers(): void {
    try {
      accountStorage.setItem(ConnectionStore.SAVED_SERVERS_STORAGE_KEY, JSON.stringify(this.savedServers));
    } catch (e) {}
  }

  private syncSavedServerFavorites(): void {
    try {
      favoritesStore.retainSavedServers(this.savedServers);
    } catch (error: unknown) {
      clientLog.warn('STORE', 'Could not reconcile saved server favorites', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      // A changed endpoint requires a new opt-in; a name/icon edit does not.
      settingsStore.retainAutoEntryServers(this.savedServers);
    } catch (error: unknown) {
      clientLog.warn('STORE', 'Could not reconcile automatic-entry servers', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private clearServerAutoEntry(server: SavedServer): void {
    try {
      settingsStore.setServerAutoEntry(server, false);
    } catch (error: unknown) {
      clientLog.warn('STORE', 'Could not disable automatic entry after the server identity changed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private parseRailNode(node: unknown): RailNode | null {
    if (!node || typeof node !== 'object') return null;
    const candidate = node as Partial<RailNode>;

    if (candidate.type === 'server' && typeof candidate.host === 'string' && typeof candidate.port === 'number') {
      return {
        type: 'server',
        host: candidate.host,
        port: candidate.port,
      };
    }

    if (
      candidate.type === 'folder' &&
      typeof candidate.id === 'string' &&
      typeof candidate.name === 'string' &&
      typeof candidate.collapsed === 'boolean' &&
      Array.isArray(candidate.children)
    ) {
      return {
        type: 'folder',
        id: candidate.id,
        name: candidate.name.slice(0, MAX_FOLDER_NAME_LENGTH),
        ...(typeof candidate.color === 'string' && FOLDER_COLOR.test(candidate.color) ? { color: candidate.color.toLowerCase() } : {}),
        collapsed: candidate.collapsed,
        children: candidate.children
          .map((child) => this.parseRailNode(child))
          .filter((child): child is RailServerNode => child !== null && child.type === 'server'),
      };
    }

    return null;
  }

  private syncRailLayoutWithSavedServers(persist: boolean = true): void {
    const savedByKey = new Map(
      this.savedServers.map((server) => [this.serverKey(server.host, server.port), server])
    );
    const seen = new Set<string>();
    const nextLayout: RailNode[] = [];

    for (const node of this.railLayout) {
      if (node.type === 'server') {
        const key = this.serverKey(node.host, node.port);
        if (!savedByKey.has(key) || seen.has(key)) continue;
        nextLayout.push({ type: 'server', host: node.host, port: node.port });
        seen.add(key);
        continue;
      }

      const nextChildren: RailServerNode[] = [];
      for (const child of node.children) {
        const key = this.serverKey(child.host, child.port);
        if (!savedByKey.has(key) || seen.has(key)) continue;
        nextChildren.push({ type: 'server', host: child.host, port: child.port });
        seen.add(key);
      }

      if (nextChildren.length < 2) {
        nextLayout.push(...nextChildren);
        continue;
      }
      nextLayout.push({
        type: 'folder',
        id: node.id,
        name: node.name.trim(),
        ...(node.color ? { color: node.color } : {}),
        collapsed: node.collapsed,
        children: nextChildren,
      });
    }

    for (const server of this.savedServers) {
      const key = this.serverKey(server.host, server.port);
      if (seen.has(key)) continue;
      nextLayout.push({ type: 'server', host: server.host, port: server.port });
    }

    this.railLayout = nextLayout;
    if (persist) this.saveRailLayout();
  }

  private syncCreatedServersIntoSavedServers(persist: boolean = true): void {
    let changed = false;
    for (const server of this.createdServers) {
      const existing = this.findSavedServer({ host: '127.0.0.1', port: server.port });
      if (!existing) {
        this.savedServers.push({
          host: '127.0.0.1',
          port: server.port,
          name: server.name,
          password: server.password,
          lastConnected: server.lastStarted || server.createdAt || Date.now(),
        });
        changed = true;
        continue;
      }
      if (existing.name !== server.name || existing.password !== server.password) {
        existing.name = server.name;
        existing.password = server.password;
        changed = true;
      }
    }
    if (!changed) {
      this.syncRailLayoutWithSavedServers(persist);
      return;
    }
    this.savedServers.sort((a, b) => b.lastConnected - a.lastConnected);
    this.syncSavedServerFavorites();
    this.syncRailLayoutWithSavedServers(persist);
    if (persist) {
      this.saveSavedServers();
      appEvents.emit('connection.saved_servers_changed');
    }
  }

  private replaceServerReference(oldHost: string, oldPort: number, newHost: string, newPort: number): void {
    const oldKey = this.serverKey(oldHost, oldPort);
    for (const node of this.railLayout) {
      if (node.type === 'server') {
        if (this.serverKey(node.host, node.port) !== oldKey) continue;
        node.host = newHost;
        node.port = newPort;
        continue;
      }

      for (const child of node.children) {
        if (this.serverKey(child.host, child.port) !== oldKey) continue;
        child.host = newHost;
        child.port = newPort;
      }
    }
  }

  private removeServerNode(host: string, port: number): {
    node: RailServerNode;
    source: 'root' | 'folder';
    index: number;
    folderId?: string;
  } | null {
    const key = this.serverKey(host, port);

    for (let i = 0; i < this.railLayout.length; i += 1) {
      const node = this.railLayout[i];
      if (node.type === 'server' && this.serverKey(node.host, node.port) === key) {
        const [removed] = this.railLayout.splice(i, 1);
        if (!removed || removed.type !== 'server') return null;
        return { node: removed, source: 'root', index: i };
      }

      if (node.type !== 'folder') continue;
      const childIndex = node.children.findIndex(
        (child) => this.serverKey(child.host, child.port) === key
      );
      if (childIndex < 0) continue;
      const [removed] = node.children.splice(childIndex, 1);
      if (!removed) return null;
      return { node: removed, source: 'folder', index: childIndex, folderId: node.id };
    }

    return null;
  }

  private serverKey(host: string, port: number): string {
    return serverAddressKey({ host, port });
  }
}

export const connectionStore = new ConnectionStore();
