import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import {
  MessageType, createProtocolOffer, type IceServerConfig, type ProtocolFeature, type ProtocolOffer, type ServerInvite, type SoftMuteAction, type UserSummary,
} from '@monky/shared';
import {
  ChatStore, CommunityFeed, EventBus, ParticipantManager, ProtocolClient, adoptOwnPresence, signInPresence, ServerKeyPins, ServerStore, ServerTransports, bindBotCommandState, bindServerSessionState, coreText, findInviteAddress, inviteTargets,
  sameServerAddress, serverAddressKey, withDeafen, withMute,
  type ChatEvents, type LocalVoiceSwitches, type CoreLogger, type ParticipantEvents, type PinnedServer, type ProtocolClientEvents, type ProtocolClientHost,
  type CommunityStartNotice, type ServerAddress, type ServerStoreEvents, type SessionStores, type VoiceTransportEvents,
} from '@monky/client-core';
import { mobileLog } from '../platform/log';
import { deviceId, keyValueStorage, readJson, writeJson } from '../platform/storage';
import { signChallenge, type IdentityState } from '../platform/identity';
import { t } from '../i18n';
import { MobileCall, allowCallNotification, type CallEndReason } from './call/MobileCall';
import { keepOwnPresence, ownAvatar, ownPresence } from './ownProfile';
import { announceChatMessage } from './announcements';
import { chatSoundModeOf, preferences } from './preferences';
import { RailArrangement } from './railArrangement';
import { playCue } from './sounds';
import { bindVoiceActions } from './voiceActions';

/**
 * What this app announces to servers: only what its screens understand. The
 * server sends older clients the shapes they know, so leaving a feature out
 * degrades it gracefully instead of showing something half-drawn.
 */
export const MOBILE_PROTOCOL_FEATURES: readonly ProtocolFeature[] = [
  'message-length-setting', 'chat-delivery', 'role-deny', 'role-grants', 'channel-tree-order', 'voice-user-limit',
  'afk-channel', 'user-brb', 'custom-status', 'feature-unavailable', 'server-key-auth', 'identity-sessions',
  'identity-bans', 'dm-relay', 'screen-shares-8', 'chat-blocks', 'message-delete-undo', 'message-search', 'message-forward',
  'native-polls', 'poll-voters', 'poll-edit', 'server-community', 'forums', 'forum-cursor', 'game-activity', 'game-activity-detected',
  'server-audit', 'identity-ban-history', 'native-live-forms', 'event-history-cursor', 'voice-attention', 'voice-soft-mute',
  'game-share-request', 'server-sound-pack', 'recent-sounds', 'message-conceal', 'voice-invite', 'voice-call-time', 'server-files',
  'bot-storage', 'bot-manifest-url', 'miniapp-platforms', 'miniapp-browser', 'miniapp-browser-broadcast',
];

export function mobileProtocolOffer(): ProtocolOffer {
  const offer = createProtocolOffer('client');
  return { ...offer, features: offer.features.filter(feature => MOBILE_PROTOCOL_FEATURES.some(own => own === feature)) };
}

export interface SavedServer extends PinnedServer {
  name: string;
  nickname: string;
  password?: string;
  lastConnected: number;
}

const SAVED_SERVERS_KEY = 'monky_saved_servers';
const NICKNAME_KEY = 'monky_nickname';
const AUTO_CONNECT_KEY = 'monky_auto_connect_servers';

function isSavedServer(value: unknown): value is SavedServer {
  return typeof value === 'object' && value !== null
    && 'host' in value && typeof value.host === 'string'
    && 'port' in value && typeof value.port === 'number'
    && 'name' in value && typeof value.name === 'string'
    && 'nickname' in value && typeof value.nickname === 'string'
    && 'lastConnected' in value && typeof value.lastConnected === 'number';
}

type StoreEvents = ServerStoreEvents & ChatEvents & ParticipantEvents;

function isUserUpdate(value: unknown): value is { user: UserSummary } {
  return typeof value === 'object' && value !== null && 'user' in value && typeof value.user === 'object' && value.user !== null
    && 'id' in value.user && typeof value.user.id === 'string';
}

