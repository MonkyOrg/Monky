import {
  CHAT_TYPING_INTERVAL_MS, CHAT_TYPING_TTL_MS, MessageType, Permission, chatTypingEventSchema,
  type ServerToClientPayloads,
} from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import type { ProtocolClientEvents } from '../connection/events';
import type { EventChannel } from '../events/EventBus';
import { coreText } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';

type TypingEvent = ServerToClientPayloads[MessageType.CHAT_TYPING];

/** Every client binds the same validated activity and device/disconnection cleanup. */
export function bindChannelTypingEvents(
  events: EventChannel<ProtocolClientEvents>,
  stores: { server: ServerStore; chat: { typing: ChannelTypingStore } },
): () => void {
  const { server, chat } = stores;
  const unbind = [
    events.on(`message.${MessageType.CHAT_TYPING}`, (payload?: unknown) => {
      const parsed = chatTypingEventSchema.safeParse(payload);
      if (!parsed.success || !server.serverDetails?.protocol?.features.includes('channel-typing')) return;
      const event = parsed.data;
      if (event.userId === server.currentUser?.id || !server.getChannel(event.channelId)
        || !server.hasPermission(Permission.READ_MESSAGES, event.channelId)) return;
      chat.typing.update(event);
    }),
    events.on('network.status', status => {
      if (status !== 'CONNECTED') chat.typing.clear();
    }),
    events.on(`message.${MessageType.USER_LEFT}`, payload => chat.typing.clearUser(payload.userId, payload.sessionId)),
    events.on(`message.${MessageType.MEMBER_KICKED}`, payload => chat.typing.clearUser(payload.userId)),
    events.on(`message.${MessageType.USER_CONNECTION_STATE}`, payload => {
      if (payload.status === 'reconnecting') chat.typing.clearUser(payload.userId, payload.sessionId);
    }),
  ];
  return () => {
    unbind.forEach(off => off());
    chat.typing.clear();
  };
}

/** Remote activity belongs to a device, while the UI lists each person only once. */
export class ChannelTypingStore {
  private readonly entries = new Map<string, { event: TypingEvent; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly changed: (channelId: string) => void) {}

  update(event: TypingEvent): void {
    const previous = this.entries.get(event.sessionId);
    if (!event.typing) {
      if (previous?.event.channelId === event.channelId && previous.event.userId === event.userId) this.remove(event.sessionId);
      return;
    }
    if (previous) clearTimeout(previous.timer);
    // A server cannot make an unbounded collection of timers on the client.
    const oldest = this.entries.keys().next().value;
    if (!previous && this.entries.size >= 2_000 && oldest !== undefined) this.remove(oldest);
    this.entries.set(event.sessionId, { event, timer: setTimeout(() => this.remove(event.sessionId), CHAT_TYPING_TTL_MS) });
    if (previous && previous.event.channelId !== event.channelId) this.changed(previous.event.channelId);
    this.changed(event.channelId);
  }

  users(channelId: string): string[] {
    return [...new Set([...this.entries.values()].filter(entry => entry.event.channelId === channelId).map(entry => entry.event.userId))];
  }

  clearChannel(channelId: string, userId?: string): void {
    for (const [id, { event }] of this.entries) {
      if (event.channelId === channelId && (!userId || event.userId === userId)) this.remove(id);
    }
  }

  clearUser(userId: string, sessionId?: string): void {
    for (const [id, { event }] of this.entries) {
      if (event.userId === userId && (!sessionId || id === sessionId)) this.remove(id);
    }
  }

  clear(): void {
    for (const id of this.entries.keys()) this.remove(id);
  }

  private remove(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(sessionId);
    this.changed(entry.event.channelId);
  }
}

/** Sends no text, at most one keepalive per interval, and stops after a pause or teardown. */
export class ChannelTypingSender {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastSent: number | undefined;

  constructor(
    private readonly client: Pick<ProtocolClient, 'send'>,
    private readonly channelId: string,
    private readonly available: () => boolean,
  ) {}

  input(hasText: boolean): void {
    if (!hasText || !this.available()) {
      this.stop();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    if (this.lastSent === undefined || Date.now() - this.lastSent >= CHAT_TYPING_INTERVAL_MS) {
      this.client.send(MessageType.CHAT_TYPING, { channelId: this.channelId, typing: true });
      this.lastSent = Date.now();
    }
    this.timer = setTimeout(() => this.stop(), CHAT_TYPING_INTERVAL_MS * 2);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.lastSent === undefined) return;
    this.lastSent = undefined;
    if (this.available()) this.client.send(MessageType.CHAT_TYPING, { channelId: this.channelId, typing: false });
  }
}

export function channelTypingText(names: readonly string[]): string {
  if (!names.length) return '';
  if (names.length === 1) return coreText('chat.typingOne', { name: names[0] });
  if (names.length === 2) return coreText('chat.typingTwo', { first: names[0], second: names[1] });
  if (names.length === 3) return coreText('chat.typingThree', { first: names[0], second: names[1] });
  return coreText('chat.typingMany', { first: names[0], second: names[1], count: names.length - 2 });
}
