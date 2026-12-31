import {
  MessageType, Permission, botScreenListResultSchema, botScreenRemovedSchema, botScreenSchema,
  botStorageInfoSchema, botStorageLevelEventSchema,
  type BotDeviceStorageDecision, type BotDeviceStorageEntry, type BotDeviceStorageGrant, type BotDeviceStorageScope, type BotLocale,
  type BotScreen, type BotScreenAction, type BotScreenBeforeCloseReason, type BotScreenCloseReason, type BotScreenRemoved,
  type BotStorageUsage, type NativeScreenSource,
} from '@monky/shared';
import {
  BotScreenList, EventBus, MINIAPP_DOCUMENTS, MiniappSession, botDeviceStorageScope, botScreenPlatformReason, miniappDocument, randomId,
  type MiniappBridgeSource, type MiniappStorageAccess,
} from '@monky/client-core';
import type { MobileSession } from '../monky';

/** What a miniapp needs of a server. */
export type MiniappServer = Pick<MobileSession, 'key' | 'client' | 'events' | 'bus' | 'stores' | 'iceServers'>;

/** This phone's place in a voice room: a miniapp belongs to it and ends with it. */
export interface MiniappRoom {
  session: MiniappServer;
  channelId: string;
  sessionId: string;
}

/** Another person's browser miniapp, watched over this phone's call. */
export interface MiniappBroadcast {
  /** Follows the broadcast and the call; null while the call's media is being connected again. */
  sync(source: NativeScreenSource | null, mode: 'p2p' | 'sfu' | null): void;
  close(): void;
}

export interface MiniappBroadcastEvents {
  onStream(stream: MediaStream | null): void;
  /** The person hosting it stopped: `error` null; anything else failed. */
  onStopped(error: unknown): void;
}

/** What only the phone can do, or what its screens say. */
export interface MiniappsHost {
  bridge: MiniappBridgeSource;
  /** The server this phone's call is on. */
  session(): MiniappServer | null;
  /** Null until the server admitted this phone to the room. */
  room(session: MiniappServer): MiniappRoom | null;
  /** How the call carries media now; null while it reconnects. */
  media(): 'p2p' | 'sfu' | null;
  locale(): BotLocale;
  /** How loud a bot's miniapps play, 1 as they came. */
  volume(botId: string): number;
  storageEntry(scope: BotDeviceStorageScope): Promise<BotDeviceStorageEntry>;
  openStorage(choice?: { scope: BotDeviceStorageScope; grant: BotDeviceStorageGrant }): Promise<MiniappStorageAccess & { release: () => void }>;
  onStorageChanged(listener: (scopeId: string) => void): () => void;
  watch(room: MiniappRoom, screen: BrowserScreen, events: MiniappBroadcastEvents): MiniappBroadcast;
  /** A bot, or someone's browser, put a miniapp in the room; `disappeared` when it left it. */
  appeared(screen: BotScreen): void;
  disappeared(): void;
  /** Tells the person: an operation's error, or one of the miniapps' own problems. */
  failed(problem: 'action' | 'open' | 'permission' | 'broadcast' | 'limit', error?: unknown): void;
  /** Someone else ended a miniapp this person had open. */
  ended(title: string): void;
  warn(message: string, error: unknown): void;
}

type BrowserScreen = Extract<BotScreen, { kind: 'browser' }>;

export interface MiniappStorageOffer {
  scope: BotDeviceStorageScope;
  decision: BotDeviceStorageDecision;
  maxBytes: number;
}

/** A miniapp waiting for the person to agree to open it. */
export interface MiniappReview {
  readonly screen: BotScreen;
  readonly offer: MiniappStorageOffer | null;
  /** What the bot already keeps on the server, when it may. */
  readonly serverStorage: BotStorageUsage | null;
}

/** One open miniapp. */
export interface MiniappView {
  /** Of this opening: the same miniapp opened again is another view. */
  readonly id: string;
  readonly room: MiniappRoom;
  screen: BotScreen;
  /** The bot's page, running in a WebView; null for a browser miniapp, which arrives as video. */
  readonly page: MiniappPageView | null;
  stream: MediaStream | null;
  /** A close this person asked for, waiting for the miniapp's own answer. */
  confirming: BotScreenBeforeCloseReason | null;
  /** Hidden and silent, finishing its onClose. */
  retiring: boolean;
  deviceStorage: BotStorageUsage | null;
  serverStorage: BotStorageUsage | null;
}