/** One connected server: its connection and the state built from it (#400). */
export class MobileSession {
  /** The connection's events and the call's, which runs on this server's connection. */
  public readonly events = new EventBus<ProtocolClientEvents & VoiceTransportEvents>();
  /** What the screens of this server listen to. */
  public readonly bus = new EventBus<StoreEvents>();
  public readonly stores: SessionStores;
  public readonly client: ProtocolClient;
  /** The relays this server offered at sign-in (#425), for the calls on it. */
  public iceServers: IceServerConfig[] | undefined;
  /** Events, live actions and polls of this server, as the community view and the poll form read them. */
  public readonly community: CommunityFeed;
  /** The server's state under the name the DM transport looks for. */
  public get serverStore(): ServerStore {
    return this.stores.server;
  }
  private readonly unbind: () => void;

  constructor(public readonly key: string, public readonly address: ServerAddress, app: MonkyApp) {
    this.stores = {
      server: new ServerStore({ bus: this.bus, storage: keyValueStorage, log: mobileLog }),
      chat: new ChatStore(this.bus, keyValueStorage),
      participants: new ParticipantManager(this.bus),
    };
    this.client = new ProtocolClient(app.hostFor(this.events));
    this.client.sessionKey = key;
    this.community = new CommunityFeed(this.client, this.stores.server, {
      eventStarted: notice => app.bus.emit('community.event_started', notice),
      updated: () => app.bus.emit('community.updated'),
    });
    const stopState = bindServerSessionState(this.events, this.client, this.stores, {
      isViewing: channelId => app.isViewing(key, channelId),
      chatSoundMode: channelId => chatSoundModeOf(this.stores.server.serverDetails?.id, channelId),
      // The cue only while the app is on screen: in the background it would ring with no visible cause.
      noticed: (_message, notice) => { if (notice.sound && AppState.currentState === 'active') playCue('chat_message'); },
      received: (message, context) => announceChatMessage(message, {
        ...context, channelName: this.stores.server.getChannel(message.channelId)?.name ?? '',
      }),
      kicked: () => app.disconnect(key),
    });
    const stopBots = bindBotCommandState(this.events, this.stores);
    const stopVoiceActions = bindVoiceActions(this, app);
    // The server list shows each connection's state.
    const stopStatus = this.events.on('network.status', () => app.bus.emit('sessions.changed'));
    const stopIce = this.events.on('network.connected', payload => {
      this.iceServers = payload.iceServers;
      // After this server's store took in what signing in brought.
      queueMicrotask(() => app.bus.emit('server.signed_in', { key }));
      // The servers keep the picture: each new sign-in brings it, as the desktop does.
      const avatar = ownAvatar();
      if (avatar) {
        this.client.sendRequest(MessageType.USER_UPDATE_AVATAR, { avatarBase64: avatar, mimeType: 'image/png' }).catch((error: unknown) => {
          mobileLog.warn('CONNECTION', 'Could not send the profile picture', { error: error instanceof Error ? error.message : String(error) });
        });
      }
    });
    // Another device of the same identity changed visibility or "Volto já": this phone follows.
    const stopOwn = this.client.onEvent((event, payload) => {
      if (event !== `message.${MessageType.USER_UPDATED}` || !isUserUpdate(payload)) return;
      if (payload.user.id !== this.stores.server.currentUser?.id) return;
      const next = adoptOwnPresence(ownPresence(), payload.user, this.stores.server.serverDetails?.protocol?.features);
      if (next) keepOwnPresence(next);
    });
    const stopPack = this.events.on(`message.${MessageType.SERVER_SOUND_PACK_UPDATED}`, () => app.bus.emit('server.sound_pack_updated', { key }));
    this.unbind = () => { stopStatus(); stopIce(); stopState(); stopOwn(); stopBots(); stopVoiceActions(); stopPack(); };
  }

  /**
   * Resolves once the connection is up. Android cuts the network of an app left in
   * the background (a file picker on top is enough), so a phone that comes back
   * reconnects first; what it was about to send waits for that.
   */
  public connected(timeoutMs = 15_000): Promise<void> {
    if (this.client.getStatus() === 'CONNECTED') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        stop();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error(t('server.offline'))), timeoutMs);
      const stop = this.events.on('network.status', status => {
        if (status === 'CONNECTED') finish();
        else if (status === 'DISCONNECTED') finish(new Error(t('server.offline')));
      });
    });
  }

  public dispose(): void {
    this.unbind();
    this.community.dispose();
    this.client.dispose();
    this.stores.chat.clear();
    this.bus.clear();
  }
}

