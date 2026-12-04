import { v4 as uuidv4 } from 'uuid';
import {
  AuthConnectPayload,
  AuthFailedPayload,
  AuthSuccessPayload,
  type ClientMessageArgs,
  type ClientMessageType,
  MessageType,
  type NativeScreenRpcMethod,
  ProtocolMessage,
  PROTOCOL_VERSION,
  ProtocolErrorCode,
  createProtocolOffer,
  legacyProtocolFallback,
  RECONNECT_DELAYS_MS,
  ServerErrorPayload,
  ServerShutdownPayload,
  serverShutdownSchema,
  authChallengeSchema,
  decideServerKey,
  type ServerKeyRefusal,
} from '@monky/shared';
import { appEvents, type EventArgs, type EventName } from './EventBus';
import type { AppEvents } from './appEventMap';
import { createActiveProxy } from './activeProxy';
import { emitOutsideRouting, routeSessionEvent } from './sessionRouting';
import { clientLog } from './ClientLogService';
import { t } from '../i18n';
import { translateProtocolError } from '../i18n/protocolErrors';
import { identityBanMessage } from '../utils/identityBan';
import { runsOnWebKit } from '../utils/browserEngine';
import { settingsStore } from '../stores/settingsStore';
import { connectionStore } from '../stores/connectionStore';
import { localHostedServerKey } from './hostedServerStart';
import { isIpLiteralHost, isLoopbackHost, normalizeHost, toWsUrl } from '../utils/serverAddress';
import { insecureServerError, needsSecureConnection, SecureServerRequiredError } from '../utils/secureServer';

function clientProtocolOffer(): ReturnType<typeof createProtocolOffer> {
  const offer = createProtocolOffer('client');
  if (typeof window !== 'undefined' && window.api?.capabilities?.miniappBrowser === false)
    offer.features = offer.features.filter(feature => feature !== 'miniapp-browser-host');
  return offer;
}

/**
 * WebKit 26 (Safari and every iOS browser) leaves a WebSocket to an IP address
 * stuck in CONNECTING without ever sending a TCP SYN, so the web build could
 * not enter servers addressed by IP (#883). A second socket to the same URL,
 * closed right away, releases the first one; being closed before connecting,
 * it sends nothing to the server. Names resolved by DNS and loopback work.
 * https://bugs.webkit.org/show_bug.cgi?id=308073
 * https://developer.apple.com/forums/thread/817697
 */
function needsWebKitIpSocketNudge(host: string): boolean {
  return isIpLiteralHost(host) && !isLoopbackHost(host) && runsOnWebKit();
}

export type ConnectionStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING';

/**
 * Who ended the session: the user/app (`local`) or the server, by shutting
 * down, updating or removing this member (`server`).
 */
export type DisconnectCause = 'local' | 'server';

export interface NetworkDisconnectedPayload {
  cause: DisconnectCause;
}

/**
 * A server ending this session on purpose, as `network.server_shutdown`
 * delivers it. The event skips session routing so background servers are
 * told too, which is why it names its session itself: only that tells the
 * server the user is on apart from one merely kept connected (#400).
 */
export interface ServerShutdownNotice extends ServerShutdownPayload {
  serverName?: string;
  /** Absent when the app raises the notice itself, for the server on screen. */
  sessionKey?: string;
}

export class RequestTimeoutError extends Error {
  constructor(public readonly messageType: MessageType) {
    super(`Timeout aguardando resposta para ${messageType}`);
    this.name = 'RequestTimeoutError';
  }
}

/** A request, the sign-in included, that the server answered with a protocol error; keeps the code callers branch on. */
export class ProtocolRequestError extends Error {
  constructor(message: string, public readonly code: ProtocolErrorCode) {
    super(message);
    this.name = 'ProtocolRequestError';
  }
}