export interface MiniappPageView {
  readonly document: string;
  readonly session: MiniappSession;
  /** Set by the WebView that shows the page: hands it a message. */
  post: ((message: object) => void) | null;
}

interface Resources {
  release(): void;
}

class PhoneScreenList extends BotScreenList {
  onChange: (removed?: BotScreenRemoved) => void = () => {};
  protected override changed(_channelId: string | null, removed?: BotScreenRemoved): void {
    this.onChange(removed);
  }
}

/**
 * The miniapps of this phone's call: which ones exist in the room, which ones are open here and what each may do.
 * The desktop's rules (BotScreenView, BotScreenDock and bindBotScreenEvents) without its stage: one miniapp takes the
 * whole screen and can be put aside, still running, while the person goes elsewhere.
 */
export class Miniapps {
  readonly bus = new EventBus<{ changed: void }>();
  /** The view in front, over the whole app. */
  shown: MiniappView | null = null;
  review: MiniappReview | null = null;
  /** The miniapp whose permissions are being prepared. */
  preparing: string | null = null;
  /** What the person declined to open, so its card says so. */
  declined: string | null = null;
  /** The list of the room could not be read. */
  loadFailed = false;

  private readonly host: MiniappsHost;
  private readonly list = new PhoneScreenList();
  private readonly views = new Map<string, MiniappView>();
  private readonly resources = new Map<string, Resources>();
  private readonly broadcasts = new Map<string, MiniappBroadcast>();
  private room: MiniappRoom | null = null;
  private connectionId: string | null = null;
  private bound: MiniappServer | null = null;
  private unbind: () => void = () => {};
  private foreground = true;
  /** Moves with every room, so whatever was asked for another one is dropped. */
  private generation = 0;
  private loading: string | null = null;
  private loadAgain = false;
  private action: { view: string; requestId: string } | null = null;
  private readonly endings = new Map<string, string>();

  constructor(host: MiniappsHost) {
    this.host = host;
    this.list.onChange = removed => this.listChanged(removed);
    host.onStorageChanged(scopeId => {
      for (const view of this.views.values()) view.page?.session.storageChanged(scopeId);
    });
  }

  // ------------------------------------------------------------- the room

  /** The call, its server or this person's place in it may have changed. */
  sync(): void {
    const session = this.host.session();
    if (session !== this.bound) this.bind(session);
    const room = session ? this.host.room(session) : null;
    const connectionId = room?.session.client.getConnectionId() ?? null;
    if (room?.session === this.room?.session && room?.channelId === this.room?.channelId
      && room?.sessionId === this.room?.sessionId && connectionId === this.connectionId) {
      for (const view of this.views.values()) this.followBroadcast(view);
      return;
    }
    this.leaveRoom();
    this.room = room;
    this.connectionId = connectionId;
    if (room) void this.load();
    this.changed();
  }

  private bind(session: MiniappServer | null): void {
    this.unbind();
    this.bound = session;
    this.unbind = () => {};
    if (!session) return;
    const { events, bus } = session;
    const sync = () => this.sync();
    const stops = [
      events.on('network.status', sync),
      events.on(`message.${MessageType.BOT_SCREEN_SNAPSHOT}`, payload => this.snapshot(payload)),
      events.on(`message.${MessageType.BOT_SCREEN_REMOVED}`, payload => this.removed(payload)),
      events.on(`message.${MessageType.BOT_STORAGE_LEVEL}`, payload => this.storageLevel(payload)),
      bus.on('participants.updated', sync),
      bus.on('server.updated', sync),
      // Whether this person may still act or end is drawn from the roles.
      bus.on('server.roles_updated', () => { this.sync(); this.changed(); }),
    ];
    this.unbind = () => stops.forEach(stop => stop());
  }

  /** Nothing of a room outlives it: leaving, being removed and losing the connection all end here. */
  private leaveRoom(): void {
    this.generation++;
    const client = this.room?.session.client;
    if (this.loading) client?.cancelRequest(this.loading);
    for (const requestId of this.endings.values()) client?.cancelRequest(requestId);
    this.loading = null;
    this.loadAgain = false;
    this.loadFailed = false;
    this.endings.clear();
    this.preparing = null;
    this.review = null;
    this.declined = null;
    for (const view of [...this.views.values()]) this.retire(view, 'revoked');
    this.room = null;
    this.connectionId = null;
    this.list.clear();
  }

