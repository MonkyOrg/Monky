import {
  MessageType,
  normalizePublicKeyHex,
  type DmApi,
  type DmDispatch,
  type DmIncomingRelayItem,
  type DmRelayItem,
  type DmRelayDeliverPayload,
  type UserSummary,
} from '@monky/shared';
import { resolveImageUrl } from '../address/imageUrl';
import type { ProtocolClient } from '../connection/ProtocolClient';
import type { CoreLogger } from '../log';
import type { ServerStore } from '../state/ServerStore';
import { RelayPacer } from './dmRelayPacer';

const TICK_MS = 3_000;
const OUTGOING_EVERY_MS = 20_000;
const BLIND_HELLO_EVERY_MS = 5 * 60_000;
const SENDER_TTL_MS = 10 * 60_000;
const DELIVER_EVENT = `message.${MessageType.DM_RELAY_DELIVER}`;
const RELAY_ACK_EVENT = `message.${MessageType.DM_RELAY_ACK}`;
const SERVER_ERROR_EVENT = `message.${MessageType.SERVER_ERROR}`;

/** What the transport asks of the DM engine (the desktop's main process, or the same engine in the page or on the phone). */
export type DmRelayApi = Pick<DmApi, 'ingest' | 'outgoing' | 'hello' | 'helloTo' | 'setSelfNickname' | 'observePeer'>;

/** One server connection the relay can use. */
export interface DmRelaySession {
  readonly key: string;
  readonly client: Pick<ProtocolClient, 'getStatus' | 'send' | 'onEvent' | 'getHttpBaseUrl'>;
  readonly serverStore: Pick<ServerStore, 'serverDetails' | 'currentUser'>;
}

/** What the transport needs from the app: its server connections and its log. */
export interface DmTransportHost {
  sessions(): readonly DmRelaySession[];
  session(key: string): DmRelaySession | undefined;
  readonly log: CoreLogger;
}

interface Link {
  key: string;
  session: DmRelaySession;
  off: () => void;
  ready: boolean;
  /** Friends seen as online members of this server at the last tick. */
  visibleFriends: Set<string>;
  /** Identities that delivered something here recently (covers invisible friends). */
  senders: Map<string, number>;
  lastBlindHello: number;
  observed: Map<string, string>;
  /** Keeps what goes out on this connection within the server's DM rate limit. */
  pacer: RelayPacer;
}

/**
 * The identity a session is signed in as. After an identity import, sessions
 * opened before keep the old one until they reconnect (#490).
 */
function sessionIdentity(session: DmRelaySession): string | null {
  const publicKey = session.serverStore.currentUser?.publicKey;
  if (!publicKey) return null;
  try {
    return normalizePublicKeyHex(publicKey);
  } catch {
    return null;
  }
}

/**
 * Whether the session can carry this identity's DMs. A session signed in as
 * another identity cannot: friends drop envelopes whose server-stamped sender
 * does not match, and DMs for this identity are not routed to it.
 */
function relayReady(session: DmRelaySession, me: string): boolean {
  const details = session.serverStore.serverDetails;
  return session.client.getStatus() === 'CONNECTED'
    && !!details?.protocol?.features.includes('dm-relay')
    && details.dmRelayEnabled !== false
    && sessionIdentity(session) === me;
}

function identityOf(user: UserSummary): string | null {
  if (!user.publicKey || user.isBot) return null;
  try {
    return normalizePublicKeyHex(user.publicKey);
  } catch {
    return null;
  }
}

function relayIdOf(data: unknown): string | null {
  return data !== null && typeof data === 'object' && 'relayId' in data && typeof data.relayId === 'string' ? data.relayId : null;
}

function errorCodeOf(data: unknown): string | null {
  return data !== null && typeof data === 'object' && 'code' in data && typeof data.code === 'string' ? data.code : null;
}