export interface MonkyAppEvents {
  'identity.changed': void;
  'servers.changed': void;
  'sessions.changed': void;
  /** The call started, changed (mute, route, health) or ended. */
  'call.changed': void;
  /** The microphone could not be opened: the call goes on, listening only. */
  'call.microphone_failed': void;
  'call.camera_failed': { error: unknown };
  /** The call ended without the person hanging up; `error` says why when it failed. */
  'call.ended': { reason: CallEndReason; error?: string };
  /** Direct messages started or stopped (the identity became ready, or was signed out). */
  'dm.changed': void;
  /** An event someone marked interest in started, on any connected server. */
  'community.event_started': CommunityStartNotice;
  /** What the server lists read from a community feed changed (events on, an event in a voice channel). */
  'community.updated': void;
  /** A server signed this phone in (again), its state already in its store. */
  'server.signed_in': { key: string };
  /** A server changed the sounds of its pack (server-sound-pack). */
  'server.sound_pack_updated': { key: string };
  /** Someone in this phone's call called its attention, and the setting lets it ring. */
  'voice.attention_received': { nickname: string };
  /** Someone called this phone to the voice channel they are in, and the setting lets it ring. */
  'voice.invite_received': { nickname: string; key: string; channelId: string };
  /** A moderator muted or deafened this phone in its call; turning it back on is up to the person. */
  'voice.soft_muted': { nickname: string; action: SoftMuteAction };
}

/**
 * The phone app as a whole: the identity, the saved servers and one session
 * per connected server. Screens read it and listen to its bus.
 */
export class MonkyApp {
  public readonly bus = new EventBus<MonkyAppEvents>();
  public identity: IdentityState = { kind: 'missing' };
  private savedServers: SavedServer[] = [];
  /** Order, folders and favorites of the saved servers. */
  public readonly rail: RailArrangement;
  private readonly sessions = new Map<string, MobileSession>();
  private readonly transports = new ServerTransports(() => true);
  private readonly pins = new ServerKeyPins({
    find: address => this.findServer(address),
    all: () => this.savedServers,
    savePin: (server, serverKey) => {
      server.serverKey = serverKey;
      this.persistServers();
    },
  }, mobileLog);
  private viewing: { key: string; channelId: string } | null = null;
  /** The one call of the app, on whichever server: there is one microphone (#400). */
  public call: MobileCall | null = null;
  /**
   * The microphone and headphones switches, kept between calls as the desktop's footer keeps them:
   * muting before joining joins muted. The call in progress owns them while it lasts.
   */
  private idleSwitches: LocalVoiceSwitches = { isMuted: false, isDeafened: false, mutedBeforeDeafen: false };

  constructor() {
    const stored = readJson(SAVED_SERVERS_KEY);
    this.savedServers = Array.isArray(stored) ? stored.filter(isSavedServer) : [];
    for (const server of this.savedServers) this.transports.set(server, server.secure === true);
    this.rail = new RailArrangement(() => this.savedServers, () => this.bus.emit('servers.changed'));
  }

  public setIdentity(identity: IdentityState): void {
    this.identity = identity;
    this.bus.emit('identity.changed');
  }

  public get nickname(): string {
    return keyValueStorage.getItem(NICKNAME_KEY) ?? '';
  }

  public set nickname(value: string) {
    keyValueStorage.setItem(NICKNAME_KEY, value);
  }

  /** A new nickname for this identity: the next sign-in to each saved server uses it too. */
  public renameEverywhere(nickname: string): void {
    this.nickname = nickname;
    for (const server of this.savedServers) server.nickname = nickname;
    this.persistServers();
    this.bus.emit('servers.changed');
  }

  public servers(): readonly SavedServer[] {
    return this.savedServers;
  }

  /**
   * The password a saved server now asks for, after this phone changed or removed it: the
   * next sign-in, after a restart included, uses it, or the server would refuse it (#881).
   */
  public rememberPassword(address: ServerAddress, password: string | undefined): void {
    const saved = this.findServer(address);
    if (!saved || saved.password === password) return;
    saved.password = password;
    this.persistServers();
  }

  /**
   * Whether the saved servers are signed in to when the app opens, as the desktop
   * does by default: friends' presence and DMs only travel over a server in common.
   */
  public get autoConnect(): boolean {
    return keyValueStorage.getItem(AUTO_CONNECT_KEY) !== 'false';
  }

  public set autoConnect(value: boolean) {
    keyValueStorage.setItem(AUTO_CONNECT_KEY, String(value));
    if (value) this.connectSaved();
  }

  /** Signs in to every saved server without a connection; one that does not answer only shows as offline. */
  public connectSaved(): void {
    for (const server of this.savedServers) {
      const session = this.sessionFor(server);
      if (session && session.client.getStatus() !== 'DISCONNECTED') continue;
      this.reconnect(server).catch((error: unknown) => {
        mobileLog.warn('NETWORK', 'Automatic sign-in failed', { server: `${server.host}:${server.port}`, error: error instanceof Error ? error.message : String(error) });
      });
    }
  }