  /** Asks for the room's list again, after it could not be read. */
  retry(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const { room, generation } = this;
    if (!room) return;
    if (this.loading) {
      this.loadAgain = true;
      return;
    }
    const version = this.list.version;
    const requestId = randomId();
    this.loading = requestId;
    try {
      const result = botScreenListResultSchema.parse(await room.session.client.sendRequest<unknown>(
        MessageType.BOT_SCREEN_LIST, { channelId: room.channelId }, requestId,
      ));
      if (generation !== this.generation || result.channelId !== room.channelId) return;
      // A miniapp announced meanwhile may be newer than this answer: ask again instead of going back.
      if (version !== this.list.version) this.loadAgain = true;
      else {
        this.loadFailed = false;
        this.list.replace(room.channelId, result.screens);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.host.warn('Could not load the miniapps of the room', error);
      this.loadFailed = true;
      this.changed();
    } finally {
      if (this.loading === requestId) {
        this.loading = null;
        const again = this.loadAgain;
        this.loadAgain = false;
        if (again) void this.load();
      }
    }
  }

  private snapshot(payload: unknown): void {
    const parsed = botScreenSchema.safeParse(payload);
    if (!parsed.success || !this.room || parsed.data.channelId !== this.room.channelId) return;
    const previous = this.list.get(parsed.data.id);
    this.list.upsert(parsed.data);
    if (this.list.get(parsed.data.id) === parsed.data && previous?.instanceId !== parsed.data.instanceId) this.host.appeared(parsed.data);
  }

  private removed(payload: unknown): void {
    const parsed = botScreenRemovedSchema.safeParse(payload);
    if (!parsed.success || !this.room || parsed.data.channelId !== this.room.channelId) return;
    const known = this.list.get(parsed.data.id)?.instanceId === parsed.data.instanceId;
    this.list.remove(parsed.data);
    if (known && parsed.data.reason !== 'view_revoked') this.host.disappeared();
  }

  /** Brings the open views in line with the room: an instance that is gone takes its view along. */
  private listChanged(removed?: BotScreenRemoved): void {
    for (const view of [...this.views.values()]) {
      if (view.retiring) continue;
      const current = this.list.get(view.screen.id);
      if (current?.instanceId === view.screen.instanceId) {
        view.screen = current;
        view.page?.session.update(current);
        this.followBroadcast(view);
        continue;
      }
      const mine = removed?.instanceId === view.screen.instanceId ? removed : undefined;
      const ending = this.endings.has(view.screen.instanceId);
      if (mine?.reason === 'ended' && !ending) this.host.ended(view.screen.title);
      this.retire(view, mine?.reason === 'view_revoked' ? 'revoked'
        : mine?.reason === 'ended' && ending && mine.endedByUserId === this.userId ? 'end' : 'ended');
    }
    if (this.review && !this.sameContent(this.review.screen)) this.review = null;
    if (this.declined && !this.screens().some(screen => screen.instanceId === this.declined)) this.declined = null;
    this.changed();
  }

  private get userId(): string | undefined {
    return this.room?.session.stores.server.currentUser?.id;
  }

  // ------------------------------------------------------------- what the screens show

  screens(): BotScreen[] {
    return this.room ? this.list.list(this.room.channelId) : [];
  }

  /** Every view that still runs, the ones finishing included: all of them must stay mounted. */
  running(): MiniappView[] {
    return [...this.views.values()];
  }

  viewOf(screen: BotScreen): MiniappView | undefined {
    return this.running().find(view => !view.retiring && view.screen.instanceId === screen.instanceId);
  }

  canEnd(screen: BotScreen): boolean {
    const server = this.room?.session.stores.server;
    if (!server || !this.userId) return false;
    return (screen.kind === 'browser' ? screen.hostSessionId === this.room?.sessionId : screen.creatorUserId === this.userId)
      || server.isAdminMember(this.userId);
  }

  isEnding(screen: BotScreen): boolean {
    return this.endings.has(screen.instanceId);
  }

  // ------------------------------------------------------------- opening

  /** Opens a miniapp of the room, or brings it back when it is already open here. */
  async open(screen: BotScreen): Promise<void> {
    const open = this.viewOf(screen);
    if (open) return this.show(open);
    const { room, generation } = this;
    if (!room || this.preparing || this.review || this.list.get(screen.id)?.instanceId !== screen.instanceId) return;
    if (screen.kind === 'browser') return this.watch(room, screen);
    if (botScreenPlatformReason(screen, 'mobile')) return;
    if (this.running().filter(view => view.page && !view.retiring).length >= MINIAPP_DOCUMENTS) return this.host.failed('limit');
    this.preparing = screen.instanceId;
    this.declined = null;
    this.changed();
    const prepared = await this.prepareStorage(room, screen);
    if (generation !== this.generation || this.preparing !== screen.instanceId) return;
    this.preparing = null;
    if (this.sameContent(screen)) this.review = { screen, ...prepared };
    this.changed();
  }

  /** Only bots the administrator allowed may ask; anything unexpected opens the miniapp without storage. */
  private async prepareStorage(room: MiniappRoom, screen: BotScreen): Promise<Pick<MiniappReview, 'offer' | 'serverStorage'>> {
    const { client, stores: { server } } = room.session;
    if (!server.serverDetails?.protocol?.features.includes('bot-storage')) return { offer: null, serverStorage: null };
    let usage: BotStorageUsage | null = null;
    try {
      const info = botStorageInfoSchema.parse(await client.sendRequest<unknown>(MessageType.BOT_STORAGE_INFO_GET, { botId: screen.botId }));
      if (info.botId !== screen.botId) return { offer: null, serverStorage: null };
      usage = info.server?.granted ? info.server.usage : null;
      if (!info.device.granted) return { offer: null, serverStorage: usage };
      const scope = botDeviceStorageScope(
        server, client.getCurrentServerUrl(), screen.botId, server.knownMembers.get(screen.botId)?.nickname || screen.title,
      );
      if (!scope) return { offer: null, serverStorage: usage };
      const entry = await this.host.storageEntry(scope);
      return { offer: { scope, decision: entry.decision, maxBytes: entry.usage.maxBytes }, serverStorage: usage };
    } catch (error) {
      this.host.warn('Opening the miniapp without storage on this phone', error);
      return { offer: null, serverStorage: usage };
    }
  }

  /** What the person agreed to is this very page: another one needs another answer. */
  private sameContent(screen: BotScreen): boolean {
    const current = this.list.get(screen.id);
    return current !== undefined && current.instanceId === screen.instanceId && current.botId === screen.botId
      && current.html === screen.html && current.kind === screen.kind;
  }

  decline(): void {
    if (!this.review) return;
    this.declined = this.review.screen.instanceId;
    this.review = null;
    this.changed();
  }

  /** Every opening asks again; the only choice that lasts is "always" for the storage. */
  async accept(grant: BotDeviceStorageGrant): Promise<void> {
    const { review, room, generation } = this;
    if (!review || !room) return;
    this.review = null;
    this.preparing = review.screen.instanceId;
    this.changed();
    let storage: (MiniappStorageAccess & { release: () => void }) | null = null;
    try {
      storage = await this.host.openStorage(review.offer ? { scope: review.offer.scope, grant } : undefined);
      if (generation !== this.generation) return storage.release();
      if (!this.sameContent(review.screen)) throw new Error('The miniapp changed while its permissions were reviewed.');
      await this.openPage(room, review, storage);
    } catch (error) {
      storage?.release();
      if (generation !== this.generation) return;
      this.host.warn('Could not open the miniapp', error);
      this.host.failed('open');
    } finally {
      if (generation === this.generation && this.preparing === review.screen.instanceId) {
        this.preparing = null;
        this.changed();
      }
    }
  }

  private async openPage(room: MiniappRoom, review: MiniappReview, storage: MiniappStorageAccess & { release: () => void }): Promise<void> {
    // The same page, with the state it has by now.
    const screen = this.list.get(review.screen.id);
    const user = room.session.stores.server.currentUser;
    if (!screen || !user) throw new Error('The miniapp is no longer in the room.');
    // One finishing its onClose gives its place away, as on the desktop.
    const pages = this.running().filter(view => view.page);
    for (const view of pages.filter(entry => entry.retiring).slice(0, Math.max(0, pages.length + 1 - MINIAPP_DOCUMENTS))) this.destroy(view);

    const volume = this.host.volume(screen.botId);
    const session = new MiniappSession(screen, this.host.locale(), volume, this.foreground, {
      post: message => page.post?.(message),
      onAction: action => { void this.act(view, action); },
      onStorage: state => {
        view.deviceStorage = state.status === 'granted' ? state.usage : null;
        this.changed();
      },
      onClosed: () => this.destroy(view),
    });
    const page: MiniappPageView = {
      session, post: null,
      document: miniappDocument(screen, { id: user.id, nickname: user.nickname, locale: this.host.locale() }, this.host.bridge, volume, this.foreground),
    };
    const view: MiniappView = {
      id: randomId(), room, screen, page, stream: null, confirming: null, retiring: false, deviceStorage: null, serverStorage: review.serverStorage,
    };
    session.attachStorage(storage);
    if (review.offer) await session.refreshStorage();
    if (this.room !== room || !this.sameContent(screen)) {
      session.dispose();
      storage.release();
      return;
    }
    this.views.set(view.id, view);
    this.resources.set(view.id, { release: () => { session.dispose(); storage.release(); } });
    this.show(view);
  }

  private watch(room: MiniappRoom, screen: BrowserScreen): void {
    const view: MiniappView = {
      id: randomId(), room, screen, page: null, stream: null, confirming: null, retiring: false, deviceStorage: null, serverStorage: null,
    };
    const broadcast = this.host.watch(room, screen, {
      onStream: stream => {
        view.stream = stream;
        this.changed();
      },
      onStopped: error => {
        if (!this.views.has(view.id)) return;
        this.retire(view, error === null ? 'ended' : 'revoked');
        if (error !== null) this.host.failed('broadcast', error);
      },
    });
    this.views.set(view.id, view);
    this.broadcasts.set(view.id, broadcast);
    this.resources.set(view.id, { release: () => { this.broadcasts.delete(view.id); broadcast.close(); } });
    this.show(view);
    this.followBroadcast(view);
  }

  private followBroadcast(view: MiniappView): void {
    this.broadcasts.get(view.id)?.sync(view.screen.kind === 'browser' ? view.screen.broadcastSource : null, this.host.media());
  }

  // ------------------------------------------------------------- an open view

  show(view: MiniappView): void {
    if (view.retiring) return;
    this.shown = view;
    this.applyVisibility();
    this.changed();
  }

  /** Back to the app with the miniapp still running, as the desktop keeps it while its person browses elsewhere. */
  putAside(): void {
    this.shown = null;
    this.applyVisibility();
    this.changed();
  }

  /** The app left the screen or came back to it. */
  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    this.applyVisibility();
  }

