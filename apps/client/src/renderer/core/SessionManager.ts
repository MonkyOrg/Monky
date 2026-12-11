import { MessageType, serverAcceptsActivity, type CustomStatus, type UserActivity } from '@monky/shared';
import { createCommunityFeed, type CommunityFeed } from './CommunityFeed';
import { settingsStore } from '../stores/settingsStore';
import { BotScreenStore, setActiveBotScreenStore } from '../stores/botScreenStore';
import { appEvents } from './EventBus';
import { clientLog } from './ClientLogService';
import { LocalExecutionController } from './LocalExecutionController';
import { voiceStore } from '../stores/voiceStore';
import {
  createNetworkClient,
  setActiveNetworkClient,
  type NetworkClient,
} from './NetworkClient';
import {
  createParticipantManager,
  setActiveParticipantManager,
  type ParticipantManager,
} from './ParticipantManager';
import { silentBus } from './activeProxy';
import { setEventOrigin, setForegroundContext, setSessionEventRouter, isForegroundEvent, currentEventOrigin, emitOutsideRouting } from './sessionRouting';
import {
  createChatStore,
  setActiveChatStore,
  type ChatStore,
} from '../stores/chatStore';
import {
  createServerStore,
  setActiveServerStore,
  type ServerStore,
} from '../stores/serverStore';
import { normalizeHost, toWsUrl } from '../utils/serverAddress';

const VOICE_CONTEXT_EVENTS = new Set([
  'network.connected', 'network.status',
  ...[
    MessageType.VOICE_USER_JOINED, MessageType.VOICE_USER_LEFT, MessageType.VOICE_STATE_CHANGED,
    MessageType.USER_JOINED, MessageType.USER_LEFT, MessageType.USER_UPDATED,
    MessageType.ROLES_LIST, MessageType.CHANNEL_UPDATED, MessageType.CHANNEL_DELETED,
  ].map((type) => `message.${type}`),
]);

/**
 * Everything that belongs to one server: its connection plus the state built
 * from it. Voice is deliberately absent — microphone, camera and peers are
 * physical resources the machine has only one of, so they stay global and
 * follow the user to whichever server they join a voice channel on (#400).
 */
export interface ServerSession {
  key: string;
  client: NetworkClient;
  serverStore: ServerStore;
  chatStore: ChatStore;
  botScreenStore: BotScreenStore;
  participants: ParticipantManager;
  localExecution: LocalExecutionController;
  community: CommunityFeed;
  /** Credentials kept so the rail can show the session and reconnect it. */
  host: string;
  port: number;
  nickname: string;
  password?: string;
}

/** What the person chose to show everyone: online, "Volto já", their own status or invisible. */
export type PresenceStatus = 'online' | 'brb' | 'custom' | 'invisible';

export function currentPresenceStatus(): PresenceStatus {
  if (settingsStore.appearOffline) return 'invisible';
  if (settingsStore.brb) return 'brb';
  return settingsStore.customStatusActive && settingsStore.customStatus ? 'custom' : 'online';
}

/** The custom status others should see right now, or null when another status is chosen. */
export function publishedCustomStatus(): CustomStatus | null {
  return currentPresenceStatus() === 'custom' ? settingsStore.customStatus : null;
}

/** One session per server, however its address is spelled (case, scheme, IPv6 brackets). */
export function sessionKeyFor(host: string, port: number): string {
  // Transport-free: the key of a server never changes when it moves to TLS.
  return toWsUrl({ host: normalizeHost(host), port, secure: false });
}

/** What the rail shows for a server's messages: a mention outranks a plain unread (#479). */
function railBadgeOf(chat: ChatStore): 'mention' | 'unread' | null {
  if (chat.hasAnyMention()) return 'mention';
  return chat.hasAnyUnread() ? 'unread' : null;
}

/**
 * Keeps one live connection per server and decides which one the UI is looking
 * at.
 *
 * The views were written against single global stores, so rather than rewriting
 * every call site the manager swaps which instance those globals resolve to.
 * Sessions that are not on screen keep receiving and storing their own data,
 * but through a silent bus, so nothing they do repaints the current view.
 */
export class SessionManager {
  private sessions: Map<string, ServerSession> = new Map();
  private activeKey: string | null = null;
  private viewingHome = false;
  /** Session the global proxies currently resolve to — not always the visible
   * one, since `route()` borrows them while a background event is handled. */
  private installedBundle: ServerSession | null = null;
  private unbindLocalVoice: (() => void) | null = null;