  public findServer(address: ServerAddress): SavedServer | undefined {
    return this.savedServers.find(server => sameServerAddress(server, address));
  }

  public session(key: string): MobileSession | undefined {
    return this.sessions.get(key);
  }

  public sessionFor(address: ServerAddress): MobileSession | undefined {
    return this.sessions.get(serverAddressKey(address));
  }

  public allSessions(): MobileSession[] {
    return [...this.sessions.values()];
  }

  /** The conversation on screen: its mentions are read at once and its messages mark nothing unread (#14). */
  public setViewing(key: string | null, channelId: string | null): void {
    this.viewing = key && channelId ? { key, channelId } : null;
  }

  public isViewing(key: string, channelId: string): boolean {
    return this.viewing?.key === key && this.viewing.channelId === channelId;
  }

  /** The server of the conversation on screen, if one is. */
  public viewingServerKey(): string | null {
    return this.viewing?.key ?? null;
  }

  /** The connection's needs, answered by this phone. Each session publishes on its own bus. */
  public hostFor(events: EventBus<ProtocolClientEvents>): ProtocolClientHost {
    return {
      log: mobileLog,
      transports: this.transports,
      serverKeys: this.pins,
      events: { bus: events, route: (_key, _event, emit) => emit(), outsideRouting: emit => emit() },
      deviceId,
      protocolOffer: mobileProtocolOffer,
      presence: () => signInPresence(ownPresence(), preferences().voiceAttention),
      isGuestKey: () => false,
      localServerKey: () => undefined,
      signChallenge,
      // A phone cannot probe a port as the desktop does; the person is told the server did not answer.
      diagnoseFailure: async () => new Error(coreText('network.genericConnectError')),
      createSocket: url => new WebSocket(url),
      needsSocketNudge: () => false,
      onOnline: listener => {
        let online = true;
        return NetInfo.addEventListener(state => {
          const now = state.isConnected === true;
          if (now && !online) listener();
          online = now;
        });
      },
      // React Native stops the timers while the app is in the background; they run again on return.
      onResume: listener => {
        let state = AppState.currentState;
        const subscription = AppState.addEventListener('change', next => {
          if (next === 'active' && state !== 'active') listener();
          state = next;
        });
        return () => subscription.remove();
      },
    };
  }

  /** The address of an invitation that works from this phone: the one of a session already open, or the first that proves to be the invited server. */
  public async inviteAddress(invite: ServerInvite, signal: AbortSignal): Promise<ServerAddress> {
    const isKnown = (target: ServerAddress, serverKey: string): boolean => this.findServer(target)?.serverKey === serverKey;
    const { serverKey } = invite;
    const connected = serverKey ? inviteTargets(invite).find(target =>
      this.sessionFor(target)?.client.getStatus() === 'CONNECTED' && isKnown(target, serverKey)) : undefined;
    return connected ?? findInviteAddress(invite, {
      httpBase: target => this.transports.toHttpBase(target), canReach: () => true, isKnown, signal,
    });
  }

  /**
   * Signs in to a server and keeps the session. `invitedKey` is the server key an
   * invitation named: the only way a key other than the pinned one is accepted (#821).
   */
  public async connect(input: { address: ServerAddress; nickname: string; password?: string; invitedKey?: string }): Promise<MobileSession> {
    const identity = this.identity;
    if (identity.kind !== 'ready') throw new Error('No identity on this device.');
    const { address } = input;
    if (address.secure !== undefined) this.transports.set(address, address.secure);
    const key = serverAddressKey(address);
    this.sessions.get(key)?.dispose();
    const session = new MobileSession(key, address, this);
    this.sessions.set(key, session);
    this.bus.emit('sessions.changed');
    const stopExpecting = input.invitedKey ? this.pins.expectInvited(address, input.invitedKey) : undefined;
    try {
      const signedIn = await session.client.connect(address.host, address.port,
        { publicKey: identity.identity.publicKey, clientId: identity.identity.clientId }, input.nickname, input.password);
      this.saveServer({
        host: address.host, port: address.port, secure: this.transports.isSecure(address) || undefined,
        name: signedIn.server.name, nickname: input.nickname, password: input.password, lastConnected: Date.now(),
      });
      this.bus.emit('sessions.changed');
      return session;
    } catch (error) {
      if (this.sessions.get(key) === session) {
        this.sessions.delete(key);
        session.dispose();
        this.bus.emit('sessions.changed');
      }
      throw error;
    } finally {
      stopExpecting?.();
    }
  }

