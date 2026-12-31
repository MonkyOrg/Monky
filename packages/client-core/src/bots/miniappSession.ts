import {
  BOT_SCREEN_CSP, BOT_SCREEN_LIMITS, BOT_STORAGE_LIMITS, botDeviceStorageRequestSchema, botScreenActionSchema, botScreenDocumentConsentSchema,
  type BotDeviceStorageDocumentState, type BotDeviceStorageRequest, type BotDeviceStorageResponse, type BotDeviceStorageStatus,
  type BotLocale, type BotScreen, type BotScreenAction, type BotScreenBeforeCloseReason, type BotScreenCloseReason,
  type BotScreenDocumentConsent, type BotScreenJson, type BotScreenViewer,
} from '@monky/shared';
import { randomId } from '../errors';

/**
 * The application's side of an open HTML miniapp, the same on the desktop, on the web and on phones: what its
 * isolated document receives, what is accepted from it and how a view closes. Each platform only creates the
 * document's page and carries the messages.
 */

/** Storage on this device as the open view sees it. */
export type MiniappStorageState = Pick<BotDeviceStorageDocumentState, 'status' | 'usage'>;

/** What the document receives about its storage; never the scope, the bot or the usage. */
export interface MiniappStorageStatusMessage {
  type: 'storage-status';
  status: BotDeviceStorageStatus;
}

/** What the document starts with, before any message. */
export interface MiniappSeed {
  viewer: BotScreenViewer;
  state: BotScreenJson;
  revision: number;
  actionBytes: number;
  depth: number;
  volume: number;
  storageBytes: number;
  visible: boolean;
}

export type MiniappUpdate = { type: 'state'; state: BotScreenJson; revision: number } | { type: 'locale'; locale: BotLocale }
  | { type: 'volume'; volume: number } | { type: 'visibility'; visible: boolean } | MiniappStorageStatusMessage
  | { type: 'beforeClose'; id: string; reason: BotScreenBeforeCloseReason } | { type: 'close'; reason: BotScreenCloseReason };

/** Lifecycle messages from the bridge; actions keep their own `{ action, payload, revision }` shape. */
export type MiniappControl = { type: 'hooks'; beforeClose: boolean; close: boolean } | { type: 'beforeCloseAck'; id: string }
  | { type: 'beforeCloseResult'; id: string; proceed: boolean } | { type: 'closed' };

/** Sent apart from the other messages, after any download the miniapp started while answering `beforeClose`. */
export type MiniappHandOff = { type: 'monky-screen-handoff'; id: string };

/** Source text of the functions that run inside the document, before the bot's own scripts. */
export interface MiniappBridgeSource {
  bootstrap: string;
  volume: string;
  storage: string;
}

interface PendingBeforeClose {
  id: string;
  resolve: (proceed: boolean) => void;
  /** The acknowledgement deadline; once the miniapp agreed to close, the hand-off deadline. */
  timer: Timer | null;
  acknowledged: boolean;
  proceeding: boolean;
  handedOff: boolean;
}

type Timer = ReturnType<typeof setTimeout>;

/** A responsive bridge acknowledges at once, so silence means the document is stuck. */
const BEFORE_CLOSE_ACK_MS = 3000;
/** The hand-off normally arrives within milliseconds; a page that broke it only delays its close. */
const HAND_OFF_FALLBACK_MS = 1000;
/** How long a closing view may run hidden and muted for its onClose handlers to finish. */
const CLOSE_GRACE_MS = 5000;
/** Bridges announce hooks only when they change; a flood is not legitimate use. */
const HOOK_ANNOUNCEMENTS_PER_SECOND = 20;
const STORAGE_REQUESTS_PER_SECOND = 20;
const STORAGE_REQUESTS_IN_FLIGHT = 8;
/** How many miniapp documents one person keeps open at once, closing ones included. */
export const MINIAPP_DOCUMENTS = 2;

/** 0 mutes, 1 keeps the miniapp's own levels and 2 doubles its Web Audio output. */
export function miniappOutputVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.min(2, Math.max(0, volume)) : 1;
}