  private applyVisibility(): void {
    for (const view of this.views.values()) view.page?.session.setVisible(this.foreground && view === this.shown);
  }

  applyVolumes(): void {
    for (const view of this.views.values()) if (!view.retiring) view.page?.session.setVolume(this.host.volume(view.screen.botId));
  }

  applyLocale(): void {
    for (const view of this.views.values()) view.page?.session.setLocale(this.host.locale());
  }

  /** **Leave miniapp**: only this person's view closes. Pressed again while the miniapp decides, it closes at once. */
  async leave(view: MiniappView): Promise<void> {
    if (view.retiring || view.confirming === 'end') return;
    if (view.confirming) return view.page?.session.forceClose();
    if (await this.confirmClose(view, 'leave')) this.retire(view, 'leave');
  }

  /** **End miniapp**: for everyone in the room. */
  async end(view: MiniappView): Promise<void> {
    const { room, generation } = this;
    const { id, instanceId } = view.screen;
    if (!room || view.retiring || view.confirming === 'leave' || this.endings.has(instanceId)) return;
    if (view.confirming) return view.page?.session.forceClose();
    if (!this.canEnd(view.screen)) return this.host.failed('permission');
    if (!await this.confirmClose(view, 'end') || generation !== this.generation || this.endings.has(instanceId)
      || !this.canEnd(view.screen) || this.list.get(id)?.instanceId !== instanceId) return;
    const requestId = randomId();
    this.endings.set(instanceId, requestId);
    this.changed();
    try {
      const removed = botScreenRemovedSchema.parse(await room.session.client.sendRequest<unknown>(
        MessageType.BOT_SCREEN_END, { id, instanceId }, requestId,
      ));
      if (generation !== this.generation) return;
      if (removed.id !== id || removed.instanceId !== instanceId || removed.channelId !== room.channelId || removed.reason !== 'ended') {
        throw new Error('The miniapp end response does not match the request.');
      }
      this.list.remove(removed);
    } catch (error) {
      if (generation !== this.generation) return;
      this.host.failed('action', error);
      void this.load();
    } finally {
      if (this.endings.get(instanceId) === requestId) {
        this.endings.delete(instanceId);
        this.changed();
      }
    }
  }