  /** The key this app expects of the server at an address (#821). */
  public pinnedKey(address: ServerAddress): string | undefined {
    return this.pins.expectation(address).pinned;
  }

  /** Signs in again with what was saved for that server: its nickname and password. */
  public reconnect(address: ServerAddress): Promise<MobileSession> {
    const saved = this.findServer(address);
    if (!saved) return Promise.reject(new Error('This server is not saved.'));
    return this.connect({ address: saved, nickname: saved.nickname, password: saved.password });
  }

  /** Joins a voice room, leaving the call in progress first, wherever it is. */
  public async joinVoice(key: string, channelId: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) return;
    const current = this.call;
    if (current?.session === session && current.channelId === channelId) return;
    current?.leave();
    await allowCallNotification();
    const call = new MobileCall(session, channelId, mobileLog);
    call.switches = this.idleSwitches;
    this.call = call;
    call.bus.on('call.changed', () => {
      this.idleSwitches = call.switches;
      this.bus.emit('call.changed');
    });
    call.bus.on('call.microphone_failed', () => this.bus.emit('call.microphone_failed'));
    call.bus.on('call.camera_failed', failure => this.bus.emit('call.camera_failed', failure));
    call.bus.on('call.ended', ended => {
      if (this.call === call) this.call = null;
      this.bus.emit('call.changed');
      if (ended?.reason !== 'left') this.bus.emit('call.ended', ended);
    });
    this.bus.emit('call.changed');
    try {
      await call.join();
    } catch (error) {
      if (call.isEnded) return;
      if (session.client.getStatus() === 'CONNECTED') session.client.send(MessageType.VOICE_LEAVE, { channelId });
      call.end('left');
      throw error;
    }
  }

  public leaveCall(): void {
    this.call?.leave();
  }

  /** The switches the footer shows: the call's while there is one, otherwise the ones the next call starts with. */
  public get voiceSwitches(): LocalVoiceSwitches {
    return this.call?.switches ?? this.idleSwitches;
  }

  public setMuted(muted: boolean): void {
    if (this.call) this.call.setMuted(muted);
    else this.setIdleSwitches(withMute(this.idleSwitches, muted), muted ? 'mic_mute' : 'mic_unmute');
  }

  public setDeafened(deafened: boolean): void {
    if (this.call) this.call.setDeafened(deafened);
    else this.setIdleSwitches(withDeafen(this.idleSwitches, deafened), deafened ? 'deafen' : 'undeafen');
  }

  private setIdleSwitches(next: LocalVoiceSwitches, cue: 'mic_mute' | 'mic_unmute' | 'deafen' | 'undeafen'): void {
    if (next.isMuted === this.idleSwitches.isMuted && next.isDeafened === this.idleSwitches.isDeafened) return;
    this.idleSwitches = next;
    playCue(cue);
    this.bus.emit('call.changed');
  }

  public disconnect(key: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    if (this.call?.session === session) this.call.leave();
    this.sessions.delete(key);
    session.dispose();
    this.bus.emit('sessions.changed');
  }

  public removeServer(address: ServerAddress): void {
    this.disconnect(serverAddressKey(address));
    this.savedServers = this.savedServers.filter(server => !sameServerAddress(server, address));
    this.pins.takeUnsaved(address);
    this.persistServers();
  }

  private saveServer(server: SavedServer): void {
    const existing = this.findServer(server);
    // A pin only changes through the sign-in that proves the key, never by saving the entry again.
    const serverKey = existing?.serverKey ?? this.pins.takeUnsaved(server);
    this.savedServers = [{ ...server, serverKey }, ...this.savedServers.filter(entry => !sameServerAddress(entry, server))];
    this.persistServers();
  }

  private persistServers(): void {
    writeJson(SAVED_SERVERS_KEY, this.savedServers);
    this.rail.sync();
    this.bus.emit('servers.changed');
  }

  /** Signing out: every session ends and nothing saved for this identity remains. */
  public signOut(): void {
    this.call?.leave();
    for (const key of [...this.sessions.keys()]) this.disconnect(key);
    this.savedServers = [];
    keyValueStorage.removeItem(NICKNAME_KEY);
    keyValueStorage.removeItem(AUTO_CONNECT_KEY);
    this.pins.clearUnsaved();
    this.persistServers();
    this.rail.clear();
  }
}

export const monky = new MonkyApp();