/** The whole document of a miniapp: Monky's bridge, then the bot's HTML, under the miniapp's content policy. */
export function miniappDocument(
  screen: BotScreen, viewer: BotScreenViewer, bridge: MiniappBridgeSource, volume = 1, visible = true,
): string {
  if (screen.kind === 'browser') throw new Error('A native browser cannot become an HTML miniapp document.');
  const seed: MiniappSeed = {
    viewer, state: screen.state, revision: screen.revision,
    actionBytes: BOT_SCREEN_LIMITS.actionBytes, storageBytes: BOT_STORAGE_LIMITS.objectBytes,
    depth: BOT_SCREEN_LIMITS.jsonDepth, volume: miniappOutputVolume(volume), visible,
  };
  const serialized = JSON.stringify(seed).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="${BOT_SCREEN_CSP}">` +
    `<script>(${bridge.bootstrap})(${serialized},${bridge.volume},${bridge.storage});</script></head><body>${screen.html}</body></html>`;
}

/** Whether what the person allowed is for this exact instance, under the current policy. */
export function miniappConsentMatches(screen: BotScreen, consent: BotScreenDocumentConsent): boolean {
  return botScreenDocumentConsentSchema.safeParse(consent).success && consent.screenId === screen.id
    && consent.instanceId === screen.instanceId && consent.botId === screen.botId;
}

/** Strict parsing of the bridge's lifecycle messages; anything else is ignored. */
function miniappControl(data: object): MiniappControl | null {
  if (!('type' in data)) return null;
  const keys = Object.keys(data).sort().join();
  if (data.type === 'hooks' && keys === 'beforeClose,close,type' && 'beforeClose' in data && 'close' in data &&
      typeof data.beforeClose === 'boolean' && typeof data.close === 'boolean') {
    return { type: 'hooks', beforeClose: data.beforeClose, close: data.close };
  }
  if (data.type === 'beforeCloseAck' && keys === 'id,type' && 'id' in data && typeof data.id === 'string') {
    return { type: 'beforeCloseAck', id: data.id };
  }
  if (data.type === 'beforeCloseResult' && keys === 'id,proceed,type' && 'id' in data && 'proceed' in data &&
      typeof data.id === 'string' && typeof data.proceed === 'boolean') {
    return { type: 'beforeCloseResult', id: data.id, proceed: data.proceed };
  }
  return data.type === 'closed' && keys === 'type' ? { type: 'closed' } : null;
}

/** Validates a storage request from the miniapp document before it reaches the device's storage. */
export function readMiniappStorageRequest(data: unknown): { id: number; request: BotDeviceStorageRequest } | null {
  if (typeof data !== 'object' || data === null || !('type' in data) || data.type !== 'storage' || !('id' in data) ||
      typeof data.id !== 'number' || !Number.isSafeInteger(data.id) || data.id <= 0) return null;
  const { type: _type, id, ...message } = data;
  const value = 'value' in message && typeof message.value === 'object' && message.value !== null &&
    'bytes' in message.value && message.value.bytes instanceof ArrayBuffer
    ? { ...message.value, bytes: new Uint8Array(message.value.bytes) } : 'value' in message ? message.value : undefined;
  const parsed = botDeviceStorageRequestSchema.safeParse(value === undefined ? message : { ...message, value });
  return parsed.success ? { id, request: parsed.data } : null;
}

/** The answer posted back to the document; bytes are transferred, never shared. */
export function miniappStorageResult(id: number, response: BotDeviceStorageResponse): { message: object; transfer: ArrayBuffer[] } {
  const usage = response.usage ? { usedBytes: response.usage.usedBytes, maxBytes: response.usage.maxBytes, level: response.usage.level } : null;
  if (!response.ok) return { message: { type: 'storage-result', id, ok: false, reason: response.reason, usage }, transfer: [] };
  switch (response.op) {
    case 'get': {
      if (!response.value) return { message: { type: 'storage-result', id, ok: true, value: null, usage }, transfer: [] };
      if (response.value.kind === 'text') {
        return { message: { type: 'storage-result', id, ok: true, value: { kind: 'text', text: response.value.text }, usage }, transfer: [] };
      }
      const bytes = new Uint8Array(response.value.bytes).buffer;
      return { message: { type: 'storage-result', id, ok: true, value: { kind: 'bytes', bytes }, usage }, transfer: [bytes] };
    }
    case 'remove':
      return { message: { type: 'storage-result', id, ok: true, removed: response.removed, usage }, transfer: [] };
    case 'list':
      return { message: { type: 'storage-result', id, ok: true, keys: response.keys, usage }, transfer: [] };
    default:
      return { message: { type: 'storage-result', id, ok: true, usage }, transfer: [] };
  }
}

/** The storage one open document reaches, already bound to what the person allowed for it. */
export interface MiniappStorageAccess {
  state(): Promise<BotDeviceStorageDocumentState>;
  request(request: BotDeviceStorageRequest): Promise<BotDeviceStorageResponse>;
}

export interface MiniappSessionHost {
  /** Delivers a message to the document; only called while it is connected. */
  post(message: object, transfer: ArrayBuffer[]): void;
  onAction(action: BotScreenAction): void;
  onStorage(state: MiniappStorageState): void;
  /** The closing document finished, or ran out of time: discard its page. */
  onClosed(): void;
}

/** One open view of an HTML miniapp, bound to one instance. The page's own state never decides anything here. */
export class MiniappSession {
  private connected = false;
  /** The page went elsewhere: this view never gets a bridge again. */
  private cut = false;
  private closing = false;
  private disposed = false;
  private hooks = { beforeClose: false, close: false };
  private pendingBeforeClose: PendingBeforeClose | null = null;
  private closeTimer: Timer | null = null;
  private windowStart = 0;
  private count = 0;
  private hookWindowStart = 0;
  private hookCount = 0;
  private volume: number;
  private storage: MiniappStorageState = { status: 'unavailable', usage: null };
  private storageAccess: MiniappStorageAccess | null = null;
  private storageScopeId: string | null = null;
  private storageWindowStart = 0;
  private storageCount = 0;
  private storageInFlight = 0;
  private storageRefresh = 0;

  constructor(
    private snapshot: BotScreen, private locale: BotLocale, volume: number, private visible: boolean,
    private readonly host: MiniappSessionHost,
  ) {
    this.volume = miniappOutputVolume(volume);
  }

  /** The storage of the document; its state follows with `refreshStorage`. */
  attachStorage(access: MiniappStorageAccess): void {
    this.storageAccess = access;
  }

  /** The person may change the preference in the bot settings while the view is open. */
  async refreshStorage(): Promise<void> {
    const access = this.storageAccess;
    if (!access || this.disposed) return;
    const generation = ++this.storageRefresh;
    try {
      const state = await access.state();
      if (this.disposed || access !== this.storageAccess || generation !== this.storageRefresh) return;
      this.storageScopeId = state.scopeId;
      this.applyStorage({ status: state.status, usage: state.usage });
    } catch (error: unknown) {
      if (!this.disposed) console.warn('[Bot screens] Could not read the miniapp storage state.', error);
    }
  }

  /** Something changed in a scope of the device's storage; another miniapp's is not this one's business. */
  storageChanged(scopeId: string): void {
    if (scopeId === this.storageScopeId) void this.refreshStorage();
  }

  /** The document loaded and holds its end of the bridge: brings it up to date with what changed meanwhile. */
  connect(): void {
    if (this.disposed || this.connected || this.cut) return;
    this.connected = true;
    this.post({ type: 'state', state: this.snapshot.state, revision: this.snapshot.revision });
    this.post({ type: 'locale', locale: this.locale });
    // The document started with the volume of its creation; it may have changed while loading.
    this.post({ type: 'volume', volume: this.volume });
    this.post({ type: 'storage-status', status: this.storage.status });
    // So may its place: the person can browse elsewhere while it loads.
    this.post({ type: 'visibility', visible: this.visible });
  }

  /**
   * The page went elsewhere: the new one inherits neither the bridge nor the lifecycle hooks. False when the view
   * was only waiting for the old page to close, so nothing is left to keep.
   */
  disconnect(): boolean {
    this.cut = true;
    this.connected = false;
    this.hooks = { beforeClose: false, close: false };
    this.settleBeforeClose(true);
    return !this.closing;
  }

  update(screen: BotScreen): void {
    if (this.disposed || this.closing || screen.id !== this.snapshot.id || screen.instanceId !== this.snapshot.instanceId
      || screen.channelId !== this.snapshot.channelId || screen.botId !== this.snapshot.botId || screen.revision <= this.snapshot.revision) return;
    this.snapshot = screen;
    this.post({ type: 'state', state: screen.state, revision: screen.revision });
  }

  setLocale(locale: BotLocale): void {
    if (this.disposed || this.closing || locale === this.locale) return;
    this.locale = locale;
    this.post({ type: 'locale', locale });
  }

  setVolume(volume: number): void {
    const next = miniappOutputVolume(volume);
    if (this.disposed || this.closing || next === this.volume) return;
    this.volume = next;
    this.post({ type: 'volume', volume: next });
  }

  /** Whether the person can see the view. */
  setVisible(visible: boolean): void {
    if (this.disposed || this.closing || visible === this.visible) return;
    this.visible = visible;
    this.post({ type: 'visibility', visible });
  }

  get isClosing(): boolean {
    return this.closing;
  }

  /** Whether a question to the miniapp is still waiting for its answer. */
  get isConfirmingClose(): boolean {
    return this.pendingBeforeClose !== null;
  }

  /** Whether a close this person asks for must first wait for the miniapp's onBeforeClose. */
  get asksBeforeClose(): boolean {
    return !this.disposed && !this.closing && this.connected && this.hooks.beforeClose;
  }

  /** Whether closing leaves the document running for a while, hidden and muted, for its onClose handlers. */
  get runsOnClose(): boolean {
    return !this.disposed && !this.closing && this.connected && this.hooks.close;
  }

  /**
   * Resolves whether to go on closing: the miniapp's answer, or `true` when it is stuck, gone or
   * was overridden with **Close now**. The person can always leave.
   */
  requestBeforeClose(reason: BotScreenBeforeCloseReason): Promise<boolean> {
    if (!this.asksBeforeClose) return Promise.resolve(true);
    if (this.pendingBeforeClose) return Promise.resolve(false);
    return new Promise((resolve) => {
      const pending: PendingBeforeClose = {
        id: randomId(), resolve, timer: null, acknowledged: false, proceeding: false, handedOff: false,
      };
      pending.timer = this.settleLater(pending, BEFORE_CLOSE_ACK_MS);
      this.pendingBeforeClose = pending;
      this.post({ type: 'beforeClose', id: pending.id, reason });
    });
  }

  /** **Close now**, or a close that never waits: stops waiting for the miniapp's answer. */
  forceClose(): void {
    this.settleBeforeClose(true);
  }

  /** Starts the close of a view already hidden: no state or actions any more, and `onClosed` within CLOSE_GRACE_MS. */
  close(reason: BotScreenCloseReason): void {
    if (this.disposed || this.closing) return;
    this.settleBeforeClose(true);
    this.closing = true;
    this.post({ type: 'close', reason });
    this.closeTimer = setTimeout(() => this.host.onClosed(), CLOSE_GRACE_MS);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.closeTimer !== null) clearTimeout(this.closeTimer);
    this.closeTimer = null;
    this.settleBeforeClose(true);
    this.storageAccess = null;
  }

  /** A message from the document, untrusted. */
  receive(data: unknown): void {
    if (this.disposed || !this.connected || typeof data !== 'object' || data === null) return;
    // Before lifecycle messages and the closing check: onClose handlers save through it.
    if ('type' in data && data.type === 'storage') {
      void this.handleStorage(data);
      return;
    }
    if ('type' in data) {
      this.control(data);
      return;
    }
    // A closing view has no bridge: its actions are dropped, not queued.
    if (this.closing) return;
    const now = Date.now();
    if (now - this.windowStart >= 1000) { this.windowStart = now; this.count = 0; }
    if (++this.count > BOT_SCREEN_LIMITS.actionsPerSecond) return;
    if (!('action' in data) || !('payload' in data) || !('revision' in data)
      || Object.keys(data).some((key) => key !== 'action' && key !== 'payload' && key !== 'revision')) return;
    const parsed = botScreenActionSchema.safeParse({
      id: this.snapshot.id, instanceId: this.snapshot.instanceId, action: data.action, payload: data.payload,
      // Use the revision actually rendered in the document, not a newer state still in transit to it.
      revision: data.revision, actionId: randomId(),
    });
    if (parsed.success) this.host.onAction(parsed.data);
  }

  /** A hand-off may come from anything in the page; only the pending request's own ID counts. */
  receiveHandOff(data: unknown): void {
    const pending = this.pendingBeforeClose;
    if (!pending || !data || typeof data !== 'object' || !('type' in data) || !('id' in data)
      || data.type !== 'monky-screen-handoff' || data.id !== pending.id || Object.keys(data).length !== 2) return;
    pending.handedOff = true;
    if (pending.proceeding) this.settleBeforeClose(true);
  }

  private post(message: MiniappUpdate): void {
    if (this.connected) this.host.post(message, []);
  }

  private applyStorage(state: MiniappStorageState): void {
    const statusChanged = state.status !== this.storage.status;
    this.storage = state;
    if (statusChanged) this.post({ type: 'storage-status', status: state.status });
    this.host.onStorage(state);
  }

  private control(data: object): void {
    const message = miniappControl(data);
    if (!message) return;
    if (message.type === 'hooks') {
      const now = Date.now();
      if (now - this.hookWindowStart >= 1000) { this.hookWindowStart = now; this.hookCount = 0; }
      if (++this.hookCount > HOOK_ANNOUNCEMENTS_PER_SECOND || this.closing) return;
      this.hooks = { beforeClose: message.beforeClose, close: message.close };
    } else if (message.type === 'beforeCloseAck') {
      const pending = this.pendingBeforeClose;
      if (pending?.id !== message.id || pending.acknowledged || pending.proceeding) return;
      // Responsive: from now on the miniapp may take as long as its person needs.
      pending.acknowledged = true;
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.timer = null;
    } else if (message.type === 'beforeCloseResult') {
      const pending = this.pendingBeforeClose;
      if (pending?.id !== message.id || pending.proceeding) return;
      if (!message.proceed || pending.handedOff) {
        this.settleBeforeClose(message.proceed);
        return;
      }
      // Closing now could discard a download the person just started: wait for the hand-off.
      pending.proceeding = true;
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.timer = this.settleLater(pending, HAND_OFF_FALLBACK_MS);
    } else if (this.closing) this.host.onClosed();
  }

  private settleLater(pending: PendingBeforeClose, delay: number): Timer {
    return setTimeout(() => {
      if (this.pendingBeforeClose === pending) this.settleBeforeClose(true);
    }, delay);
  }

  private settleBeforeClose(proceed: boolean): void {
    const pending = this.pendingBeforeClose;
    if (!pending) return;
    this.pendingBeforeClose = null;
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.resolve(proceed);
  }

  /** Requests from the document are bounded here and again where they are answered. */
  private async handleStorage(data: object): Promise<void> {
    const input = readMiniappStorageRequest(data);
    const id = input?.id ?? ('id' in data && typeof data.id === 'number' && Number.isSafeInteger(data.id) ? data.id : null);
    const reply = (message: object, transfer: ArrayBuffer[] = []): void => {
      if (!this.disposed && this.connected) this.host.post(message, transfer);
    };
    if (id === null) return;
    if (!input) {
      reply({ type: 'storage-result', id, ok: false, reason: 'invalid', usage: null });
      return;
    }
    const now = Date.now();
    if (now - this.storageWindowStart >= 1000) { this.storageWindowStart = now; this.storageCount = 0; }
    const access = this.storageAccess;
    if (!access || ++this.storageCount > STORAGE_REQUESTS_PER_SECOND || this.storageInFlight >= STORAGE_REQUESTS_IN_FLIGHT) {
      reply({ type: 'storage-result', id, ok: false, reason: access ? 'busy' : 'unavailable', usage: null });
      return;
    }
    this.storageInFlight++;
    try {
      const response = await access.request(input.request);
      if (this.disposed || access !== this.storageAccess) return;
      const { message, transfer } = miniappStorageResult(input.id, response);
      reply(message, transfer);
      if (response.usage) this.applyStorage({ status: this.storage.status, usage: response.usage });
      // A refusal may mean the person changed the preference meanwhile.
      if (!response.ok && (response.reason === 'denied' || response.reason === 'unavailable')) void this.refreshStorage();
    } catch (error: unknown) {
      console.warn('[Bot screens] A miniapp storage request failed.', error);
      reply({ type: 'storage-result', id, ok: false, reason: 'failed', usage: null });
    } finally {
      this.storageInFlight--;
    }
  }
}