  /** Lets an onBeforeClose hook answer first. Revocations never come through here. */
  private async confirmClose(view: MiniappView, reason: BotScreenBeforeCloseReason): Promise<boolean> {
    const session = view.page?.session;
    if (!session?.asksBeforeClose) return true;
    view.confirming = reason;
    // The miniapp may ask its own question: it must be in sight.
    this.show(view);
    try {
      return await session.requestBeforeClose(reason) && !view.retiring && this.views.has(view.id);
    } finally {
      view.confirming = null;
      this.changed();
    }
  }

  private async act(view: MiniappView, action: BotScreenAction): Promise<void> {
    const { room, generation } = this;
    if (!room || view.retiring || this.action || this.endings.has(view.screen.instanceId)) return;
    if (!room.session.stores.server.hasPermission(Permission.USE_BOT_COMMANDS, room.channelId)) return this.host.failed('permission');
    const pending = { view: view.id, requestId: randomId() };
    this.action = pending;
    const current = () => generation === this.generation && this.action === pending;
    try {
      const screen = botScreenSchema.parse(await room.session.client.sendRequest<unknown>(MessageType.BOT_SCREEN_ACTION, action, pending.requestId));
      if (!current() || screen.id !== view.screen.id || screen.instanceId !== view.screen.instanceId || screen.botId !== view.screen.botId
        || screen.channelId !== room.channelId || this.list.get(screen.id)?.instanceId !== screen.instanceId) return;
      this.list.upsert(screen);
    } catch (error) {
      if (!current()) return;
      this.host.failed('action', error);
      void this.load();
    } finally {
      if (this.action === pending) this.action = null;
    }
  }