  public install(): void {
    setSessionEventRouter((sessionKey, event, emit) => this.route(sessionKey, event, emit));
    this.unbindLocalVoice?.();
    this.unbindLocalVoice = appEvents.on('voice.channel_changed', () => {
      for (const session of this.sessions.values()) session.localExecution.syncVoiceContext();
    });
  }

  public getActive(): ServerSession | null {
    return this.activeKey ? this.sessions.get(this.activeKey) ?? null : null;
  }

  public getActiveKey(): string | null {
    return this.activeKey;
  }

  public isHome(): boolean {
    return this.viewingHome;
  }

  public showHome(): void {
    if (this.viewingHome) return;
    this.viewingHome = true;
    if (!this.activeKey) {
      const remaining = this.getAll()[0];
      this.activeKey = remaining?.key ?? null;
      if (remaining) this.applyBundle(remaining);
    }
    const active = this.getActive();
    if (active) this.mute(active);
    appEvents.emit('navigation.home');
  }

  public get(key: string): ServerSession | undefined {
    return this.sessions.get(key);
  }

  public getAll(): ServerSession[] {
    return Array.from(this.sessions.values());
  }

  public setAppearOffline(appearOffline: boolean): void {
    for (const session of this.sessions.values()) {
      const user = session.serverStore.currentUser;
      if (user) session.serverStore.updateCurrentUser({ ...user, invisible: appearOffline });
      if (session.client.getStatus() === 'CONNECTED') {
        session.client.send(MessageType.USER_UPDATE_VISIBILITY, { appearOffline });
      }
    }
  }

  /** Publishes "Volto já" to every connected server that negotiated it (user-brb). */
  public setBrb(brb: boolean): void {
    for (const session of this.sessions.values()) {
      if (session.client.getStatus() !== 'CONNECTED') continue;
      // A server without the feature would answer with an error.
      if (!session.serverStore.serverDetails?.protocol?.features.includes('user-brb')) continue;
      session.client.send(MessageType.USER_UPDATE_BRB, { brb });
    }
  }

  /** Publishes the custom status, or clears it with null, on every server that negotiated it (custom-status). */
  public setCustomStatus(customStatus: CustomStatus | null): void {
    for (const session of this.sessions.values()) {
      if (session.client.getStatus() !== 'CONNECTED') continue;
      if (!session.serverStore.serverDetails?.protocol?.features.includes('custom-status')) continue;
      session.client.send(MessageType.USER_UPDATE_CUSTOM_STATUS, { customStatus });
    }
  }

  /** Tells every server that negotiated it whether this device receives "Chamar a atenção" (voice-attention). */
  public setVoiceAttentionEnabled(enabled: boolean): void {
    for (const session of this.sessions.values()) {
      if (session.client.getStatus() !== 'CONNECTED') continue;
      if (!session.serverStore.serverDetails?.protocol?.features.includes('voice-attention')) continue;
      session.client.send(MessageType.VOICE_ATTENTION_PREFERENCE, { enabled });
    }
  }

  /**
   * Online, "Volto já", the custom status or invisible: one choice, kept in
   * settings and applied to every server. Invisible hides the others, and the
   * server lets only one of "Volto já" and the custom status stand.
   */
  public setPresenceStatus(status: PresenceStatus): void {
    if (status === 'custom' && !settingsStore.customStatus) return;
    const appearOffline = status === 'invisible';
    const brb = status === 'brb';
    const customStatusActive = status === 'custom';
    const visibilityChanged = settingsStore.appearOffline !== appearOffline;
    const brbChanged = settingsStore.brb !== brb;
    const customChanged = settingsStore.customStatusActive !== customStatusActive;
    if (!visibilityChanged && !brbChanged && !customChanged) return;
    settingsStore.appearOffline = appearOffline;
    settingsStore.brb = brb;
    settingsStore.customStatusActive = customStatusActive;
    settingsStore.save();
    // Set the status before showing up again, so nobody sees a plain "online" flash.
    if (brbChanged && brb) this.setBrb(true);
    else if (customChanged && customStatusActive) this.setCustomStatus(settingsStore.customStatus);
    else {
      if (brbChanged) this.setBrb(false);
      if (customChanged) this.setCustomStatus(null);
    }
    if (visibilityChanged) this.setAppearOffline(appearOffline);
  }

  /** Saves the custom status and makes it the current choice; null deletes it. */
  public saveCustomStatus(customStatus: CustomStatus | null): void {
    const wasActive = currentPresenceStatus() === 'custom';
    settingsStore.customStatus = customStatus;
    if (!customStatus) {
      settingsStore.customStatusActive = false;
      settingsStore.save();
      if (wasActive) this.setCustomStatus(null);
      return;
    }
    if (wasActive) {
      settingsStore.save();
      this.setCustomStatus(customStatus);
    } else {
      this.setPresenceStatus('custom');
    }
  }

