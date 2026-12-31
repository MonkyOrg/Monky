import {
  DM_DEFAULT_MAX_FILE_BYTES,
  DM_TYPING_TTL_MS,
  normalizePublicKeyHex,
  type DmApi,
  type DmConversationPage,
  type DmConversationSummary,
  type DmDispatch,
  type DmEvent,
  type DmFailure,
  type DmMessageView,
  type DmOutgoingFile,
  type DmPeerView,
  type DmResult,
  type DmSelfProfile,
  type DmSelfProfileInput,
  type DmSnapshot,
  type MessageConcealRequest,
  type MessageForward,
} from '@monky/shared';
import { EventBus } from '../events/EventBus';
import type { CoreLogger } from '../log';
import { locateFriends, type FriendPlace, type WhereaboutsSession } from '../profile/whereabouts';
import { DmTransport, type DmTransportHost } from './DmTransport';

const EMPTY: DmSnapshot = {
  me: null,
  peers: [],
  conversations: [],
  settings: { maxFileBytes: DM_DEFAULT_MAX_FILE_BYTES },
};

export interface DmConversationState {
  peer: string;
  messages: DmMessageView[];
  hasMore: boolean;
  peerReadAt: number;
  loading: boolean;
}

/**
 * What the composer of a conversation held when it left the screen (R-CHAT-8):
 * switching to another friend or to a server, or the Home being redrawn, no
 * longer throws away the text, the files picked or the message being answered.
 * Kept in memory only, like the drafts of server channels.
 */
export interface DmComposerDraft<TFile> {
  text: string;
  replyTo: string | null;
  files: TFile[];
  /** Set while the message will go out hidden. */
  conceal?: MessageConcealRequest;
  /** An edit of a sent message not saved yet; `text` is then what was being typed before it. */
  editing: { messageId: string; content: string } | null;
}

export interface DmAttachmentProgressEvent {
  peer: string;
  messageId: string;
  fileId: string;
}

/** What the DM store announces on its own bus (`dmStore.bus`). */
export interface DmEvents {
  /** A new snapshot of friends, conversations and settings, or the own profile shown with it. */
  changed: void;
  /** The messages of one conversation changed. */
  messages: { peer: string };
  incoming: { peer: string; message: DmMessageView };
  'friend-request': { peer: string; nickname: string };
  'friend-accepted': { peer: string; nickname: string };
  'self-profile': { profile: DmSelfProfile };
  'attachment-progress': DmAttachmentProgressEvent;
  typing: { peer: string };
  /** A friend came online or went offline, or moved between servers and voice channels. */
  presence: void;
}

/** What the DM store needs from the app. */
export interface DmStoreHost {
  /** The app's server connections, which carry the DMs. */
  readonly relay: DmTransportHost;
  /** The same connections, with what they show of who is in each voice channel. */
  places(): readonly WhereaboutsSession[];
  /** Whether the person is looking at the app: a message arriving in the open conversation is read only then. */
  hasFocus(): boolean;
  readonly log: CoreLogger;
}

/**
 * Friends and direct messages, as every app shows them (#743).
 *
 * The DM engine (`@monky/dm`, in the desktop's main process, the page or the
 * phone) owns keys, history and the outbox; this store mirrors what the UI
 * needs and hands every resulting dispatch to the transport. `TFile` is what
 * the app's composer holds for a picked file.
 */
export class DmStore<TFile> {
  readonly bus = new EventBus<DmEvents>();
  private api: DmApi | null = null;
  private transport: DmTransport | null = null;
  private snapshotValue: DmSnapshot = EMPTY;
  private readonly conversations = new Map<string, DmConversationState>();
  private readonly drafts = new Map<string, DmComposerDraft<TFile>>();
  private readonly typingUntil = new Map<string, number>();
  private readonly typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastTypingSent = new Map<string, number>();
  private offEvent: (() => void) | null = null;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private presenceSignature = '';
  private places = new Map<string, FriendPlace[]>();
  private firstSnapshotPending = false;
  /** Conversation currently on screen (marks read, silences notifications). */
  activePeer: string | null = null;

  constructor(private readonly host: DmStoreHost) {}