export interface PendingRequest {
  /** Settles with the reply's payload; `sendRequest` hands it to its caller. */
  resolve: (payload: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** `[type, payload]` of a message, then its request id: the payload is checked against the type. */
export type OutgoingMessage = [...ClientMessageArgs, requestId?: string];
/** A request: a message, then how long to wait for the answer. */
export type OutgoingRequest = [...ClientMessageArgs, requestId?: string, timeoutMs?: number];

/**
 * `send` as `request` calls it, with a type and a payload it already holds
 * apart. Every message leaves through `send`, which is where tests and
 * observers watch the wire.
 */
interface MessageWriter {
  send(type: ClientMessageType, payload: unknown, requestId?: string): void;
}

interface ClientIdentity {
  guest?: boolean;
  publicKey: string;
  clientId: string;
}

interface PendingAuthRequest {
  retriedProtocol?: boolean;
  requestId: string;
  /** The server key the signature was bound to, pinned once the server lets this sign-in in. */
  serverKey?: string;
  resolve: (value: AuthSuccessPayload) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type ConnectState = AuthConnectPayload & ClientIdentity;

const DEVICE_ID_STORAGE_KEY = 'monky_device_id';
/** Why the app refused to sign for a server, as the person is told (#821). */
const SERVER_KEY_REFUSALS = {
  'key-changed': 'network.serverKeyChanged',
  'key-missing': 'network.serverKeyMissing',
  'key-of-other-server': 'network.serverKeyOfOtherServer',
} as const satisfies Record<ServerKeyRefusal, string>;
const LOCAL_EXECUTION_EVENTS = new Set<MessageType>([
  MessageType.BOT_LOCAL_TASK_OFFER, MessageType.BOT_LOCAL_TASK_CONTROL,
  MessageType.BOT_LOCAL_TASK_EVENT, MessageType.BOT_LOCAL_MEDIA_SIGNAL,
]);

/**
 * Stable id for this installation. It deliberately lives outside the identity
 * file: copying an identity to another machine must still yield two distinct
 * sessions, which is what lets the same person be online twice (#309).
 */
export function getDeviceId(): string {
  try {
    const stored = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (stored) return stored;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return 'default';
  }
}

export class NetworkClient {
  /**
   * Identifies which server this client talks to, so events can be routed to
   * the matching state bundle when several servers are connected (#400).
   */
  public sessionKey: string = '';
  private connectionId: string = uuidv4();
  private ws: WebSocket | null = null;
  private connectionTimeout: ReturnType<typeof setTimeout> | null = null;
  private status: ConnectionStatus = 'DISCONNECTED';
  private eventListeners = new Set<(event: string, data: unknown, requestId?: string) => void>();
  private iceServers: RTCIceServer[] = [];
  private reconnectAttempt: number = 0;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private retiredRequests = new Set<string>();
  private localVoiceLeaves = new Map<string, string>();
  private localVoiceLeaveReplies = new WeakSet<object>();
  private pendingAuth: PendingAuthRequest | null = null;
  private pendingConnect: { reject: (reason: Error) => void } | null = null;
  private currentServerUrl: string = '';
  /** The address this client dialled, as the user saved it: server keys are pinned per address (#821). */
  private dialled: { host: string; port: number } | null = null;
  private serverName: string = '';
  private lastConnectPayload: ConnectState | null = null;
  private manualDisconnect: boolean = false;
  private hasEverConnected: boolean = false;
  /** Whether a sign-in ever succeeded, over the client's whole life: `hasEverConnected` starts over with each connection. */
  private connectedOnce = false;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private lastPongAt: number = 0;
  private static readonly HEARTBEAT_INTERVAL_MS = 5000;
  private static readonly HEARTBEAT_TIMEOUT_MS = 12000;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onBrowserOnline);
    }
  }

  /**
   * Kept as a field so it can be removed again: there is one client per server
   * now (#400), and a listener left on `window` would pin every client the user
   * ever connected to in memory.
   */
  private onBrowserOnline = (): void => {
    this.reconnectNow();
  };