  /**
   * Publishes the game being played to every connected server (#675).
   *
   * `null` is as meaningful as a game: it is what the settings toggle sends
   * when switched off, and skipping it would leave the last game frozen on
   * everyone else's card.
   */
  public setGameActivity(activity: UserActivity | null): void {
    for (const session of this.sessions.values()) {
      if (session.client.getStatus() !== 'CONNECTED') continue;
      const features = session.serverStore.serverDetails?.protocol?.features ?? [];
      // A server that did not negotiate the feature would answer with an error.
      if (!features.includes('game-activity')) continue;
      // One without game-activity-detected only takes Steam games: there, a
      // game found elsewhere shows as nothing rather than as the previous one.
      session.client.send(MessageType.USER_UPDATE_ACTIVITY, {
        activity: serverAcceptsActivity(activity, features) ? activity : null,
      });
    }
  }

  public has(key: string): boolean {
    return this.sessions.has(key);
  }

  /** Sessions kept alive in the background, i.e. everything but the visible one. */
  public getBackground(): ServerSession[] {
    return this.getAll().filter((session) => session.key !== this.activeKey);
  }

  public create(host: string, port: number, nickname: string, password?: string): ServerSession {
    const key = sessionKeyFor(host, port);
    const existing = this.sessions.get(key);
    if (existing) {
      clientLog.info('CONNECTION', `Reusing existing session for ${host}:${port}`);
      existing.nickname = nickname;
      existing.password = password;
      return existing;
    }

    clientLog.info('CONNECTION', `Creating new session for ${host}:${port}`);
    const client = createNetworkClient();
    client.sessionKey = key;
    const server = createServerStore();
    server.connectedVoiceChannelId = () => voiceStore.voiceSessionKey === key ? voiceStore.currentVoiceChannelId : null;
    const participants = createParticipantManager();
    const localExecution = new LocalExecutionController(client, server, () => {
      const user = server.currentUser;
      const channel = voiceStore.voiceSessionKey === key ? voiceStore.currentVoiceChannelId : null;
      return user?.sessionId && channel && participants.get(user.sessionId)?.voiceState?.channelId === channel ? channel : null;
    }, undefined, {
      botIsInVoice: (botId, botSessionId, channelId) => {
        const bot = participants.get(botSessionId);
        return bot?.user.id === botId && bot.user.isBot === true && bot.voiceState?.channelId === channelId;
      },
    });
    const session: ServerSession = {
      key,
      client,
      serverStore: server,
      chatStore: createChatStore(),
      botScreenStore: new BotScreenStore(key),
      participants,
      localExecution,
      community: createCommunityFeed(client, server),
      host,
      port,
      nickname,
      password,
    };
    this.mute(session);
    this.sessions.set(key, session);
    return session;
  }

  public primeBackground(key: string): void {
    const session = this.sessions.get(key);
    if (!session || this.activeKey) return;
    this.activeKey = key;
    this.viewingHome = true;
    this.mute(session);
    this.applyBundle(session);
    emitOutsideRouting(() => appEvents.emit('session.connections_changed'));
  }

  /**
   * Points the global stores at `key`. The previously visible session is not
   * torn down: it keeps its socket and its data, muted, ready to be shown again.
   */
  public activate(key: string): void {
    const session = this.sessions.get(key);
    if (!session || (this.activeKey === key && !this.viewingHome)) return;
    clientLog.info('CONNECTION', `Activating session: ${key}`);

    const previous = this.getActive();
    if (previous) this.mute(previous);

    this.activeKey = key;
    this.viewingHome = false;
    session.serverStore.bus = appEvents;
    session.chatStore.bus = appEvents;
    session.botScreenStore.bus = appEvents;
    session.participants.bus = appEvents;

    this.applyBundle(session);

    appEvents.emit('session.changed', { key });
  }