  get available(): boolean {
    return this.api !== null;
  }

  /**
   * True from init() until the first snapshot arrives or fails: Home is drawn
   * before the store opens, and an empty list then means "still loading".
   */
  get loading(): boolean {
    return this.firstSnapshotPending;
  }

  get snapshot(): DmSnapshot {
    return this.snapshotValue;
  }

  /** Starts on the DMs of the engine `api` answers for; a store already started keeps its engine. */
  async start(api: DmApi): Promise<void> {
    if (this.api) return;
    this.api = api;
    this.firstSnapshotPending = true;
    this.transport = new DmTransport(api, this.host.relay);
    this.offEvent = api.onEvent((event) => this.onEvent(event));
    try {
      await this.reload();
    } finally {
      if (this.firstSnapshotPending) {
        this.firstSnapshotPending = false;
        this.bus.emit('changed');
      }
    }
    this.transport.start();
    // Presence comes from the servers, not from the main process.
    this.presenceTimer = setInterval(() => this.checkPresence(), 2_000);
  }

  /** After an identity import the main process opens another store. */
  async reload(): Promise<void> {
    if (!this.api) return;
    // Drafts belong to the conversations of the identity that was there before.
    this.drafts.clear();
    const result = await this.api.snapshot();
    if (result.ok) this.applySnapshot(result.value);
    for (const peer of [...this.conversations.keys()]) void this.loadConversation(peer);
  }

  dispose(): void {
    this.offEvent?.();
    this.offEvent = null;
    this.transport?.stop();
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    this.presenceTimer = null;
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  peer(key: string): DmPeerView | undefined {
    const normalized = normalizeKey(key);
    return this.snapshotValue.peers.find((peer) => peer.publicKey === normalized);
  }

  friends(): DmPeerView[] {
    return this.snapshotValue.peers
      .filter((peer) => peer.relation === 'friend' && !peer.blocked)
      .sort((a, b) => a.nickname.localeCompare(b.nickname));
  }

  pending(): DmPeerView[] {
    return this.snapshotValue.peers
      .filter((peer) => (peer.relation === 'incoming' || peer.relation === 'outgoing') && !peer.blocked)
      .sort((a, b) => (b.requestedAt ?? 0) - (a.requestedAt ?? 0));
  }

  blocked(): DmPeerView[] {
    return this.snapshotValue.peers.filter((peer) => peer.blocked).sort((a, b) => a.nickname.localeCompare(b.nickname));
  }

  incomingRequests(): number {
    return this.snapshotValue.peers.filter((peer) => peer.relation === 'incoming' && !peer.blocked).length;
  }

  conversationList(): DmConversationSummary[] {
    return this.snapshotValue.conversations
      .filter((conversation) => !conversation.hidden)
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt);
  }

  unreadTotal(): number {
    return this.snapshotValue.conversations.reduce((sum, conversation) => sum + conversation.unread, 0);
  }

  /** Marks every conversation with unread messages as read (Home menu). */
  async markAllRead(): Promise<void> {
    const peers = this.snapshotValue.conversations
      .filter((conversation) => conversation.unread > 0)
      .map((conversation) => conversation.peer);
    await Promise.all(peers.map((peer) => this.markRead(peer)));
  }

  isOnline(peer: string): boolean {
    return this.transport?.isReachable(normalizeKey(peer)) ?? false;
  }

  /** Servers and voice channels where a friend is seen right now, voice first; empty when they are on none in common. */
  placesOf(peer: string): readonly FriendPlace[] {
    return this.places.get(normalizeKey(peer)) ?? [];
  }

  isTyping(peer: string): boolean {
    return (this.typingUntil.get(peer) ?? 0) > Date.now();
  }

  conversation(peer: string): DmConversationState | undefined {
    return this.conversations.get(normalizeKey(peer));
  }

  draft(peer: string): DmComposerDraft<TFile> | undefined {
    return this.drafts.get(normalizeKey(peer));
  }