  /**
   * Releases everything the client holds outside itself, for good.
   *
   * `quiet` is for a client nobody is looking at: if it never signed in, it
   * goes without `network.disconnected`. Its connect() call already told its
   * caller how the attempt ended, and the event would make the app tear down,
   * for a server it never had, what it tears down for one it lost: menus,
   * dialogs, the microphone test, the queue of automatic entry.
   */
  public dispose(options: { quiet?: boolean } = {}): void {
    this.end('local', !options.quiet || this.connectedOnce);
    this.emitScoped('network.disposed');
    this.eventListeners.clear();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onBrowserOnline);
    }
  }

  /** Whether this client ever signed in to its server, even if it is down now. */
  public hasConnectedOnce(): boolean {
    return this.connectedOnce;
  }

  private reconnectNow(): void {
    if (this.manualDisconnect || !this.lastConnectPayload || !this.hasEverConnected) return;
    if (this.status !== 'RECONNECTING') return;
    this.clearReconnect();
    this.reconnectAttempt = 0;
    void this.doReconnect();
  }

  private async diagnoseConnectionFailure(host: string, port: number): Promise<Error> {
    clientLog.warn('NETWORK', `Diagnosing connection failure to ${host}:${port}`);
    // On the web every other server is reached over TLS, and the page cannot probe it (#858).
    if (needsSecureConnection(host)) {
      return new SecureServerRequiredError(t('network.webSecureFailed', { host, port }));
    }
    // Outside Electron (tests, a page opened without the preload) there is no probe.
    const probe = window.api?.probeServer;
    if (typeof probe !== 'function') {
      return new Error(t('network.genericConnectError'));
    }
    try {
      const result = await probe(host, port);
      switch (result.reason) {
        case 'online':
          return new Error(t('network.notMonkyServer', { host, port }));
        case 'refused':
          return new Error(t('network.portClosed', { host, port }));
        case 'unreachable':
          return new Error(t('network.hostUnreachable', { host, port }));
        case 'timeout':
        default:
          return new Error(t('network.connectionTimeout', { host, port }));
      }
    } catch {
      return new Error(t('network.genericConnectError'));
    }
  }

  public getStatus(): ConnectionStatus {
    return this.status;
  }

  /**
   * The identity this computer uses was replaced (an import, #490). The open
   * session stays signed in as before, but reconnecting must claim the new
   * key: the main process signs the challenge with it, so the old one would
   * fail every attempt from then on.
   */
  public adoptIdentity(identity: ClientIdentity): void {
    if (!this.lastConnectPayload) return;
    this.lastConnectPayload.clientId = identity.clientId;
    this.lastConnectPayload.publicKey = identity.publicKey;
    this.lastConnectPayload.guest = identity.guest || undefined;
  }

  public getConnectionId(): string { return this.connectionId; }

  public getIceServers(): RTCIceServer[] {
    return this.iceServers.map((server) => ({ ...server, urls: Array.isArray(server.urls) ? [...server.urls] : server.urls }));
  }

  public onEvent(listener: (event: string, data: unknown, requestId?: string) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  public isLocalVoiceLeaveAcknowledgement(payload: unknown): boolean {
    return payload !== null && typeof payload === 'object' && this.localVoiceLeaveReplies.has(payload);
  }

  public cancelRequest(requestId: string): boolean {
    this.retireRequest(requestId);
    const pending = this.pendingRequests.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingRequests.delete(requestId);
    pending.reject(new DOMException('Request cancelled', 'AbortError'));
    return true;
  }

  private retireRequest(requestId: string): void {
    this.retiredRequests.add(requestId);
    if (this.retiredRequests.size > 256) {
      const first = this.retiredRequests.values().next().value;
      if (first !== undefined) this.retiredRequests.delete(first);
    }
  }

  /**
   * Emits on the app bus with this client's server as the origin, so the
   * session manager can point the stores at the right bundle before handlers
   * run (#400).
   */
  private emitScoped<K extends EventName<AppEvents>>(event: K, ...args: EventArgs<AppEvents[K]>): void {
    const [data] = args;
    if (event === 'network.status') this.notifyEventListeners(event, data);
    if (event === 'network.server_shutdown') {
      emitOutsideRouting(() => appEvents.emit(event, ...args));
    } else {
      routeSessionEvent(this.sessionKey, event, () => appEvents.emit(event, ...args));
    }
    if (event !== 'network.status') this.notifyEventListeners(event, data);
  }

  /**
   * A server message on the app bus, as `message.<TYPE>`, routed like any other
   * event of this server. `onEvent` listeners also get its request id.
   */
  private emitServerMessage(type: MessageType, payload: unknown, requestId?: string): void {
    const event = `message.${type}` as const;
    routeSessionEvent(this.sessionKey, event, () => appEvents.emit(event, payload));
    this.notifyEventListeners(event, payload, requestId);
  }

  private notifyEventListeners(event: string, data: unknown, requestId?: string): void {
    for (const listener of [...this.eventListeners]) {
      if (this.eventListeners.has(listener)) listener(event, data, requestId);
    }
  }

  public getHttpBaseUrl(): string {
    if (!this.currentServerUrl) return '';
    return this.currentServerUrl.replace(/^ws:\/\//, 'http://').replace(/^wss:\/\//, 'https://');
  }

  public getCurrentServerUrl(): string {
    return this.currentServerUrl;
  }

  public async connect(
    host: string,
    port: number,
    identity: ClientIdentity,
    nickname: string,
    password?: string,
    isReconnect = false
  ): Promise<AuthSuccessPayload> {
    clientLog.info('NETWORK', `Connecting to ${host}:${port}${isReconnect ? ' (reconnect)' : ''}`);
    const guest = identity.guest ?? (identity.publicKey === connectionStore.publicKey && connectionStore.guest);
    const connectionId = this.connectionId = uuidv4();
    this.cancelPendingConnect(new DOMException('Connection was replaced', 'AbortError'));
    this.clearReconnect();
    this.stopHeartbeat();
    this.detachSocket(this.ws);
    this.rejectPendingRequests();
    this.manualDisconnect = false;
    if (!isReconnect) {
      this.reconnectAttempt = 0;
      this.hasEverConnected = false;
    }

    // IPv6 needs its brackets in the URL; the TCP probe of a failure needs them gone.
    const probeHost = normalizeHost(host);
    this.dialled = { host, port };
    this.currentServerUrl = toWsUrl({ host, port });
    this.serverName = '';
    if (!this.sessionKey) this.sessionKey = this.currentServerUrl;
    this.lastConnectPayload = {
      protocolVersion: PROTOCOL_VERSION,
      guest: guest || undefined,
      publicKey: identity.publicKey,
      clientId: identity.clientId,
      nickname,
      password: password || '',
    };

    return new Promise((resolve, reject) => {
      const attempt = { reject };
      this.pendingConnect = attempt;
      let attemptSocket: WebSocket | null = null;
      const isStale = () => this.connectionId !== connectionId || this.manualDisconnect
        || (attemptSocket !== null && this.ws !== attemptSocket);
      const fail = (error: Error, diagnose = false) => {
        if (isStale() || this.pendingConnect !== attempt) return;
        this.clearConnectionTimeout();
        this.clearPendingAuth();
        this.detachSocket(this.ws);
        this.setStatus(isReconnect ? 'RECONNECTING' : 'DISCONNECTED');
        const finish = (reason: Error) => {
          if (this.pendingConnect === attempt) this.pendingConnect = null;
          reject(reason);
        };
        if (diagnose) void this.diagnoseConnectionFailure(probeHost, port).then(finish);
        else finish(error);
      };

      // Dialling and authenticating are still part of recovery. A transient
      // failure must not leave a retained server session marked DISCONNECTED.
      this.setStatus(isReconnect ? 'RECONNECTING' : 'CONNECTING');
      if (isStale()) return;

      try {
        // A page served over HTTPS may only open `wss://` or this machine (#858).
        const insecure = insecureServerError(probeHost, port);
        if (insecure) {
          fail(insecure);
          return;
        }
        this.ws = new WebSocket(this.currentServerUrl);
        if (needsWebKitIpSocketNudge(host)) new WebSocket(this.currentServerUrl).close();
      } catch (error) {
        fail(new Error(t('network.addressError', {
          url: this.currentServerUrl, error: error instanceof Error ? error.message : String(error),
        })));
        return;
      }

      const socket = attemptSocket = this.ws;
      this.connectionTimeout = setTimeout(() => {
        fail(new Error(t('network.timeout')), !isReconnect);
      }, 12000);

      socket.onopen = () => {
        if (isStale()) return;
        this.clearConnectionTimeout();
        const authRequestId = uuidv4();
        const auth: PendingAuthRequest = {
          requestId: authRequestId,
          timer: setTimeout(() => {
            fail(new Error(t('network.timeout')));
          }, 15000),
          resolve: (res) => {
            if (isStale() || this.pendingAuth !== auth) return;
            this.clearPendingAuth();
            this.iceServers = (res.iceServers ?? []).map((server) => ({ ...server }));
            this.reconnectAttempt = 0;
            this.hasEverConnected = true;
            this.connectedOnce = true;
            this.setStatus('CONNECTED');
            if (isStale()) return;
            this.startHeartbeat();
            this.emitScoped('network.connected', res);
            if (isStale()) return;
            this.pendingConnect = null;
            resolve(res);
          },
          reject: (error) => fail(error),
        };
        this.pendingAuth = auth;

        this.send(
          MessageType.AUTH_CONNECT,
          {
            protocolVersion: PROTOCOL_VERSION,
            protocolOffer: clientProtocolOffer(),
            guest: guest || undefined,
            publicKey: identity.publicKey,
            nickname,
            password: password || '',
            deviceId: getDeviceId(),
            appearOffline: settingsStore.appearOffline || undefined,
            brb: (!settingsStore.appearOffline && settingsStore.brb) || undefined,
            voiceAttentionOff: !settingsStore.voiceAttentionEnabled || undefined,
            customStatus: (!settingsStore.appearOffline && !settingsStore.brb && settingsStore.customStatusActive
              && settingsStore.customStatus) || undefined,
            // Only while an owner link is being accepted at this address (owner-claim).
            ownerClaim: this.dialled ? connectionStore.ownerClaimFor(this.dialled) : undefined,
          },
          authRequestId
        );
      };

      socket.onmessage = (event) => {
        if (isStale()) return;
        try {
          const message: ProtocolMessage = JSON.parse(event.data.toString());
          this.handleIncomingMessage(message);
        } catch (error) {
          console.error('Failed to parse incoming WebSocket message', error);
        }
      };

      socket.onclose = () => {
        if (isStale()) return;
        if (this.pendingConnect === attempt) {
          fail(new Error(t('network.genericConnectError')), !isReconnect);
          return;
        }
        this.handleSocketClosed();
      };

      socket.onerror = (err) => {
        console.warn('WebSocket error encountered:', err);
      };
    });
  }

  public disconnect(cause: DisconnectCause = 'local'): void {
    this.end(cause, true);
  }

  private end(cause: DisconnectCause, announce: boolean): void {
    clientLog.info('NETWORK', 'Disconnecting from server', { cause });
    // Emitting again after the socket already died would run the whole teardown
    // twice — and, with one client per server (#400), would ask the session
    // manager to drop a session while it is already being dropped.
    const wasLive = !this.manualDisconnect
      && (this.status !== 'DISCONNECTED' || this.lastConnectPayload !== null);
    this.connectionId = uuidv4();
    this.manualDisconnect = true;
    this.clearReconnect();
    this.stopHeartbeat();
    this.cancelPendingConnect(new DOMException('Connection was cancelled', 'AbortError'));
    this.lastConnectPayload = null;
    this.hasEverConnected = false;
    if (this.ws) {
      if (this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: MessageType.USER_LOGOUT, payload: {} }));
        } catch {}
      }
      // Detach before dropping the reference: a socket closed here fires `onclose`
      // asynchronously, and by then a new connect() may already have cleared
      // `manualDisconnect`, which used to restart the reconnect loop and null out
      // the brand new socket (#312).
      this.detachSocket(this.ws);
    }
    // Detaching skips `handleSocketClosed`, so in-flight requests are rejected
    // here instead of lingering until their own 8s timeout.
    this.rejectPendingRequests();
    this.setStatus('DISCONNECTED');
    if (wasLive && announce) this.emitScoped('network.disconnected', { cause } satisfies NetworkDisconnectedPayload);
  }

  private rejectPendingRequests(): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(t('network.connectionClosed')));
    }
    this.pendingRequests.clear();
    this.localVoiceLeaves.clear();
    this.localVoiceLeaveReplies = new WeakSet<object>();
  }

  /** Drops every handler of a socket and closes it, so it can no longer affect state. */
  private detachSocket(socket: WebSocket | null): void {
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {}
    if (this.ws === socket) this.ws = null;
  }

  private clearConnectionTimeout(): void {
    if (this.connectionTimeout) {
      clearTimeout(this.connectionTimeout);
      this.connectionTimeout = null;
    }
  }

  public send(...[type, payload, requestId]: OutgoingMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn(`Cannot send message ${type}, socket is not open.`);
      return;
    }

    const id = requestId || uuidv4();
    const message: ProtocolMessage = {
      type,
      requestId: id,
      payload,
    };

    this.ws.send(JSON.stringify(message));
    if (type === MessageType.VOICE_LEAVE && payload !== null && typeof payload === 'object'
      && 'channelId' in payload && typeof payload.channelId === 'string') {
      this.localVoiceLeaves.set(id, payload.channelId);
      if (this.localVoiceLeaves.size > 256) {
        const first = this.localVoiceLeaves.keys().next().value;
        if (first !== undefined) this.localVoiceLeaves.delete(first);
      }
    }
  }

  /**
   * Sends a message and settles with the payload of the server's answer. `T`
   * names what the caller expects back; the answer is not validated here, so
   * a caller that trusts its shape less parses it with the schema it knows.
   */
  public sendRequest<T = unknown>(...[type, payload, requestId, timeoutMs]: OutgoingRequest): Promise<T> {
    return this.request<T>(type, payload, requestId, timeoutMs);
  }

  /**
   * Forwards an SFU request the native screen runtime built: this app neither
   * writes nor reads its payload, which the server validates like any other.
   */
  public relayRequest<T = unknown>(type: NativeScreenRpcMethod, payload: Readonly<Record<string, unknown>>): Promise<T> {
    return this.request<T>(type, payload);
  }

  private request<T>(type: ClientMessageType, payload: unknown, customRequestId?: string, timeoutMs = 8000): Promise<T> {
    if (this.getStatus() !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      clientLog.warn('NETWORK', `Cannot request ${type}: server is not connected`);
      return Promise.reject(new Error(t('network.connectionClosed')));
    }
    const requestId = customRequestId || uuidv4();

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.has(requestId)) {
          this.pendingRequests.delete(requestId);
          if (type === MessageType.COMMAND_AUTOCOMPLETE || type === MessageType.COMMAND_AUDIO_PREVIEW) this.retireRequest(requestId);
          reject(new RequestTimeoutError(type));
        }
      }, timeoutMs);

      // The one place an answer becomes the type its caller asked for.
      this.pendingRequests.set(requestId, { resolve: reply => resolve(reply as T), reject, timer });
      const writer: MessageWriter = this;
      try {
        writer.send(type, payload, requestId);
      } catch (error) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(error);
      }
    });
  }

  private handleIncomingMessage(message: ProtocolMessage): void {
    const { type, requestId, payload } = message;
    const localEvent = LOCAL_EXECUTION_EVENTS.has(type);
    if (requestId && this.retiredRequests.has(requestId) && !localEvent) return;
    const leave: unknown = payload;
    if (type === MessageType.VOICE_USER_LEFT && requestId && leave !== null && typeof leave === 'object'
      && 'channelId' in leave && typeof leave.channelId === 'string'
      && this.localVoiceLeaves.get(requestId) === leave.channelId) {
      this.localVoiceLeaveReplies.add(leave);
    }

    if (type === MessageType.PONG) {
      this.lastPongAt = Date.now();
      return;
    }

    if (type === MessageType.IDENTITY_BANNED) {
      this.emitScoped('network.server_shutdown', { reason: identityBanMessage(payload) });
      this.disconnect('server');
      return;
    }
    if (type === MessageType.IDENTITY_SESSION_DISCONNECTED && !requestId) {
      this.emitScoped('network.server_shutdown', { reason: t('identity.sessionDisconnected') });
      this.disconnect('server');
      return;
    }
    if (type === MessageType.SERVER_SHUTDOWN) {
      const parsed = serverShutdownSchema.safeParse(payload);
      if (!parsed.success) {
        clientLog.warn('NETWORK', 'Invalid server shutdown notice');
        this.disconnect('server');
        return;
      }
      this.emitScoped('network.server_shutdown', {
        ...parsed.data, serverName: this.serverName || this.currentServerUrl, sessionKey: this.sessionKey,
      } satisfies ServerShutdownNotice);
      // An update restart is temporary: take the normal dropped-socket path so
      // the session reconnects and re-admits the call once the server is back.
      if (parsed.data.reasonCode === 'update') this.handleSocketClosed();
      else this.disconnect('server');
      return;
    }

    if (type === MessageType.SERVER_SETTINGS_UPDATED) this.captureServerName(payload);

    if (this.pendingAuth && requestId === this.pendingAuth.requestId) {
      if (type === MessageType.AUTH_CHALLENGE) {
        void this.respondToAuthChallenge(payload, requestId);
        return;
      }

      if (type === MessageType.AUTH_SUCCESS) {
        clientLog.info('NETWORK', 'Authentication successful');
        if (payload && typeof payload === 'object' && 'server' in payload) this.captureServerName(payload.server);
        // The first protected sign-in at this address pins its key; later ones keep it (#821).
        if (this.pendingAuth.serverKey && this.dialled) connectionStore.pinServerKey(this.dialled, this.pendingAuth.serverKey);
        this.pendingAuth.resolve(payload as AuthSuccessPayload);
        return;
      }

      if (type === MessageType.AUTH_FAILED) {
        const authFailed = payload as AuthFailedPayload;
        clientLog.error('NETWORK', 'Authentication failed', { message: authFailed.message });
        // The code tells whether trying again could ever help; servers that send none refuse the identity.
        const failure = authFailed.code === ProtocolErrorCode.IDENTITY_BANNED ? identityBanMessage(authFailed.ban)
          : authFailed.code === ProtocolErrorCode.GUEST_OWNER_REQUIRED ? t('identity.guestOwnerRequired')
            : authFailed.code === ProtocolErrorCode.OWNER_CLAIM_INVALID ? t('identity.ownerClaimInvalid')
              : authFailed.message || t('network.genericConnectError');
        if (authFailed.code === ProtocolErrorCode.IDENTITY_BANNED) this.emitScoped('network.server_shutdown', { reason: failure });
        this.pendingAuth.reject(new ProtocolRequestError(failure,
          authFailed.code ?? ProtocolErrorCode.UNAUTHORIZED));
        return;
      }

      if (type === MessageType.SERVER_ERROR) {
        const errorPayload = payload as ServerErrorPayload;
        const fallback = errorPayload.code === ProtocolErrorCode.PROTOCOL_VERSION_UNSUPPORTED
          ? legacyProtocolFallback(errorPayload.serverProtocolVersion, 'client') : null;
        if (fallback !== null && !this.pendingAuth.retriedProtocol && this.lastConnectPayload) {
          this.pendingAuth.retriedProtocol = true;
          this.send(MessageType.AUTH_CONNECT, {
            ...this.lastConnectPayload, protocolVersion: fallback,
            protocolOffer: clientProtocolOffer(), deviceId: getDeviceId(),
            appearOffline: settingsStore.appearOffline || undefined,
            brb: (!settingsStore.appearOffline && settingsStore.brb) || undefined,
            voiceAttentionOff: !settingsStore.voiceAttentionEnabled || undefined,
            customStatus: (!settingsStore.appearOffline && !settingsStore.brb && settingsStore.customStatusActive
              && settingsStore.customStatus) || undefined,
          }, requestId);
          return;
        }
        this.pendingAuth.reject(new ProtocolRequestError(
          translateProtocolError(errorPayload.code, errorPayload.message, errorPayload.serverProtocolVersion),
          errorPayload.code,
        ));
        return;
      }
    }

    if (requestId && this.pendingRequests.has(requestId) && !localEvent) {
      const pending = this.pendingRequests.get(requestId)!;
      clearTimeout(pending.timer);
      this.pendingRequests.delete(requestId);

      if (type === MessageType.SERVER_ERROR) {
        const errorPayload = payload as ServerErrorPayload;
        pending.reject(new ProtocolRequestError(translateProtocolError(errorPayload.code, errorPayload.message), errorPayload.code));
        return;
      }

      pending.resolve(payload);
    }

    this.emitServerMessage(type, payload, requestId);
  }

  private captureServerName(value: unknown): void {
    if (value && typeof value === 'object' && 'name' in value &&
        typeof value.name === 'string' && value.name.trim()) {
      this.serverName = value.name.trim().slice(0, 200);
    }
  }

  private async respondToAuthChallenge(payload: unknown, requestId?: string): Promise<void> {
    const auth = this.pendingAuth;
    const connectionId = this.connectionId;
    const address = this.dialled;
    if (!auth || !requestId || auth.requestId !== requestId || !address) return;
    const isCurrent = () => this.pendingAuth === auth && this.connectionId === connectionId;

    try {
      const challenge = authChallengeSchema.safeParse(payload);
      if (!challenge.success) throw new Error(t('network.genericConnectError'));
      if (this.lastConnectPayload?.guest && !challenge.data.protocol?.features.includes('guest-membership')) {
        auth.reject(new ProtocolRequestError(t('chat.featureUpdateRequired'), ProtocolErrorCode.FEATURE_REQUIRES_UPDATE));
        return;
      }
      // The app's own runtime proves a local key independently of a stale saved pin.
      const pendingLocalKey = localHostedServerKey(address);
      const localKey = pendingLocalKey ? await pendingLocalKey : undefined;
      if (!isCurrent()) return;
      const expectation = localKey ? { pinned: localKey } : connectionStore.serverKeyExpectation(address);
      const decision = decideServerKey(challenge.data, expectation,
        key => connectionStore.isServerKeyPinnedElsewhere(key, address));
      if (decision.kind === 'refuse') {
        clientLog.warn('NETWORK', 'Refused the server key presented at sign-in', { reason: decision.reason });
        auth.reject(new Error(t(SERVER_KEY_REFUSALS[decision.reason])));
        return;
      }
      const result = await window.api.signChallenge(challenge.data.nonce,
        decision.kind === 'bind' && 'serverSignature' in challenge.data
          ? { serverKey: decision.serverKey, serverSignature: challenge.data.serverSignature } : undefined);
      if (!isCurrent()) return;
      if ('refused' in result) {
        clientLog.warn('NETWORK', 'The server did not prove the key it presented at sign-in');
        auth.reject(new Error(t('network.serverKeyInvalid')));
        return;
      }
      auth.serverKey = decision.kind === 'bind' ? decision.serverKey : undefined;
      this.send(MessageType.AUTH_CHALLENGE_RESPONSE, { signature: result.signature }, requestId);
    } catch (error) {
      if (isCurrent()) auth.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private handleSocketClosed(): void {
    clientLog.warn('NETWORK', 'WebSocket connection closed');
    this.detachSocket(this.ws);
    this.stopHeartbeat();
    this.clearPendingAuth();
    this.rejectPendingRequests();

    if (this.manualDisconnect) {
      this.setStatus('DISCONNECTED');
      return;
    }

    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.manualDisconnect || !this.lastConnectPayload || !this.hasEverConnected) {
      this.setStatus('DISCONNECTED');
      return;
    }

    this.clearReconnect();
    const connectionId = this.connectionId;
    this.setStatus('RECONNECTING');
    if (this.manualDisconnect || this.connectionId !== connectionId) return;
    const step = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    // A restarting server drops every client in the same instant. Drawn around
    // each step, their retries arrive spread out instead of all at once.
    const delay = Math.round(step * (0.5 + Math.random()));
    this.reconnectAttempt++;

    this.emitScoped('network.reconnecting', { attempt: this.reconnectAttempt, delay });
    if (this.manualDisconnect || this.connectionId !== connectionId) return;

    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      void this.doReconnect();
    }, delay);
  }

  private async doReconnect(): Promise<void> {
    if (this.manualDisconnect || !this.lastConnectPayload) return;

    let connectionId = this.connectionId;
    try {
      console.log(`[NetworkClient] Trying to reconnect (attempt ${this.reconnectAttempt})...`);
      clientLog.info('NETWORK', `Reconnection attempt ${this.reconnectAttempt}`);
      const { clientId, publicKey, nickname, password, guest } = this.lastConnectPayload;
      const urlObj = new URL(this.currentServerUrl);
      const host = urlObj.hostname;
      const port = parseInt(urlObj.port, 10);

      const connected = this.connect(host, port, { clientId, publicKey, guest }, nickname, password, true);
      connectionId = this.connectionId;
      await connected;
    } catch (error) {
      // A leave, an online event or a manual connection can supersede this
      // attempt while its handshake is pending. Only its owner may retry.
      if (this.manualDisconnect || this.connectionId !== connectionId) return;
      if (error instanceof ProtocolRequestError && (error.code === ProtocolErrorCode.IDENTITY_BANNED
        || error.code === ProtocolErrorCode.GUEST_OWNER_REQUIRED || error.code === ProtocolErrorCode.FEATURE_REQUIRES_UPDATE)) {
        this.disconnect('server');
        return;
      }
      clientLog.warn('NETWORK', `Reconnection attempt ${this.reconnectAttempt} failed`, {
        error: error instanceof Error ? error.message : String(error),
      });
      this.scheduleReconnect();
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
  }

  private clearPendingAuth(): void {
    if (!this.pendingAuth) return;
    clearTimeout(this.pendingAuth.timer);
    this.pendingAuth = null;
  }

  private cancelPendingConnect(error: Error): void {
    this.clearConnectionTimeout();
    this.clearPendingAuth();
    const pending = this.pendingConnect;
    this.pendingConnect = null;
    pending?.reject(error);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastPongAt = Date.now();
    this.heartbeatInterval = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

      if (Date.now() - this.lastPongAt > NetworkClient.HEARTBEAT_TIMEOUT_MS) {
        clientLog.error('NETWORK', 'Heartbeat timeout — connection considered dead, forcing reconnect');
        console.warn('[NetworkClient] Heartbeat timeout, connection considered dead. Forcing reconnect.');
        this.handleSocketClosed();
        return;
      }

      try {
        this.ws.send(JSON.stringify({ type: MessageType.PING, payload: { timestamp: Date.now() } }));
      } catch {}
    }, NetworkClient.HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emitScoped('network.status', status);
  }
}

export function createNetworkClient(): NetworkClient {
  return new NetworkClient();
}

let activeNetworkClient = createNetworkClient();

export function setActiveNetworkClient(client: NetworkClient): void {
  activeNetworkClient = client;
}

export function getActiveNetworkClient(): NetworkClient {
  return activeNetworkClient;
}

export const networkClient = createActiveProxy<NetworkClient>(() => activeNetworkClient);