  /** Drops a session for good, closing its socket and discarding its state. */
  public remove(key: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    clientLog.info('CONNECTION', `Removing session: ${key}`);
    const wasActive = this.activeKey === key;
    // An attempt that never signed in and is not on screen leaves without a
    // word: announcing a disconnection or a change of session would make every
    // view close or stop what it shows, for a server the person never had (an
    // automatic connection refused or cancelled in the background).
    const quiet = !(wasActive && !this.viewingHome) && !session.client.hasConnectedOnce();
    void session.localExecution.dispose().catch((error: unknown) => {
      clientLog.error('CONNECTION', 'Failed to dispose a removed session', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    session.community.dispose();
    session.botScreenStore.clear();
    session.client.dispose({ quiet });
    session.serverStore.clear();
    session.chatStore.clear();
    session.participants.clear();
    this.sessions.delete(key);
    // The disconnect above may have already handed the screen to another
    // session, and clearing the key then would undo it.
    if (wasActive && this.activeKey === key) {
      const next = this.viewingHome ? this.getAll().find(candidate => candidate.client.getStatus() === 'CONNECTED')
        ?? this.getAll()[0] : undefined;
      this.activeKey = next?.key ?? null;
      if (next) this.applyBundle(next);
      if (!quiet) appEvents.emit('session.changed', { key: this.activeKey });
    }
    emitOutsideRouting(() => appEvents.emit('session.connections_changed'));
  }

  public async removeAll(): Promise<void> {
    clientLog.info('CONNECTION', `Removing all sessions (${this.sessions.size} active)`);
    // Background first: closing the visible one is what sends the user back to
    // the connection screen, so it has to be the last thing to happen.
    const active = this.getActive();
    for (const session of [...this.getBackground(), ...(active ? [active] : [])]) {
      await session.localExecution.dispose();
      this.remove(session.key);
    }
  }

  public async dispose(): Promise<void> {
    this.unbindLocalVoice?.();
    this.unbindLocalVoice = null;
    await this.removeAll();
  }

  /** Points the global proxies at a session's bundle of state. */
  private applyBundle(session: ServerSession | null): void {
    if (!session) return;
    this.installedBundle = session;
    setActiveNetworkClient(session.client);
    setActiveServerStore(session.serverStore);
    setActiveChatStore(session.chatStore);
    setActiveBotScreenStore(session.botScreenStore);
    setActiveParticipantManager(session.participants);
  }

  private mute(session: ServerSession): void {
    session.serverStore.bus = silentBus;
    session.chatStore.bus = silentBus;
    session.botScreenStore.bus = silentBus;
    session.participants.bus = silentBus;
  }

  /**
   * Runs an emit with the stores temporarily pointing at the session the event
   * came from, so a background server writes into its own bundle instead of the
   * visible one. Restoring afterwards must be unconditional: handlers throw, and
   * leaving the globals pointing at a background server would corrupt the view.
   *
   * Restoring the *previous* values rather than fixed ones is what makes this
   * reentrant. Handlers do re-enter it — `sessionManager.remove()` disposes a
   * client, which emits its own status change — and restoring `true`/`null`
   * there would tell the outer handler it was dealing with the visible server.
   */
  private route(sessionKey: string, event: string, emit: () => void): void {
    const session = sessionKey ? this.sessions.get(sessionKey) : undefined;
    const previousForeground = isForegroundEvent();
    const previousOrigin = currentEventOrigin();

    if (!session || (session.key === this.activeKey && !this.viewingHome)) {
      if (this.viewingHome) setForegroundContext(false);
      setEventOrigin(sessionKey || this.activeKey);
      try {
        emit();
      } finally {
        setForegroundContext(previousForeground);
        setEventOrigin(previousOrigin);
      }
      this.notifyVoiceContext(sessionKey, event);
      return;
    }

    const previousBundle = this.installedBundle ?? this.getActive();
    const badgeBefore = railBadgeOf(session.chatStore);
    this.applyBundle(session);
    setForegroundContext(false);
    setEventOrigin(session.key);
    try {
      emit();
    } finally {
      setForegroundContext(previousForeground);
      setEventOrigin(previousOrigin);
      this.applyBundle(previousBundle && this.sessions.has(previousBundle.key) ? previousBundle : this.getActive());
    }
    this.notifyVoiceContext(sessionKey, event);

    // The background bundle notified nobody, so the rail is told separately
    // when this server's badge changes (#400): a message, mentions seeded on
    // reconnect, a read from another device. Anything else must not repaint it.
    if (railBadgeOf(session.chatStore) !== badgeBefore) {
      appEvents.emit('session.background_activity', { key: session.key });
    }
  }

  private notifyVoiceContext(key: string, event: string): void {
    if (VOICE_CONTEXT_EVENTS.has(event)) {
      this.sessions.get(key)?.localExecution.syncVoiceContext();
      emitOutsideRouting(() => appEvents.emit('session.voice_context_updated', { key }));
    }
  }
}

export const sessionManager = new SessionManager();