  /** Remembers the composer of a conversation leaving the screen; an empty one forgets it. */
  setDraft(peer: string, draft: DmComposerDraft<TFile> | null): void {
    const key = normalizeKey(peer);
    if (!draft || (draft.text.length === 0 && !draft.replyTo && draft.files.length === 0 && !draft.editing && !draft.conceal)) {
      this.drafts.delete(key);
      return;
    }
    this.drafts.set(key, draft);
  }

  // ---------------------------------------------------------------------------
  // Friends
  // ---------------------------------------------------------------------------

  sendFriendRequest(peer: string, nickname?: string): Promise<DmFailure | null> {
    return this.run((api) => api.sendFriendRequest(normalizeKey(peer), nickname));
  }

  acceptFriend(peer: string): Promise<DmFailure | null> {
    return this.run((api) => api.acceptFriend(peer));
  }

  declineFriend(peer: string): Promise<DmFailure | null> {
    return this.run((api) => api.declineFriend(peer));
  }

  cancelFriendRequest(peer: string): Promise<DmFailure | null> {
    return this.run((api) => api.cancelFriendRequest(peer));
  }

  removeFriend(peer: string): Promise<DmFailure | null> {
    return this.run((api) => api.removeFriend(peer));
  }

  block(peer: string, nickname?: string): Promise<DmFailure | null> {
    return this.run((api) => api.block(normalizeKey(peer), nickname));
  }

  unblock(peer: string): Promise<DmFailure | null> {
    return this.run((api) => api.unblock(peer));
  }

  observe(peer: string, nickname: string, avatar: string | null): void {
    void this.api?.observePeer({ publicKey: normalizeKey(peer), nickname, avatar });
  }

  updateMaxFileBytes(maxFileBytes: number): Promise<DmFailure | null> {
    return this.run((api) => api.updateSettings({ maxFileBytes }));
  }

  // ---------------------------------------------------------------------------
  // Conversations
  // ---------------------------------------------------------------------------

  async open(peer: string): Promise<void> {
    const key = normalizeKey(peer);
    this.activePeer = key;
    await this.api?.openConversation(key);
    await this.loadConversation(key);
    await this.markRead(key);
  }

  /** Leaves the conversation screen; the DM stays in the list. */
  leave(peer: string): void {
    if (this.activePeer === normalizeKey(peer)) this.activePeer = null;
  }

  /** Removes the DM from the sidebar list until a new message arrives. */
  hide(peer: string): void {
    const key = normalizeKey(peer);
    if (this.activePeer === key) this.activePeer = null;
    void this.api?.closeConversation(key);
  }

  async loadConversation(peer: string): Promise<void> {
    if (!this.api) return;
    const result = await this.api.conversation(peer, null, 60);
    if (!result.ok) return;
    this.storePage(result.value, true);
  }

  async loadOlder(peer: string): Promise<void> {
    const state = this.conversations.get(peer);
    if (!this.api || !state || !state.hasMore || state.loading) return;
    state.loading = true;
    try {
      const result = await this.api.conversation(peer, state.messages[0]?.id ?? null, 60);
      if (result.ok) this.storePage(result.value, false);
    } finally {
      state.loading = false;
    }
  }

  /** One page read for someone other than the screen: nothing is stored, opened or marked read. */
  async page(peer: string, before: string | null, limit: number): Promise<DmResult<DmConversationPage>> {
    if (!this.api) return { ok: false, error: unavailable() };
    return this.api.conversation(normalizeKey(peer), before, limit);
  }

  sendMessage(
    peer: string, content: string, files: DmOutgoingFile[] = [], replyTo: string | null = null,
    forwarded: MessageForward | null = null, conceal: MessageConcealRequest | null = null,
  ): Promise<DmFailure | null> {
    return this.run((api) => api.sendMessage({
      peer, content, files, replyTo, ...(forwarded ? { forwarded } : {}), ...(conceal ? { conceal } : {}),
    }));
  }

  /** Hides an own message, changes its reason or, with null, shows it again. */
  concealMessage(peer: string, messageId: string, conceal: MessageConcealRequest | null): Promise<DmFailure | null> {
    return this.run((api) => api.concealMessage(peer, messageId, conceal));
  }