/**
 * Moves end-to-end encrypted DM items over every connected server that has the
 * relay on (#743). The main process decides what to send; this only knows who
 * is reachable where. Servers never store anything, so delivery happens while
 * both people share a server, and the outbox in the main process retries.
 */
export class DmTransport {
  private readonly links = new Map<string, Link>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastOutgoing = 0;
  private me: string | null = null;
  private friends = new Set<string>();
  /** Identities the main process keeps a record for; only these are worth observing. */
  private known = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly api: DmRelayApi, private readonly host: DmTransportHost) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const link of this.links.values()) this.detach(link);
    this.links.clear();
  }

  /** Kept in sync by the DM store from each snapshot. */
  setIdentity(me: string | null, friends: Iterable<string>, known: Iterable<string> = friends): void {
    if (me !== this.me) {
      // Another identity (an import): every link has to prove it is signed in as it, and greet again.
      for (const link of this.links.values()) {
        this.reset(link);
        link.observed.clear();
      }
    }
    this.me = me;
    const next = new Set(friends);
    const added = [...next].filter((peer) => !this.friends.has(peer));
    this.friends = next;
    const nextKnown = new Set(known);
    const newlyKnown = [...nextKnown].some((peer) => !this.known.has(peer));
    this.known = nextKnown;
    if (added.length > 0 || newlyKnown) this.tick();
  }

  /** Identities reachable through at least one relay-enabled server right now. */
  reachablePeers(): Set<string> {
    const peers = new Set<string>();
    for (const link of this.links.values()) {
      if (!link.ready) continue;
      for (const peer of this.linkPeers(link)) peers.add(peer);
    }
    return peers;
  }

  isReachable(peer: string): boolean {
    return [...this.links.values()].some((link) => link.ready && this.linkPeers(link).has(peer));
  }

  /** Online human members (with an identity) across connected servers. */
  onlineIdentities(): Map<string, UserSummary> {
    const users = new Map<string, UserSummary>();
    for (const session of this.host.sessions()) {
      if (session.client.getStatus() !== 'CONNECTED') continue;
      for (const member of session.serverStore.serverDetails?.members ?? []) {
        const identity = identityOf(member);
        if (identity && identity !== this.me && member.status !== 'DISCONNECTED' && !users.has(identity)) {
          users.set(identity, member);
        }
      }
    }
    return users;
  }

  execute(dispatch: DmDispatch | null | undefined, originKey?: string): void {
    if (!dispatch) return;
    const origin = originKey ? this.links.get(originKey) : undefined;
    if (dispatch.reply?.length) {
      if (origin?.ready) this.send(origin, dispatch.reply);
      else this.route(dispatch.reply, undefined);
    }
    if (dispatch.broadcast?.length) {
      for (const link of this.links.values()) {
        if (link.ready) this.send(link, dispatch.broadcast);
      }
    }
    if (dispatch.peers) {
      for (const items of Object.values(dispatch.peers)) {
        if (items.length) this.route(items, origin);
      }
    }
    if (dispatch.everywhere) {
      for (const [recipient, items] of Object.entries(dispatch.everywhere)) {
        if (!items.length) continue;
        for (const link of this.links.values()) {
          if (link.ready && this.linkPeers(link).has(recipient)) this.send(link, items);
        }
      }
    }
  }

  /** Forces a delivery round now (e.g. right after reconnecting). */
  flushSoon(): void {
    this.lastOutgoing = 0;
    this.tick();
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private call(run: () => Promise<{ ok: true; value: DmDispatch } | { ok: false; error: { message: string } }>, originKey?: string): void {
    void this.serialize(run).then((result) => {
      if (result.ok) this.execute(result.value, originKey);
      else this.host.log.warn('DM', `Relay operation failed: ${result.error.message}`);
    }).catch((error: unknown) => {
      this.host.log.warn('DM', 'Relay operation threw', { error: error instanceof Error ? error.message : String(error) });
    });
  }

  private linkPeers(link: Link): Set<string> {
    const peers = new Set<string>();
    for (const member of link.session.serverStore.serverDetails?.members ?? []) {
      const identity = identityOf(member);
      if (identity && identity !== this.me && member.status !== 'DISCONNECTED') peers.add(identity);
    }
    const now = Date.now();
    for (const [peer, seenAt] of link.senders) {
      if (now - seenAt > SENDER_TTL_MS) link.senders.delete(peer);
      else peers.add(peer);
    }
    return peers;
  }

  /** One server per recipient is enough; the outbox retries on another later. */
  private route(items: DmRelayItem[], origin: Link | undefined): void {
    const byRecipient = new Map<string, DmRelayItem[]>();
    for (const item of items) {
      const list = byRecipient.get(item.to) ?? [];
      list.push(item);
      byRecipient.set(item.to, list);
    }
    for (const [recipient, list] of byRecipient) {
      if (recipient === this.me) {
        for (const link of this.links.values()) if (link.ready) this.send(link, list);
        continue;
      }
      const target = this.pickLink(recipient, origin);
      if (target) this.send(target, list);
    }
  }

  private pickLink(peer: string, origin: Link | undefined): Link | null {
    if (origin?.ready && this.linkPeers(origin).has(peer)) return origin;
    let best: Link | null = null;
    let bestScore = -1;
    for (const link of this.links.values()) {
      if (!link.ready) continue;
      const peers = this.linkPeers(link);
      if (!peers.has(peer)) continue;
      const score = link.senders.get(peer) ?? 0;
      if (score > bestScore) {
        best = link;
        bestScore = score;
      }
    }
    return best;
  }

  private send(link: Link, items: DmRelayItem[]): void {
    if (link.session.client.getStatus() !== 'CONNECTED') return;
    link.pacer.enqueue(items);
  }

  private attach(session: DmRelaySession): Link {
    const link: Link = {
      key: session.key,
      session,
      off: () => undefined,
      ready: false,
      visibleFriends: new Set(),
      senders: new Map(),
      lastBlindHello: 0,
      observed: new Map(),
      pacer: new RelayPacer({
        send: (relayId, items) => {
          if (session.client.getStatus() !== 'CONNECTED') return false;
          session.client.send(MessageType.DM_RELAY_SEND, { relayId, items });
          return true;
        },
        onDropped: (code, items) => this.host.log.info('DM', 'The server refused a relay batch', { code, items }),
      }),
    };
    link.off = session.client.onEvent((event, data) => {
      if (event === DELIVER_EVENT) this.deliver(link, data);
      else if (event === RELAY_ACK_EVENT) {
        const relayId = relayIdOf(data);
        if (relayId) link.pacer.accepted(relayId);
      } else if (event === SERVER_ERROR_EVENT) {
        // Refusals of DM batches carry their relayId; every other error belongs to someone else.
        const relayId = relayIdOf(data);
        const code = errorCodeOf(data);
        if (relayId && code) link.pacer.refused(relayId, code);
      }
      // A new sign-in may be as another identity, and the server forgot who was greeted: start the link over.
      else if (event === 'network.connected' || event === 'network.disconnected' || event === 'network.disposed') {
        this.reset(link);
      }
    });
    return link;
  }

  private detach(link: Link): void {
    link.off();
    link.pacer.reset();
  }

  private reset(link: Link): void {
    link.ready = false;
    link.visibleFriends.clear();
    link.senders.clear();
    link.pacer.reset();
  }

  private deliver(link: Link, data: unknown): void {
    // Items reaching a session signed in as another identity are not for this store.
    if (!this.me || sessionIdentity(link.session) !== this.me) return;
    const payload = data as Partial<DmRelayDeliverPayload> | null;
    if (!payload || typeof payload.from !== 'string' || typeof payload.data !== 'string' || typeof payload.kind !== 'string') return;
    let from: string;
    try {
      from = normalizePublicKeyHex(payload.from);
    } catch {
      return;
    }
    if (from !== this.me) link.senders.set(from, Date.now());
    const item: DmIncomingRelayItem = { from, kind: payload.kind, data: payload.data };
    this.call(() => this.api.ingest(item), link.key);
  }

  private tick(): void {
    const sessions = this.host.sessions();
    const keys = new Set(sessions.map((session) => session.key));
    for (const [key, link] of this.links) {
      if (!keys.has(key) || link.session !== this.host.session(key)) {
        this.detach(link);
        this.links.delete(key);
      }
    }
    for (const session of sessions) {
      if (!this.links.has(session.key)) this.links.set(session.key, this.attach(session));
    }
    if (!this.me) return;

    const now = Date.now();
    for (const link of this.links.values()) {
      const ready = relayReady(link.session, this.me);
      if (!ready) {
        link.ready = false;
        link.visibleFriends.clear();
        continue;
      }
      const invisible = link.session.serverStore.currentUser?.invisible === true;
      if (!link.ready) {
        link.ready = true;
        link.senders.clear();
        link.visibleFriends.clear();
        const nickname = link.session.serverStore.currentUser?.nickname;
        if (nickname) void this.api.setSelfNickname(nickname);
        // Own-device sync always; invisible users also knock on every friend,
        // because nobody can see them to start the conversation.
        this.callOn(link, () => this.api.hello(invisible));
        if (invisible) link.lastBlindHello = now;
        this.lastOutgoing = 0;
      } else if (invisible && now - link.lastBlindHello > BLIND_HELLO_EVERY_MS) {
        link.lastBlindHello = now;
        // Friends only: own devices already exchanged state when the link came up.
        this.callOn(link, () => this.api.hello(true, false));
      }
      this.observe(link);
      const peers = this.linkPeers(link);
      for (const friend of this.friends) {
        const visible = peers.has(friend);
        if (visible && !link.visibleFriends.has(friend)) {
          link.visibleFriends.add(friend);
          // Their answer to this greeting is what brings them the outbox (and ours to theirs, them ours):
          // a hello means its sender listens, while being listed as online does not yet.
          this.call(() => this.api.helloTo(friend), link.key);
        } else if (!visible) {
          link.visibleFriends.delete(friend);
        }
      }
    }

    if (now - this.lastOutgoing >= OUTGOING_EVERY_MS) {
      this.lastOutgoing = now;
      const reachable = [...this.reachablePeers()];
      if (reachable.length > 0) this.call(() => this.api.outgoing(reachable, false));
    }
  }

  /** Hello items are addressed to me/friends but belong on this server only. */
  private callOn(link: Link, run: () => Promise<{ ok: true; value: DmDispatch } | { ok: false; error: { message: string } }>): void {
    void this.serialize(run).then((result) => {
      if (!result.ok) return;
      const items = [...(result.value.broadcast ?? []), ...(result.value.reply ?? [])];
      if (items.length && link.ready) this.send(link, items);
      const { peers, everywhere } = result.value;
      if (peers || everywhere) this.execute({ peers, everywhere }, link.key);
    }).catch(() => undefined);
  }

  /** Keeps friend nicknames/avatars fresh from what servers show. */
  private observe(link: Link): void {
    const base = link.session.client.getHttpBaseUrl();
    for (const member of link.session.serverStore.serverDetails?.members ?? []) {
      const identity = identityOf(member);
      // Not cached until the main process has a record, or the first look would be lost.
      if (!identity || identity === this.me || !this.known.has(identity)) continue;
      const avatar = resolveImageUrl(member.avatarUrl, base);
      const signature = `${member.nickname}\n${avatar ?? ''}`;
      if (link.observed.get(identity) === signature) continue;
      link.observed.set(identity, signature);
      void this.api.observePeer({ publicKey: identity, nickname: member.nickname, avatar });
    }
  }
}