  private storageLevel(payload: unknown): void {
    const parsed = botStorageLevelEventSchema.safeParse(payload);
    if (!parsed.success) return;
    for (const view of this.views.values()) {
      if (view.serverStorage && view.screen.botId === parsed.data.botId) view.serverStorage = parsed.data.usage;
    }
    this.changed();
  }

  // ------------------------------------------------------------- the page

  pageConnected(view: MiniappView): void {
    view.page?.session.connect();
  }

  /** The page went elsewhere: what is there now gets nothing of this person's or of the bot's. */
  pageNavigated(view: MiniappView): void {
    if (view.page && !view.page.session.disconnect()) this.destroy(view);
  }

  /** The WebView's process died, or it could not show the page. */
  pageFailed(view: MiniappView, error: unknown): void {
    if (!this.views.has(view.id)) return;
    const { retiring } = view;
    this.destroy(view);
    if (retiring) return;
    this.host.warn('The miniapp page stopped', error);
    this.host.failed('open');
  }

  // ------------------------------------------------------------- closing

  /** Closes a view at once for its person; its page may run a little longer, hidden, only for its onClose. */
  private retire(view: MiniappView, reason: BotScreenCloseReason): void {
    if (view.retiring || !this.views.has(view.id)) return;
    if (this.action?.view === view.id) {
      view.room.session.client.cancelRequest(this.action.requestId);
      this.action = null;
    }
    const session = view.page?.session;
    session?.forceClose();
    view.retiring = true;
    if (this.shown === view) this.shown = null;
    if (session?.runsOnClose) session.close(reason);
    else this.destroy(view);
    this.changed();
  }

  private destroy(view: MiniappView): void {
    if (!this.views.delete(view.id)) return;
    view.retiring = true;
    if (view.page) view.page.post = null;
    if (this.shown === view) this.shown = null;
    if (this.action?.view === view.id) this.action = null;
    this.resources.get(view.id)?.release();
    this.resources.delete(view.id);
    this.changed();
  }

  private changed(): void {
    this.bus.emit('changed');
  }
}