  editMessage(peer: string, messageId: string, content: string): Promise<DmFailure | null> {
    return this.run((api) => api.editMessage(peer, messageId, content));
  }

  resendMessage(peer: string, messageId: string): Promise<DmFailure | null> {
    return this.run((api) => api.resendMessage(peer, messageId));
  }

  deleteMessage(peer: string, messageId: string): Promise<DmFailure | null> {
    return this.run((api) => api.deleteMessage(peer, messageId));
  }

  react(peer: string, messageId: string, emoji: string, add: boolean): Promise<DmFailure | null> {
    return this.run((api) => api.react(peer, messageId, emoji, add));
  }

  async markRead(peer: string): Promise<void> {
    if (!this.snapshotValue.conversations.some((conversation) => conversation.peer === peer)) return;
    await this.run((api) => api.markRead(peer));
  }

  typing(peer: string): void {
    const now = Date.now();
    if (now - (this.lastTypingSent.get(peer) ?? 0) < DM_TYPING_TTL_MS / 2) return;
    this.lastTypingSent.set(peer, now);
    void this.run((api) => api.typing(peer));
  }

  retryAttachment(peer: string, messageId: string, fileId: string): Promise<DmFailure | null> {
    return this.run((api) => api.retryAttachment(peer, messageId, fileId));
  }

  async readAttachment(peer: string, messageId: string, fileId: string): Promise<Blob | null> {
    if (!this.api) return null;
    const result = await this.api.readAttachment(peer, messageId, fileId);
    if (!result.ok) return null;
    return new Blob([result.value.data as BlobPart], { type: result.value.mime });
  }

  /**
   * Merges the local nickname/avatar into the profile that travels with the
   * identity and returns the winning values (null when DMs are unavailable).
   */
  async setSelfProfile(input: DmSelfProfileInput): Promise<DmSelfProfile | null> {
    if (!this.api) return null;
    try {
      const result = await this.api.setSelfProfile(input);
      if (!result.ok) return null;
      this.transport?.execute(result.value.dispatch);
      return result.value.profile;
    } catch (error) {
      this.host.log.warn('DM', 'Profile sync failed', { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  async saveAttachment(peer: string, messageId: string, fileId: string): Promise<DmFailure | null> {
    if (!this.api) return unavailable();
    const result = await this.api.saveAttachment(peer, messageId, fileId);
    return result.ok ? null : result.error;
  }

  /** Online human members of connected servers, for "add friend" suggestions. */
  onlineIdentities(): Set<string> {
    return new Set(this.transport?.onlineIdentities().keys() ?? []);
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async run(operation: (api: DmApi) => Promise<DmResult<DmDispatch>>): Promise<DmFailure | null> {
    if (!this.api) return unavailable();
    try {
      const result = await operation(this.api);
      if (!result.ok) return result.error;
      this.transport?.execute(result.value);
      return null;
    } catch (error) {
      this.host.log.warn('DM', 'Operation failed', { error: error instanceof Error ? error.message : String(error) });
      return unavailable();
    }
  }

  private applySnapshot(snapshot: DmSnapshot): void {
    this.firstSnapshotPending = false;
    this.snapshotValue = snapshot;
    const friends = snapshot.peers.filter((peer) => peer.relation === 'friend' && !peer.blocked).map((peer) => peer.publicKey);
    const known = snapshot.peers.map((peer) => peer.publicKey);
    this.transport?.setIdentity(snapshot.me?.publicKey ?? null, friends, known);
    this.presenceSignature = '';
    this.bus.emit('changed');
  }

  private storePage(page: DmConversationPage, replace: boolean): void {
    const existing = this.conversations.get(page.peer);
    const messages = replace || !existing ? page.messages : mergeMessages(page.messages, existing.messages);
    this.conversations.set(page.peer, {
      peer: page.peer,
      messages,
      hasMore: page.hasMore,
      peerReadAt: page.peerReadAt,
      loading: false,
    });
    this.bus.emit('messages', { peer: page.peer });
  }

  private onEvent(event: DmEvent): void {
    switch (event.type) {
      case 'snapshot':
        this.applySnapshot(event.snapshot);
        break;
      case 'messages': {
        const state = this.conversations.get(event.peer);
        if (state) {
          // History synced from another device can be older than the loaded page;
          // it shows up when scrolling back instead of leaving gaps.
          const oldest = state.hasMore ? state.messages[0] : undefined;
          const incoming = oldest
            ? event.messages.filter((message) => message.createdAt > oldest.createdAt
              || (message.createdAt === oldest.createdAt && message.id.localeCompare(oldest.id) >= 0))
            : event.messages;
          state.messages = mergeMessages(state.messages, incoming);
          state.peerReadAt = Math.max(state.peerReadAt, event.peerReadAt);
        }
        for (const message of event.messages) {
          if (message.author === event.peer) this.clearTyping(event.peer);
        }
        this.bus.emit('messages', { peer: event.peer });
        if (this.activePeer === event.peer && this.host.hasFocus()) void this.markRead(event.peer);
        break;
      }
      case 'attachment-progress':
        this.applyAttachmentProgress(event.peer, event.messageId, event.fileId, event.receivedBytes);
        break;
      case 'typing':
        this.setTyping(event.peer);
        break;
      case 'incoming-message':
        this.clearTyping(event.peer);
        this.bus.emit('incoming', { peer: event.peer, message: event.message });
        break;
      case 'friend-request':
        this.bus.emit('friend-request', { peer: event.peer, nickname: event.nickname });
        break;
      case 'friend-accepted':
        this.bus.emit('friend-accepted', { peer: event.peer, nickname: event.nickname });
        break;
      case 'dispatch':
        this.transport?.execute(event.dispatch);
        break;
      case 'self-profile':
        this.bus.emit('self-profile', { profile: event.profile });
        break;
    }
  }

  /**
   * Progress of a download: only that message changes (as a new object, so
   * views that remember how they drew the previous one notice), and the event
   * names the file, so the screen moves its bar instead of redrawing the
   * conversation.
   */
  private applyAttachmentProgress(peer: string, messageId: string, fileId: string, receivedBytes: number): void {
    const state = this.conversations.get(peer);
    const index = state ? state.messages.findIndex((message) => message.id === messageId) : -1;
    if (!state || index < 0) return;
    const message = state.messages[index];
    const attachment = message.attachments.find((entry) => entry.fileId === fileId);
    if (!attachment || (attachment.state !== 'pending' && attachment.state !== 'downloading')) return;
    state.messages[index] = {
      ...message,
      attachments: message.attachments.map((entry) => (entry === attachment
        ? { ...entry, state: 'downloading', receivedBytes: Math.min(entry.size, receivedBytes) }
        : entry)),
    };
    this.bus.emit('attachment-progress', { peer, messageId, fileId } satisfies DmAttachmentProgressEvent);
  }

  private setTyping(peer: string): void {
    this.typingUntil.set(peer, Date.now() + DM_TYPING_TTL_MS);
    const previous = this.typingTimers.get(peer);
    if (previous) clearTimeout(previous);
    this.typingTimers.set(peer, setTimeout(() => this.clearTyping(peer), DM_TYPING_TTL_MS));
    this.bus.emit('typing', { peer });
  }

  private clearTyping(peer: string): void {
    const timer = this.typingTimers.get(peer);
    if (timer) clearTimeout(timer);
    this.typingTimers.delete(peer);
    if (this.typingUntil.delete(peer)) this.bus.emit('typing', { peer });
  }

  private checkPresence(): void {
    const friends = this.friends().map((friend) => friend.publicKey);
    this.places = locateFriends(new Set(friends), this.host.places());
    const signature = JSON.stringify(friends.sort().map((friend) => [friend, this.isOnline(friend), this.placesOf(friend)]));
    if (signature === this.presenceSignature) return;
    this.presenceSignature = signature;
    this.bus.emit('presence');
  }
}

function normalizeKey(value: string): string {
  try {
    return normalizePublicKeyHex(value);
  } catch {
    return value;
  }
}

function unavailable(): DmFailure {
  return { code: 'unavailable', message: 'unavailable', details: {} };
}

function mergeMessages(current: DmMessageView[], incoming: DmMessageView[]): DmMessageView[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

